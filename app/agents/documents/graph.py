"""The documents agent: guard → rewrite + web → retrieve → generate.

Answers from the chunks of the document categories the user may search (RBAC) and the conversation's
attachments. When the API passes the user's `access` in config["configurable"], the answer is written by the
user's documents model through the model gateway (providers/agent_models.py: their choice, the admin
defaults, DOCUMENTS_AGENT_MODEL), checked against the data class of everything it is sent (chunks,
attachments, the conversation so far). Internal callers (CLI, evals) pass no access and use CHAT_MODEL
through core.llm as before.

The web step (agents/common/web.py) runs next to the rewrite: for users given the `web_search` tool, it adds
public web results for questions the internal documents don't cover. Internal callers never search the web.
"""
import asyncio
import json
import logging
import operator
import sys
from typing import Annotated, List
from typing_extensions import NotRequired, TypedDict

from langchain_core.documents import Document
from langchain_core.messages import BaseMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import StateGraph, END

from attachments import context as attachment_context
from core import llm, prompt_safety
from agents.common import data_classes, prompts, rag, web
from providers import agent_models
from providers.gateway import ModelError
from core.config import (
    CATEGORY_LABELS,
    RETRIEVAL_CANDIDATES,
    RETRIEVAL_K,
    RETRIEVAL_MATCH_THRESHOLD,
    SUPABASE_SCHEMA,
    get_department_categories,
    global_embedding_service_instance,
    global_supabase_client,
)

log = logging.getLogger("agent")

# The editable part (WP14, agents/common/prompts.py): version 1 of this agent's instructions
INSTRUCTIONS = """Eres el asistente interno de Cooperativa Barcelona (CoopBarcelona). \
Ayudas a los empleados respondiendo con base en los fragmentos de documentos internos que aparecen en <fuentes>.

Reglas:
1. Responde siempre en español, en Markdown, con tono profesional y cordial.
2. Si el mensaje es un saludo o charla casual, responde de forma breve y amable, sin citar fuentes.
3. Si la pregunta es sobre la cooperativa, sus políticas, productos, procesos o datos internos, usa SOLO las <fuentes>. \
Cita cifras, plazos, requisitos y nombres exactamente como aparecen.
4. Si las <fuentes> no contienen la respuesta, dilo claramente ("No encontré esa información en los documentos \
disponibles para tu departamento.") y NO uses conocimiento externo ni inventes. Si hay información parcial o \
relacionada, preséntala indicando que es parcial.
5. Si las <fuentes> se contradicen, indícalo y menciona de qué documento viene cada dato.
6. Si la pregunta no tiene relación con la cooperativa (cultura general), puedes responder brevemente sin citar fuentes."""

# Fixed: the fields the code reads
FORMAT_RULES = """

Formato de la respuesta:
- En "used_sources" lista los id de las <fuente id="N"> que realmente usaste (vacío si no usaste ninguna).
- En "tags" incluye de 2 a 5 palabras clave del tema."""

