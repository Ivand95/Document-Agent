"""The assistant: the documents and report agents in one conversation (/ws/chat/assistant).

guard → route ─ documents → retrieve + web → generate ───────────────────────┐
               ├ reports   → prepare → act → verify → render → answer ───────┼→ finish
               └ chat, clarify (or refused) ─────────────────────────────────┘

- guard: the same prompt-injection check as both agents.
- route: one model call decides the path and does that path's first step. For documents it writes the
  standalone search query (the documents agent's rewrite); for reports it writes the report plan (the
  report agent's plan step). It is offered only the paths this user may use (config "paths", from RBAC:
  `use` on the agents documents and reports) and tells the user when something needs a path they lack.
  The routing model is the user's reports model when they have that path (the plan needs it), else their
  documents model.
- The paths are the two agents' own nodes (agents/documents/graph.py, agents/reports/graph.py): each one
  answers with the user's model for that agent (providers/agent_models.py), checked against the data class
  of the whole conversation (history_data_class: the most restricted data any answer carried so far).
- The documents path also gets the web step (agents/common/web.py), next to the retrieval.
- Attachments work on both paths. The reports rate limit counts report turns only (config "report_quota").
- finish: the answer for the API (state "result"): mode documents | reports | chat, the content and what it
  used (models, capabilities, data class) for the conversation's reconnect checks.

Per request the API passes in config["configurable"]: access, claims, paths, disabled_mcps, attachments and
user_id, max_tool_calls, report_quota (a callable: None to go on, or the message refusing the report) and an
optional async progress(stage, text) callback. Old documents and reports conversations stay on their own
sockets (/ws/chat, /ws/chat/reports).
"""
import json
import logging
import operator
from typing import Annotated, List

from langchain_core.documents import Document
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph
from typing_extensions import TypedDict

from agents.common import data_classes, prompts, web
from agents.documents import graph as documents
from agents.reports import graph as reports
from attachments import context as attachment_context
from capabilities import gateway, periods
from capabilities.skills import runtime as skills
from core import prompt_safety
from providers import agent_models
from providers.gateway import ModelError

log = logging.getLogger("agent")

AGENT_KEY = "assistant"
PATHS = ("documents", "reports")
INTENTS = {"documents": "documents", "reports": "report"}

NO_PATHS = "No tienes permiso para usar este asistente."
NO_MODEL = ("No tienes un modelo disponible para el asistente con estos datos. Pide a un administrador que te "
            "asigne uno.")
FAILED = "Lo siento, tuve un problema al entender tu mensaje. Intenta de nuevo en unos minutos."
REPORT_RATE_LIMITED = "report_rate_limited"  # the answer's code when the reports hourly limit refused the turn

# The editable part (WP14, agents/common/prompts.py): version 1 of this agent's instructions. Used by the
# router, which also writes the replies to greetings and the clarifying questions; the documents and reports
# paths use those agents' own instructions.
INSTRUCTIONS = """Eres el asistente interno de Cooperativa Barcelona (CoopBarcelona)."""

# Fixed: what the router decides and the fields the code reads
ROUTE_PROMPT = """

Hoy es {today} (zona horaria de la cooperativa). Decide qué hacer con el último mensaje del usuario.

Lo que puedes hacer en esta conversación:
{paths}

Archivos adjuntos de esta conversación: {attachments}

Responde en JSON:
- intent: {intents}
- reply: para "clarify", UNA pregunta breve; para "chat", la respuesta breve en español (si piden algo que no \
puedes hacer en esta conversación, dilo). Vacío en otro caso.
- search_query: para "documents", la pregunta reescrita para buscar en los documentos sin depender de la \
conversación (con los nombres y temas explícitos). Vacío en otro caso.
{plan_fields}
Nunca inventes datos: tú solo decides."""

DOCUMENTS_PATH = """- "documents": responder con los documentos internos de la cooperativa que el usuario puede \
consultar (políticas, procesos, productos, manuales) y con los archivos adjuntos (resumir, explicar, extraer)."""

REPORTS_PATH = """- "report": preparar datos, cifras o informes (en el chat o como archivo: Excel, PDF, \
presentación…) con las herramientas de datos o con los archivos adjuntos.
{sources}"""

INTENT_RULES = {
    "documents": '"documents" si pregunta por información de la cooperativa o por el contenido de los adjuntos',
    "report": '"report" si pide cifras, métricas o un informe de las fuentes de datos o de los adjuntos, o un '
              'archivo con datos',
}
CLARIFY_CHAT = ('"clarify" si falta algo imprescindible y no se puede suponer razonablemente; "chat" si es un '
                'saludo, una pregunta sobre lo que puedes hacer o algo que no puedes hacer aquí')

