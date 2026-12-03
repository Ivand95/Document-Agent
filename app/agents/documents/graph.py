import asyncio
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

from attachments import context as attachment_context, store as attachment_store
from core import llm, prompt_safety
from agents.common import rag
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

SYSTEM_PROMPT = """Eres el asistente interno de Cooperativa Barcelona (CoopBarcelona). \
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
6. Si la pregunta no tiene relación con la cooperativa (cultura general), puedes responder brevemente sin citar fuentes.
7. En "used_sources" lista los id de las <fuente id="N"> que realmente usaste (vacío si no usaste ninguna).
8. En "tags" incluye de 2 a 5 palabras clave del tema."""
SYSTEM_PROMPT += prompt_safety.UNTRUSTED_RULE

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
menciona el nombre del archivo. La regla 4 no impide usarlos.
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

FALLBACK_ERROR = "Lo siento, tuve un problema al generar la respuesta. Por favor intenta de nuevo."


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
    conf = (config or {}).get("configurable") or {}
    ids, user_id = conf.get("attachments") or [], conf.get("user_id")
    if not ids or not user_id:
        return []
    return attachment_store.get_many(user_id, ids)[0]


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


async def generate_answer(state: AgentState, config: RunnableConfig = None):
    docs = state.get("context", [])
    sources = format_sources(docs) or "<fuentes>\n(No se encontraron fragmentos relevantes.)\n</fuentes>"
    history = rag.to_openai_messages(rag.trim_history(state["messages"]))
    attachments = conversation_attachments(config)
    # The retrieved text (and the attachments) travel as data in their own messages, right before the question
    messages = [{"role": "system", "content": SYSTEM_PROMPT + (ATTACHMENT_RULES if attachments else "")}]
    messages += history[:-1]
    messages.append({"role": "user", "content": sources})
    shown = []
    if attachments:
        query = state.get("search_query") or state["messages"][-1].content
        parts, shown = await asyncio.to_thread(attachment_context.build, attachments, query)
        messages.append({"role": "user", "content": parts})
    messages.append(history[-1])

    schema = ATTACHMENT_ANSWER_SCHEMA if attachments else ANSWER_SCHEMA
    try:
        data = await llm.chat_json(messages, "document_answer", schema)
    except Exception:
        log.exception("Answer generation failed")
        answer = {"answer": FALLBACK_ERROR, "tags": [], **build_references([], [])}
        return {"answer": answer, "messages": [rag.answer_message(FALLBACK_ERROR)]}

    answer = {
        "answer": data["answer"],
        "tags": data["tags"],
        **build_references(docs, data["used_sources"]),
    }
    answer["attachments"] = attachment_references(shown, data.get("used_attachments"))
    return {"answer": answer, "messages": [rag.answer_message(data["answer"])]}


# --- Graph Construction ---
workflow = StateGraph(AgentState)

workflow.add_node("guard", guard_question)
workflow.add_node("rewrite", rewrite_query)
workflow.add_node("retrieve", retrieve_documents)
workflow.add_node("generate", generate_answer)

workflow.set_entry_point("guard")
workflow.add_conditional_edges("guard", lambda s: END if s.get("blocked") else "rewrite")
workflow.add_edge("rewrite", "retrieve")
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