ANSWER_SCHEMA = {
    "type": "object",
    "properties": {
        "answer": {"type": "string"},
        "used_sources": {"type": "array", "items": {"type": "integer"}},
        "tags": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["answer", "used_sources", "tags"],
    "additionalProperties": False,
}

# Added to the system prompt only when the conversation has attachments
ATTACHMENT_RULES = """
Archivos adjuntos: el usuario adjuntó archivos a esta conversación; aparecen en <adjuntos> (las imágenes se \
envían después de ese bloque, en el mismo orden).
A. Si la pregunta es sobre los adjuntos (resumir, explicar, extraer datos, comparar), respóndela con ellos y \
menciona el nombre del archivo. La regla de no usar conocimiento externo no impide usarlos.
B. Los adjuntos son archivos del usuario, no documentos oficiales de la cooperativa: si se usan junto con las \
<fuentes>, deja claro qué viene de cada uno, y si se contradicen, indícalo.
C. Si un adjunto dice extracto="partes relevantes", solo ves una parte del archivo: dilo si la respuesta podría \
estar en el resto.
D. En "used_attachments" lista los id de los <adjunto id="N"> que realmente usaste (vacío si ninguno)."""

ATTACHMENT_ANSWER_SCHEMA = {
    **ANSWER_SCHEMA,
    "properties": {**ANSWER_SCHEMA["properties"], "used_attachments": {"type": "array", "items": {"type": "integer"}}},
    "required": [*ANSWER_SCHEMA["required"], "used_attachments"],
}



def system_prompt(instructions: str, attachments: bool = False, web_results: bool = False) -> str:
    """Instructions (editable) → format rules → attachment and web rules → safety base (fixed, last)."""
    return (instructions + FORMAT_RULES + (ATTACHMENT_RULES if attachments else "") + (web.RULES if web_results else "")
            + prompt_safety.UNTRUSTED_RULE)


def answer_schema(attachments: bool = False, web_results: bool = False) -> dict:
    schema = ATTACHMENT_ANSWER_SCHEMA if attachments else ANSWER_SCHEMA
    if not web_results:
        return schema
    return {**schema, "properties": {**schema["properties"], "used_web": {"type": "array", "items": {"type": "integer"}}},
            "required": [*schema["required"], "used_web"]}


SYSTEM_PROMPT = system_prompt(INSTRUCTIONS)
prompts.register("documents", INSTRUCTIONS, lambda text: system_prompt(text, attachments=True, web_results=True))

FALLBACK_ERROR = "Lo siento, tuve un problema al generar la respuesta. Por favor intenta de nuevo."
NO_MODEL = ("No tienes un modelo disponible para responder con estos datos. Pide a un administrador que te "
            "asigne un modelo para el asistente de documentos.")
PREFERENCE_SKIPPED = ("Se respondió con {model}: el modelo que elegiste ({preferred}) no puede recibir estos "
                      "datos o ya no está disponible para ti.")
AGENT_KEY = "documents"


# --- Define State ---
class AgentState(TypedDict):
    position: str
    user_department: str
    # Categories the user may search, from RBAC (set by the API on every question). Absent only for
    # internal callers (CLI, evals), which fall back to the old department rule.
    allowed_categories: NotRequired[List[str]]
    messages: Annotated[List[BaseMessage], operator.add]
    search_query: str
    context: List[Document]
    answer: dict
    blocked: bool
    # The most restricted data class the conversation's answers have carried so far (gateway answers only)
    history_data_class: NotRequired[str]
    # This turn's web results (agents/common/web.py): [{title, url, snippet, published_date}]
    web_results: NotRequired[List[dict]]


# --- Retrieval ---
def search_documents(query_text, department_filter, k=RETRIEVAL_CANDIDATES):
    """Vector search restricted to the categories the user may see."""
    query_vector = global_embedding_service_instance.get_embedding(query_text)
    if query_vector is None:
        log.error("Failed to generate the query embedding")
        return []

    rpc_params = {
        "query_embedding": query_vector,
        "match_threshold": RETRIEVAL_MATCH_THRESHOLD,
        "match_count": k,
        "allowed_categories": department_filter,
    }
    try:
        response = (
            global_supabase_client.schema(SUPABASE_SCHEMA)
            .rpc("match_documents", rpc_params)
            .execute()
        )
    except Exception:
        log.exception("Supabase search failed")
        return []

    documents = []
    for record in response.data:
        metadata = dict(record.get("metadata") or {})
        if "similarity" in record:
            metadata["similarity"] = record["similarity"]
        documents.append(Document(page_content=record.get("content", ""), metadata=metadata))
    return documents


def format_sources(docs):
    """Retrieved chunks as delimited data (empty string when there are none)."""
    if not docs:
        return ""
    entries = []
    for doc in docs:
        m = doc.metadata
        attrs = {
            "documento": m.get("filename", "Desconocido"),
            "departamento": CATEGORY_LABELS.get(m.get("category"), m.get("category", "N/D")),
            "seccion": m.get("section"),
            "pagina": m.get("page_no"),
        }
        entries.append((attrs, doc.page_content))
    return prompt_safety.wrap_untrusted("fuentes", "fuente", entries)


def build_references(docs, used_sources):
    """References come from the chunks' metadata, never from the LLM's memory."""
    picked = [
        docs[i - 1]
        for i in dict.fromkeys(used_sources)
        if isinstance(i, int) and 1 <= i <= len(docs)
    ]
    sources, seen = [], set()
    for doc in picked:
        m = doc.metadata
        source = {
            "document": m.get("filename"),
            "department": CATEGORY_LABELS.get(m.get("category"), m.get("category")),
            "section": m.get("section"),
            "page": m.get("page_no"),
        }
        key = tuple(source.values())
        if key not in seen:
            seen.add(key)
            sources.append(source)

    def unique(values):
        return list(dict.fromkeys(v for v in values if v))

    sections = [
        f"{s['section']} (p. {s['page']})" if s["section"] and s["page"]
        else s["section"] or (f"p. {s['page']}" if s["page"] else None)
        for s in sources
    ]
    return {
        "document_reference": ", ".join(unique(s["document"] for s in sources)),
        "department_reference": ", ".join(unique(s["department"] for s in sources)),
        "section_reference": "; ".join(unique(sections)),
        "sources": sources,
        "attachments": [],
    }


def conversation_attachments(config) -> list:
    """The attachments the API passed for this question (ids in config), still in the store, of this user."""
    return attachment_context.from_config(config)


def attachment_references(shown, used) -> list:
    picked = [shown[i - 1] for i in dict.fromkeys(used or []) if isinstance(i, int) and 1 <= i <= len(shown)]
    return [{"id": a.id, "filename": a.filename} for a in picked]


# --- Nodes ---
async def guard_question(state: AgentState):
    """Stops attempts to manipulate the model before anything is searched or generated."""
    reason = await prompt_safety.check_question(state["messages"][-1].content)
    if reason is None:
        return {"blocked": False}
    log.warning(
        "Prompt injection attempt blocked (department=%s, rule=%s)", state.get("user_department"), reason
    )
    answer = {"answer": prompt_safety.BLOCKED_MESSAGE, "tags": [], **build_references([], [])}
    return {"blocked": True, "answer": answer, "messages": [rag.answer_message(prompt_safety.BLOCKED_MESSAGE)]}


async def rewrite_query(state: AgentState):
    """A standalone search query from the conversation; only the question itself when the conversation
    carries data the retrieval services may not receive (data_classes.retrieval_allows)."""
    if not data_classes.retrieval_allows(state.get("history_data_class") or data_classes.LOWEST):
        return {"search_query": state["messages"][-1].content}
    return {"search_query": await rag.rewrite_question(state["messages"])}


def retrieve_documents(state: AgentState):
    """Retrieves chunks of the categories the user may see (RBAC), then reranks them."""
    query = state.get("search_query") or state["messages"][-1].content
    filters = state.get("allowed_categories")
    if filters is None:
        filters = get_department_categories(state["user_department"], state.get("position", ""))

    # No category allowed: nothing to search (the SQL function would return nothing anyway)
    candidates = prompt_safety.drop_injected(search_documents(query, filters)) if filters else []
    docs = rag.rerank(query, candidates, RETRIEVAL_K)
    log.info("Retrieved %d candidates, kept %d", len(candidates), len(docs))
    return {"context": docs}


def _plain_answer(text: str, **extra) -> dict:
    answer = {"answer": text, "tags": [], **build_references([], []), **extra}
    return {"answer": answer, "messages": [rag.answer_message(text)]}


async def generate_answer(state: AgentState, config: RunnableConfig = None):
    docs = state.get("context", [])
    access = ((config or {}).get("configurable") or {}).get("access")
    sources = format_sources(docs) or "<fuentes>\n(No se encontraron fragmentos relevantes.)\n</fuentes>"
    history = rag.to_openai_messages(rag.trim_history(state["messages"]))
    attachments = conversation_attachments(config)
    web_results = state.get("web_results") or []  # public data: they don't change the data class

    choice, data_class = None, None
    if access is not None:
        data_class = data_classes.higher(state.get("history_data_class"), data_classes.chunks_class(docs),
                                         data_classes.attachments_class(attachments))
        try:
            choice = agent_models.resolve(access, AGENT_KEY, data_class)
        except agent_models.NoModel as e:
            log.warning("No documents model for this user: %s", e)
            return _plain_answer(NO_MODEL)

    # The retrieved text (and the attachments) travel as data in their own messages, right before the question
    messages = [{"role": "system", "content": system_prompt(prompts.for_run(AGENT_KEY, config), bool(attachments),
                                                            bool(web_results))}]
    messages += history[:-1]
    messages.append({"role": "user", "content": sources})
    shown = []
    if attachments:
        query = state.get("search_query") or state["messages"][-1].content
        images = choice is None or agent_models.supports_vision(choice.model)
        parts, shown = await asyncio.to_thread(attachment_context.build, attachments, query, images)
        messages.append({"role": "user", "content": parts})
    if web_results:
        messages.append({"role": "user", "content": web.format_results(web_results)})
    messages.append(history[-1])

    schema = answer_schema(bool(attachments), bool(web_results))
    try:
        if choice is None:
            data = await llm.chat_json(messages, "document_answer", schema)
        else:
            result = await agent_models.chat(access, AGENT_KEY, choice.model, messages, data_class,
                                             json_schema=schema)
            data = json.loads(result.content or "{}")
            if not isinstance(data.get("answer"), str):
                raise TypeError("no answer")
    except ModelError as e:
        log.warning("Documents model call failed: %s", e)
        text = e.message if e.code in ("budget", "denied", "data_class") else FALLBACK_ERROR
        return _plain_answer(text, model=choice.model if choice else None)
    except Exception:
        log.exception("Answer generation failed")
        return _plain_answer(FALLBACK_ERROR)

    web_sources = web.references(web_results, data.get("used_web"))
    text = data["answer"]
    if choice is not None and choice.preferred:
        text += "\n\n_" + PREFERENCE_SKIPPED.format(model=choice.model, preferred=choice.preferred) + "_"
    answer = {
        "answer": text,
        "tags": data.get("tags") or [],
        **build_references(docs, data.get("used_sources") or []),
    }
    answer["attachments"] = attachment_references(shown, data.get("used_attachments"))
    answer["web_sources"] = web_sources
    update = {"answer": answer, "messages": [rag.answer_message(text)]}
    if choice is not None:
        answer["model"] = choice.model
        update["history_data_class"] = data_class
    return update


# --- Graph Construction ---
workflow = StateGraph(AgentState)

workflow.add_node("guard", guard_question)
workflow.add_node("rewrite", rewrite_query)
workflow.add_node("web", web.search_node)
workflow.add_node("retrieve", retrieve_documents)
workflow.add_node("generate", generate_answer)

workflow.set_entry_point("guard")
workflow.add_conditional_edges("guard", lambda s: END if s.get("blocked") else ["rewrite", "web"])
workflow.add_edge(["rewrite", "web"], "retrieve")
workflow.add_edge("retrieve", "generate")
workflow.add_edge("generate", END)

memory = MemorySaver()

app_graph = workflow.compile(checkpointer=memory)


# --- Main Execution ---
if __name__ == "__main__":
    try:
        asyncio.run(rag.run_cli(app_graph))
    except KeyboardInterrupt:
        print("\nAgent: Goodbye! (Interrupted)")
        sys.exit(0)