NO_REPORT_FIELDS = ("- skill, period_preset, since, until, format: vacíos; metrics: lista vacía (no hay informes en "
                    "esta conversación).")


def _prompt_preview(text: str) -> str:
    paths = "\n".join([DOCUMENTS_PATH, REPORTS_PATH.format(sources="(las herramientas y skills del usuario)")])
    return text + ROUTE_PROMPT.format(today="(fecha de hoy)", paths=paths, attachments="(los adjuntos)",
                                      intents="(las opciones del usuario)", plan_fields=reports.plan_fields()) \
        + prompt_safety.UNTRUSTED_RULE


prompts.register(AGENT_KEY, INSTRUCTIONS, _prompt_preview)


def route_schema(intents: list[str]) -> dict:
    schema = json.loads(json.dumps(reports.PLAN_SCHEMA))
    schema["properties"]["intent"] = {"type": "string", "enum": [*intents, "clarify", "chat"]}
    schema["properties"]["search_query"] = {"type": "string"}
    schema["required"] = [*schema["required"], "search_query"]
    return schema


class AssistantState(TypedDict, total=False):
    messages: Annotated[List[BaseMessage], operator.add]
    history_data_class: str
    # Per turn
    blocked: bool
    done: bool
    mode: str  # documents | reports | chat
    reply: str
    route_model: str
    result: dict
    # Documents path
    user_department: str
    position: str
    allowed_categories: List[str]
    search_query: str
    context: List[Document]
    web_results: List[dict]
    answer: dict
    # Reports path
    plan: dict
    model: str
    skill: str
    skill_version: int
    data_class: str
    result_ids: list[str]
    draft: dict
    problems: list[str]
    file: dict | None
    notes: list[str]
    model_notice: dict | None
    report: dict
    reply_code: str


def _conf(config) -> dict:
    return (config or {}).get("configurable") or {}


def _paths(config) -> list[str]:
    return [p for p in PATHS if p in (_conf(config).get("paths") or ())]


def _reply(text: str, model: str | None = None, code: str = "") -> dict:
    """A chat-mode answer; `code` marks a refusal the UI can recognise (report_rate_limited)."""
    return {"done": True, "mode": "chat", "reply": text, "route_model": model or "", "reply_code": code,
            "messages": [AIMessage(content=text)]}


# --- Nodes -------------------------------------------------------------------------------------------------


async def guard(state: AssistantState, config: RunnableConfig = None):
    reset = {"blocked": False, "done": False, "mode": "", "reply": "", "route_model": "", "result": {},
             "search_query": "", "context": [], "web_results": [], "answer": {}, "plan": {}, "model": "", "skill": "",
             "data_class": "", "result_ids": [], "draft": {}, "problems": [], "file": None, "notes": [],
             "model_notice": None, "report": {}, "reply_code": ""}
    reason = await prompt_safety.check_question(state["messages"][-1].content)
    if reason is None:
        return reset
    log.warning("Prompt injection attempt blocked in the assistant (rule=%s)", reason)
    return {**reset, **_reply(prompt_safety.BLOCKED_MESSAGE), "blocked": True}


def _routing_model(access, paths, data_class) -> tuple[str, agent_models.Choice]:
    """(agent whose model routes, its choice) for this user and data. Raises agent_models.NoModel."""
    last = None
    for agent in ("reports", "documents"):
        if agent not in paths:
            continue
        try:
            return agent, agent_models.resolve(access, agent, data_class)
        except agent_models.NoModel as e:
            last = e
    raise last or agent_models.NoModel(AGENT_KEY, data_class, [])


async def route(state: AssistantState, config: RunnableConfig = None):
    conf = _conf(config)
    access, session_off = conf["access"], reports._session_off(config)
    paths = _paths(config)
    if not paths:
        return _reply(NO_PATHS)
    attachments = attachment_context.from_config(config)
    data_class = reports.start_data_class(state, attachments)
    try:
        agent, choice = _routing_model(access, paths, data_class)
    except agent_models.NoModel as e:
        log.warning("No assistant model for this user: %s", e)
        return _reply(NO_MODEL)
    model = choice.model

    specs, available, sections, intents = [], [], [], []
    if "documents" in paths:
        sections.append(DOCUMENTS_PATH)
        intents.append("documents")
    if "reports" in paths:
        specs = gateway.tools_for(access, model, session_off, data_class)
        available = skills.available(access, model, session_off)
        sections.append(REPORTS_PATH.format(sources=reports.sources_section(specs, available, attachments)))
        intents.append("report")
    rules = "; ".join([*(INTENT_RULES[i] for i in intents), CLARIFY_CHAT]) + "."
    prompt = ROUTE_PROMPT.format(today=periods.today().isoformat(), paths="\n".join(sections),
                                 attachments=reports.attachment_names(attachments),
                                 intents=" | ".join(f'"{i}"' for i in [*intents, "clarify", "chat"]) + ". " + rules,
                                 plan_fields=reports.plan_fields() if "reports" in paths else NO_REPORT_FIELDS)
    system = prompts.for_run(AGENT_KEY, config) + prompt + prompt_safety.UNTRUSTED_RULE
    messages = [{"role": "system", "content": system}, *reports._history(state)]
    try:
        result = await agent_models.chat(access, agent, model, messages, data_class,
                                         json_schema=route_schema(intents))
        decided = json.loads(result.content or "{}")
    except ModelError as e:
        log.warning("Assistant routing failed: %s", e)
        return _reply(e.message if e.code in ("budget", "denied", "data_class") else FAILED)
    except (json.JSONDecodeError, TypeError):
        log.warning("Assistant routing was not valid JSON")
        return _reply(FAILED)

    intent = decided.get("intent")
    if intent == "documents" and "documents" in paths:
        question = state["messages"][-1].content
        query = (decided.get("search_query") or "").strip() or question
        if not data_classes.retrieval_allows(state.get("history_data_class") or data_classes.LOWEST):
            query = question  # the rewrite came from the conversation: only the question may be searched
        return {"mode": "documents", "search_query": query, "route_model": model}
    if intent == "report" and "reports" in paths:
        quota = conf.get("report_quota")
        refused = quota() if callable(quota) else None
        if refused:
            return _reply(refused, model, REPORT_RATE_LIMITED)
        if agent != "reports":  # no reports model for this data: the documents model routed
            return _reply(reports.NO_MODEL, model)
        await reports._progress(config, "plan", "Preparando el informe…")
        update = reports.accept_plan(decided, specs, available, attachments, model, data_class,
                                     agent_models.model_notice(choice))
        return {**update, "mode": "reports", "route_model": model}
    return _reply(decided.get("reply") or FAILED, model)


def finish(state: AssistantState, config: RunnableConfig = None):
    """The turn's answer for the API, and what it used."""
    mode = state.get("mode") or "chat"
    models = [m for m in (state.get("route_model"),) if m]
    capabilities: list[str] = []
    if mode == "documents":
        answer = state.get("answer") or {}
        if answer.get("model"):
            models.append(answer["model"])
        result = {"mode": "documents", "content": answer, "text": answer.get("answer") or ""}
    elif mode == "reports" and state.get("report"):
        report = state["report"]
        if report.get("model"):
            models.append(report["model"])
        capabilities = list(report.get("capabilities") or [])
        result = {"mode": "reports", "content": report.get("answer") or "", "text": report.get("answer") or "",
                  "report": report}
    else:
        text = state.get("reply") or FAILED
        result = {"mode": "chat", "content": text, "text": text}
        if state.get("reply_code"):
            result["code"] = state["reply_code"]
    result["used"] = {"models": sorted(set(models)), "capabilities": capabilities,
                      "data_class": state.get("history_data_class")}
    return {"result": result}


def _after_route(state: AssistantState) -> str:
    if state.get("done"):
        return "finish"
    return ["retrieve", "web"] if state.get("mode") == "documents" else "prepare"


def _after(next_node: str):
    return lambda state: "finish" if state.get("done") else next_node


workflow = StateGraph(AssistantState)
workflow.add_node("guard", guard)
workflow.add_node("route", route)
workflow.add_node("retrieve", documents.retrieve_documents)
workflow.add_node("web", web.search_node)
workflow.add_node("generate", documents.generate_answer)
workflow.add_node("prepare", reports.prepare)
workflow.add_node("act", reports.act)
workflow.add_node("verify", reports.verify)
workflow.add_node("render", reports.render)
workflow.add_node("answer", reports.answer)
workflow.add_node("finish", finish)
workflow.set_entry_point("guard")
workflow.add_conditional_edges("guard", _after("route"))
workflow.add_conditional_edges("route", _after_route)
workflow.add_edge(["retrieve", "web"], "generate")
workflow.add_edge("generate", "finish")
workflow.add_edge("prepare", "act")
workflow.add_conditional_edges("act", _after("verify"))
workflow.add_edge("verify", "render")
workflow.add_edge("render", "answer")
workflow.add_edge("answer", "finish")
workflow.add_edge("finish", END)

app_assistant_graph = workflow.compile(checkpointer=MemorySaver())
