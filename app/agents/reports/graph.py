"""The report agent (WP12).

guard → plan → prepare → act → verify → render → answer

- guard: the same prompt-injection check as the documents agent.
- plan: understands the request (period, metrics, format, a skill that fits) or asks one clarifying question.
- prepare: picks the model (the skill's own, if this user may use it; otherwise the user's reports model:
  their choice, the admin defaults or REPORTS_AGENT_MODEL, see providers/agent_models.py) and loads the
  skill's instructions (WP13).
- act: a tool-calling loop over ONLY the tools this user may call now (capability gateway: RBAC, whitelist,
  read-only, data classes, the chat's switched-off MCP servers), at most `max_tool_calls` calls. Every
  output is kept server side under a result_id (results.py); the model sees a preview.
- verify: every figure the model reports must be in the output it cites (numbers compared after rounding)
  and every query must cover the period asked for. One correction round; what is still unverified is
  flagged in the answer.
- render: a file (md, csv, xlsx, pdf, html or pptx) through the WP11 renderer when the user asked for one
  and a renderer exists. Its tables and charts name where their rows are (result_id + path in the output),
  so their numbers are read from the tool outputs, never written by the model.
- answer: the report in Markdown plus its sources (tool, operation and period of every output used),
  built from the calls themselves, never from the model's memory.

Chat attachments are data too: each document attachment is kept like a tool output (results.py, under its
own result_id, capability "attachment"), so its figures are verified and it is listed as a source; images
go to the model only if it reads them.

Per request the API passes in config["configurable"]: access, claims, disabled_mcps, max_tool_calls, the
attachment ids and user_id (attachments), and an optional async progress(stage, text) callback. The conversation (questions and answers) is kept by the
checkpointer under the thread id; tool outputs are not.
"""
import asyncio
import json
import logging
import operator
import re
from typing import Annotated

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph
from typing_extensions import TypedDict

from agents.common import data_classes, prompts
from agents.reports import render as report_render
from agents.reports import results
from attachments import context as attachment_context
from capabilities import gateway, periods
from capabilities.catalog import data_class_rank
from capabilities.gateway import CapabilityError
from capabilities.skills import runtime as skills
from core import prompt_safety
from reports import tables as report_tables
from providers import agent_models
from providers import gateway as model_gateway
from providers.gateway import ModelError

log = logging.getLogger("agent")

AGENT_KEY = "reports"
MODEL_ENV = "REPORTS_AGENT_MODEL"
HISTORY_MAX_MESSAGES = 8
PREVIEW_CHARS = 12_000
MAX_DESCRIPTION_CHARS = 300
FORMATS = ("", *report_render.FILE_FORMATS)
MAX_FILE_TABLES = 10
MAX_FILE_CHARTS = 6

NO_MODEL = ("El asistente de informes no tiene un modelo disponible para ti con estos datos. Pide a un "
            "administrador que habilite y te asigne un modelo para el asistente.")
PREFERENCE_SKIPPED = ("Se usó {model}: el modelo que elegiste ({preferred}) no puede recibir estos datos o ya "
                      "no está disponible para ti.")
ATTACHMENT_CAPABILITY = "attachment"
ATTACHMENT_OPERATION = "adjunto"
NO_TOOLS = ("No tienes herramientas de datos disponibles para preparar informes. Pide a un administrador que "
            "te asigne las fuentes de datos que necesitas.")
FAILED = "Lo siento, no pude preparar el informe. Intenta de nuevo en unos minutos."
NO_FILE = "No pude generar el archivo {fmt}: te dejo el informe aquí en el chat."
FILE_READY = "Archivo generado: {filename} (disponible hasta el {until})."

PLAN_PROMPT = """Eres el planificador del asistente de informes de Cooperativa Barcelona (CoopBarcelona).
Hoy es {today} (zona horaria de la cooperativa). Decide qué hacer con el último mensaje del usuario.

{sources}

Responde en JSON:
- intent: "report" si pide datos, cifras o un informe que las herramientas o los archivos adjuntos pueden dar; \
"clarify" si falta algo imprescindible (por ejemplo, de qué fuente o cuenta) y no se puede suponer razonablemente; \
"chat" si es un saludo, una pregunta sobre lo que puedes hacer o algo que las herramientas no cubren.
- reply: para "clarify", UNA pregunta breve; para "chat", la respuesta breve en español (si piden algo que las \
herramientas no cubren, dilo). Vacío para "report".
""" + """{plan_fields}
Nunca inventes datos: tú solo planificas."""

# The report fields of a plan (also used by the assistant's router, agents/assistant/graph.py)
PLAN_FIELDS = """- skill: el nombre exacto de un skill de la lista si la petición coincide con su descripción; si no, vacío.
- period_preset, since, until: el periodo pedido (un preset de {presets}, o since/until YYYY-MM-DD). Si no se \
indica periodo, usa period_preset "last_30_days". Deja vacío lo que no uses.
- metrics: las métricas o datos pedidos, en pocas palabras.
- format: el formato de archivo pedido ({formats}); vacío si no se pide un archivo (el informe va en el chat)."""

SOURCES_SECTION = """Herramientas de datos que este usuario puede usar:
{tools}

{skills}

Archivos adjuntos de esta conversación: {attachments}"""

PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "intent": {"type": "string", "enum": ["report", "clarify", "chat"]},
        "reply": {"type": "string"},
        "skill": {"type": "string"},
        "period_preset": {"type": "string"},
        "since": {"type": "string"},
        "until": {"type": "string"},
        "metrics": {"type": "array", "items": {"type": "string"}},
        "format": {"type": "string", "enum": list(FORMATS)},
    },
    "required": ["intent", "reply", "skill", "period_preset", "since", "until", "metrics", "format"],
    "additionalProperties": False,
}

# The editable part (WP14, agents/common/prompts.py): version 1 of this agent's instructions. Used while the
# tools are called and the report is written.
INSTRUCTIONS = """Eres el asistente de informes de Cooperativa Barcelona (CoopBarcelona). Preparas informes con \
las herramientas disponibles."""

# Fixed: the plan and the tool loop
ACT_PROMPT = """

Plan:
- Periodo: {period}
- Datos pedidos: {metrics}
- Formato: {fmt}

Reglas:
1. Usa SOLO los datos que devuelven las herramientas y los de los archivos adjuntos (<adjuntos>, cada uno con su \
result_id). No inventes ni estimes cifras.
2. Llama a las herramientas que necesites (como máximo {max_calls} llamadas) con el periodo del plan; si una \
falla, dilo en el informe en vez de suponer el dato.
3. Cada salida llega dentro de <tool_result> con un result_id; si es larga solo ves una parte, pero se guarda \
completa para el archivo del informe.
4. Cuando tengas los datos, responde sin llamar más herramientas."""

SKILL_SECTION = """

Sigue este procedimiento de la empresa (skill "{name}", versión {version}). Puedes leer sus archivos con \
{read_tool}:
<skill>
{instructions}
</skill>"""

COMPOSE_PROMPT = """Redacta ahora el informe final en JSON:
- answer: el informe en español, en Markdown, profesional y conciso. Para cada cifra indica de qué fuente y \
periodo viene. Si faltó algún dato, dilo.
- title: un título corto para el informe.
- figures: cada cifra importante del informe, con label, value (el número exactamente como aparece en la \
salida de la herramienta o el adjunto, o redondeado), result_id (el de la salida o el adjunto de donde viene) y \
calculated (true si la \
calculaste tú a partir de otras cifras, por ejemplo una suma o un porcentaje; en ese caso result_id puede ir vacío).
No incluyas cifras que no estén en las salidas de las herramientas.
{file_rules}"""

FILE_RULES = """El informe se entregará también como archivo {fmt}. Para sus tablas y gráficos no copies datos: \
indica dónde están, y el archivo los leerá de las salidas completas.
- tables (como máximo {max_tables}): cada tabla útil para el informe, con title, result_id, path (una de las \
tablas que lista el atributo "tablas" de esa salida, tal cual) y columns (key: la columna tal como aparece en \
"tablas" o en la salida, por ejemplo "spend" o "actions.lead"; label: su nombre en español). columns vacío = todas.
- charts (como máximo {max_charts}, solo si ayudan): title, type (bar, line o pie), table (el número de la tabla \
en tu lista, desde 1), x (la columna de las categorías o fechas) e y (columnas numéricas; pie usa solo la primera)."""

NO_FILE_RULES = "tables y charts: listas vacías (no se genera archivo)."

FIX_PROMPT = """Al comprobar el informe se encontraron estos problemas:
{problems}

Corrige el informe usando solo las salidas de las herramientas (abajo) y responde de nuevo en el mismo JSON \
(conserva sus tables y charts si siguen siendo válidos).
Informe anterior:
{draft}"""

DRAFT_SCHEMA = {
    "type": "object",
    "properties": {
        "answer": {"type": "string"},
        "title": {"type": "string"},
        "figures": {"type": "array", "items": {
            "type": "object",
            "properties": {"label": {"type": "string"}, "value": {"type": "string"},
                           "result_id": {"type": "string"}, "calculated": {"type": "boolean"}},
            "required": ["label", "value", "result_id", "calculated"],
            "additionalProperties": False,
        }},
        "tables": {"type": "array", "items": {
            "type": "object",
            "properties": {"title": {"type": "string"}, "result_id": {"type": "string"}, "path": {"type": "string"},
                           "columns": {"type": "array", "items": {
                               "type": "object",
                               "properties": {"key": {"type": "string"}, "label": {"type": "string"}},
                               "required": ["key", "label"], "additionalProperties": False}}},
            "required": ["title", "result_id", "path", "columns"],
            "additionalProperties": False,
        }},
        "charts": {"type": "array", "items": {
            "type": "object",
            "properties": {"title": {"type": "string"}, "type": {"type": "string", "enum": ["bar", "line", "pie"]},
                           "table": {"type": "integer"}, "x": {"type": "string"},
                           "y": {"type": "array", "items": {"type": "string"}}},
            "required": ["title", "type", "table", "x", "y"],
            "additionalProperties": False,
        }},
    },
    "required": ["answer", "title", "figures", "tables", "charts"],
    "additionalProperties": False,
}


class ReportState(TypedDict, total=False):
    messages: Annotated[list[BaseMessage], operator.add]
    # The most restricted data class in this conversation's answers so far: later calls carry it too
    history_data_class: str
    blocked: bool
    done: bool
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
    report: dict


def default_model() -> str:
    """The environment default (REPORTS_AGENT_MODEL); users get theirs from providers/agent_models.py."""
    return agent_models.env_default(AGENT_KEY)


# --- Helpers -------------------------------------------------------------------------------------------


def _conf(config) -> dict:
    return (config or {}).get("configurable") or {}


def _session_off(config) -> frozenset:
    return frozenset(k for k in _conf(config).get("disabled_mcps") or () if isinstance(k, str))


async def _progress(config, stage: str, text: str) -> None:
    progress = _conf(config).get("progress")
    if progress is None:
        return
    try:
        await progress(stage, text)
    except Exception:  # the client left: the run goes on, the answer is dropped by the API
        log.debug("Progress frame not sent", exc_info=True)


def _higher(a: str, b: str) -> str:
    return a if data_class_rank(a) >= data_class_rank(b) else b


def _finish(text: str, data_class: str = "internal", model: str | None = None, **extra) -> dict:
    """Ends the run with a plain answer (no tools were used). model: the model that was called, if any."""
    report = {"answer": text, "sources": [], "figures": [], "unverified": [], "file": None, "skill": None,
              "format": None, "model": model, "capabilities": [], **extra}
    return {"done": True, "report": report, "messages": [AIMessage(content=text)]}


def _history(state) -> list[dict]:
    """Earlier turns (questions and final answers only) and the current question, as chat messages."""
    messages = state["messages"][-HISTORY_MAX_MESSAGES:]
    return [{"role": "user" if isinstance(m, HumanMessage) else "assistant", "content": m.content} for m in messages]


def _tool_list(specs) -> str:
    if not specs:
        return "(ninguna)"
    return "\n".join(f"- {s.name}: {s.description[:MAX_DESCRIPTION_CHARS]}" for s in specs)


def _period(plan: dict) -> tuple[str, str] | None:
    """The plan's period, resolved to explicit dates (None if there is none or it is invalid)."""
    if plan.get("since"):
        raw = {"since": plan["since"], **({"until": plan["until"]} if plan.get("until") else {})}
    elif plan.get("period_preset") in periods.PRESETS:
        raw = {"preset": plan["period_preset"]}
    else:
        return None
    try:
        period = periods.resolve(raw)
    except ValueError:
        return None
    return period.since.isoformat(), period.until.isoformat()


def _call_period(args: dict) -> tuple[str, str] | None:
    period = args.get("period") if isinstance(args, dict) else None
    if not isinstance(period, dict):
        return None
    try:
        resolved = periods.resolve(period)
    except ValueError:
        return None
    return resolved.since.isoformat(), resolved.until.isoformat()


def _period_text(period) -> str:
    return f"{period[0]} a {period[1]}" if period else "no indicado"


def _assistant_message(result) -> dict:
    message = {"role": "assistant", "content": result.content or ""}
    if result.tool_calls:
        message["tool_calls"] = [{"id": c.id, "type": "function",
                                  "function": {"name": c.function.name, "arguments": c.function.arguments or "{}"}}
                                 for c in result.tool_calls]
    return message


def _preview(result: results.Result, with_tables: bool = False) -> str:
    """What the model sees of an output; with_tables (a file was asked for) adds the tables it holds."""
    text = result.text
    cut = len(text) > PREVIEW_CHARS
    shown = text[:PREVIEW_CHARS] + ("\n[... vista previa recortada: la salida completa se guarda para el informe ...]"
                                    if cut else "")
    return prompt_safety.wrap_untrusted("tool_result", "output", [(
        {"capability": result.capability_key, "operation": result.operation, "result_id": result.id,
         "periodo": _period_text(result.period) if result.period else None,
         "tablas": report_tables.describe(text) if with_tables else None}, shown)])


def _file_format(state) -> str:
    """The file format asked for, if a file can be made ("" otherwise)."""
    fmt = (state.get("plan") or {}).get("format") or ""
    return fmt if fmt in report_render.FILE_FORMATS and report_render.available() else ""


def _compose_prompt(state) -> str:
    fmt = _file_format(state)
    rules = (FILE_RULES.format(fmt=fmt, max_tables=MAX_FILE_TABLES, max_charts=MAX_FILE_CHARTS) if fmt
             else NO_FILE_RULES)
    return COMPOSE_PROMPT.format(file_rules=rules)


# --- Number checks ----------------------------------------------------------------------------------------

_NUMBER = re.compile(r"-?\d[\d,.]*")


def _parse_number(token: str) -> tuple[float, int] | None:
    """(value, decimals shown) of a number written as 1234.5, 1,234.5, 1.234,5 or 12,5."""
    token = token.rstrip(".,")
    if token.count(".") > 1 or ("," in token and "." in token and token.rindex(",") > token.rindex(".")):
        whole, _, tail = token.replace(".", "").partition(",")  # dots as thousands separators
    elif token.count(",") == 1 and "." not in token and len(token.split(",")[1]) != 3:
        whole, _, tail = token.partition(",")  # decimal comma: 12,5
    else:
        whole, _, tail = token.replace(",", "").partition(".")
    try:
        return float(f"{whole}.{tail}" if tail else whole), len(tail)
    except ValueError:
        return None


def numbers_in(text: str) -> list[float]:
    return [parsed[0] for parsed in map(_parse_number, _NUMBER.findall(text)) if parsed is not None]


def figure_number(value: str) -> tuple[float, int, bool] | None:
    """(number, decimals shown, is a percentage) of a figure as the model wrote it."""
    match = _NUMBER.search(value.replace(" ", "").replace("\u00a0", ""))
    parsed = _parse_number(match.group(0)) if match else None
    if parsed is None:
        return None
    return parsed[0], parsed[1], "%" in value


def value_in(value: str, candidates: list[float]) -> bool:
    parsed = figure_number(value)
    if parsed is None:
        return False
    number, decimals, percent = parsed
    tolerance = 0.5 * 10 ** -decimals + 1e-9
    for candidate in candidates:
        if abs(candidate - number) <= tolerance or (percent and abs(candidate * 100 - number) <= tolerance):
            return True
    return False


def check_draft(draft: dict, run_results: dict[str, results.Result], period) -> list[str]:
    """The problems of a draft: figures not found in the output they cite, and queries of another period."""
    problems, cache = [], {}
    for figure in draft.get("figures") or []:
        if figure.get("calculated"):
            continue
        result = run_results.get(figure.get("result_id") or "")
        label = f"\"{figure.get('label')}\" ({figure.get('value')})"
        if result is None:
            problems.append(f"{label}: no cita una salida de herramienta de este informe")
            continue
        if result.id not in cache:
            cache[result.id] = numbers_in(result.text)
        if not value_in(str(figure.get("value", "")), cache[result.id]):
            problems.append(f"{label}: no aparece en la salida {result.id}")
    if period:
        for result in run_results.values():
            if result.period and result.period != period:
                problems.append(f"La consulta {result.id} ({result.capability_name}) usó el periodo "
                                f"{_period_text(result.period)}, no el pedido ({_period_text(period)})")
    return problems


# --- Nodes -------------------------------------------------------------------------------------------------


async def guard(state: ReportState, config: RunnableConfig = None):
    reason = await prompt_safety.check_question(state["messages"][-1].content)
    if reason is None:
        return {"blocked": False, "done": False, "notes": [], "result_ids": [], "problems": [], "file": None,
                "skill": "", "draft": {}}
    log.warning("Prompt injection attempt blocked in the report agent (rule=%s)", reason)
    return {"blocked": True, **_finish(prompt_safety.BLOCKED_MESSAGE)}


def attachment_names(attachments) -> str:
    return ", ".join(a.filename for a in attachments) if attachments else "ninguno"


def plan_fields() -> str:
    return PLAN_FIELDS.format(presets=", ".join(periods.PRESETS),
                              formats=", ".join(f"{f} ({report_render.FORMAT_NAMES[f]})"
                                                for f in report_render.FILE_FORMATS))


def sources_section(specs, available, attachments) -> str:
    return SOURCES_SECTION.format(tools=_tool_list(specs),
                                  skills=skills.listing(available) or "No hay skills disponibles.",
                                  attachments=attachment_names(attachments))


def start_data_class(state, attachments) -> str:
    """What the run carries before any tool: the conversation so far and its attachments."""
    return data_classes.higher(state.get("history_data_class") or "internal",
                               data_classes.attachments_class(attachments))


def choose_model(access, data_class: str) -> agent_models.Choice:
    """The user's reports model for this data. Raises agent_models.NoModel."""
    return agent_models.resolve(access, AGENT_KEY, data_class)


def model_note(choice: agent_models.Choice) -> list[str]:
    return [PREFERENCE_SKIPPED.format(model=choice.model, preferred=choice.preferred)] if choice.preferred else []


def accept_plan(decided: dict, specs, available, attachments, model: str, data_class: str, notes: list) -> dict:
    """The state update for a report plan the model decided (intent "report")."""
    if not specs and not attachments:
        return _finish(NO_TOOLS, data_class, model)
    if decided.get("skill") not in {s.key for s in available}:
        decided["skill"] = ""
    if decided.get("format") not in FORMATS:
        decided["format"] = ""
    return {"plan": decided, "model": model, "data_class": data_class, "notes": notes}


async def plan(state: ReportState, config: RunnableConfig = None):
    conf = _conf(config)
    access, session_off = conf["access"], _session_off(config)
    attachments = attachment_context.from_config(config)
    history_class = start_data_class(state, attachments)
    try:
        choice = choose_model(access, history_class)
    except agent_models.NoModel as e:
        log.warning("Report agent model unusable for this user: %s", e)
        return _finish(NO_MODEL)
    model = choice.model
    await _progress(config, "plan", "Entendiendo la petición…")
    specs = gateway.tools_for(access, model, session_off, history_class)
    available = skills.available(access, model, session_off)
    prompt = PLAN_PROMPT.format(today=periods.today().isoformat(), sources=sources_section(specs, available, attachments),
                                plan_fields=plan_fields())
    messages = [{"role": "system", "content": prompt + prompt_safety.UNTRUSTED_RULE}, *_history(state)]
    try:
        result = await model_gateway.chat(access, model, messages, history_class, json_schema=PLAN_SCHEMA,
                                          agent_key=AGENT_KEY)
        decided = json.loads(result.content or "{}")
    except ModelError as e:
        log.warning("Report plan failed: %s", e)
        return _finish(e.message if e.code in ("budget", "denied", "data_class") else FAILED)
    except (json.JSONDecodeError, TypeError):
        log.warning("Report plan was not valid JSON")
        return _finish(FAILED)
    intent = decided.get("intent")
    if intent in ("clarify", "chat"):
        return _finish(decided.get("reply") or FAILED, history_class, model)
    return accept_plan(decided, specs, available, attachments, model, history_class, model_note(choice))


async def prepare(state: ReportState, config: RunnableConfig = None):
    """The skill's model when this user may use it with this conversation's data, then its instructions."""
    conf = _conf(config)
    access, claims, session_off = conf["access"], conf.get("claims") or {}, _session_off(config)
    key, model, data_class = state["plan"].get("skill"), state["model"], state["data_class"]
    if not key:
        return {"skill": ""}
    try:
        skill = skills.get(access, key, model, session_off)
        own = skills.model_for(access, skill, needs_tools=True, needs_json_schema=True,
                               data_class=_higher(data_class, skill.data_class))
        if own and own != model:
            try:
                skills.get(access, key, own, session_off)  # its required tools are readable by its model
                model = own
            except skills.SkillError:
                pass
    except skills.SkillError:
        return {"skill": ""}
    await _progress(config, "skill", f"Usando el procedimiento «{skill.name}»…")
    skills.run_tool(access, claims, skills.LOAD_SKILL, {"name": key}, model, session_off)  # audits the load
    return {"skill": key, "skill_version": skill.version, "model": model,
            "data_class": _higher(data_class, skill.data_class)}


def keep_attachments(access, attachments) -> dict[str, str]:
    """Keeps the text of each document attachment like a tool output (results.py), so the report's figures
    can cite it and be verified against it. Returns attachment id -> result_id."""
    kept = {}
    data_class = data_classes.attachments_class(attachments)
    for attachment in attachments:
        if attachment.kind != "document":
            continue
        stored = results.put(access.user_id, ATTACHMENT_CAPABILITY, attachment.filename, ATTACHMENT_OPERATION, {},
                             data_class, "\n\n".join(attachment.chunks), attachment.truncated)
        kept[attachment.id] = stored.id
    return kept


def act_system(instructions: str, period: str, metrics: str, fmt: str, max_calls: int, skill: str = "") -> str:
    """Instructions (editable) → plan and tool rules → skill → safety base (fixed, last)."""
    return (instructions + ACT_PROMPT.format(period=period, metrics=metrics, fmt=fmt, max_calls=max_calls) + skill
            + prompt_safety.UNTRUSTED_RULE)


def _prompt_preview(text: str) -> str:
    return act_system(text, "(el periodo del plan)", "(los datos pedidos)", "(el formato pedido)", 12)


prompts.register(AGENT_KEY, INSTRUCTIONS, _prompt_preview)


def _act_messages(state, access, session_off, max_calls, attachment_parts=None, config=None) -> list[dict]:
    plan_ = state["plan"]
    skill = ""
    if state.get("skill"):
        loaded = skills.load(access, state["skill"], state["model"], session_off)
        skill = SKILL_SECTION.format(name=loaded["skill"].name, version=loaded["skill"].version,
                                     read_tool=skills.READ_SKILL_FILE, instructions=loaded["instructions"])
    system = act_system(prompts.for_run(AGENT_KEY, config), _period_text(_period(plan_)),
                        ", ".join(plan_.get("metrics") or []) or "los que pida el usuario",
                        plan_.get("format") or "no indicado", max_calls, skill)
    history = _history(state)
    messages = [{"role": "system", "content": system}, *history[:-1]]
    if attachment_parts:
        messages.append({"role": "user", "content": attachment_parts})  # data, right before the question
    return [*messages, *history[-1:]]


async def act(state: ReportState, config: RunnableConfig = None):
    conf = _conf(config)
    access, claims, session_off = conf["access"], conf.get("claims") or {}, _session_off(config)
    max_calls = int(conf.get("max_tool_calls") or 12)
    model, data_class = state["model"], state["data_class"]
    specs = {s.name: s for s in gateway.tools_for(access, model, session_off, data_class)}
    tools = [s.as_openai_tool() for s in specs.values()]
    if state.get("skill"):
        tools += [t for t in skills.tool_specs() if t["function"]["name"] == skills.READ_SKILL_FILE]
    attachments = attachment_context.from_config(config)
    result_ids, parts = [], None
    if attachments:
        kept = keep_attachments(access, attachments)
        result_ids += list(kept.values())
        data_class = data_classes.higher(data_class, data_classes.attachments_class(attachments))
        parts, _ = await asyncio.to_thread(attachment_context.build, attachments, state["messages"][-1].content,
                                           agent_models.supports_vision(model), kept)
    try:
        messages = _act_messages(state, access, session_off, max_calls, parts, config)
    except skills.SkillError:
        return _finish(FAILED)
    names = {s.capability_key: s.description.split(":", 1)[0] for s in specs.values()}
    calls, notes = 0, list(state.get("notes") or [])
    try:
        while True:
            offered = tools if calls < max_calls else None
            reply = await model_gateway.chat(access, model, messages, data_class, tools=offered, agent_key=AGENT_KEY)
            if not reply.tool_calls:
                break
            messages.append(_assistant_message(reply))
            for call in reply.tool_calls:
                name = call.function.name
                try:
                    args = json.loads(call.function.arguments or "{}")
                except json.JSONDecodeError:
                    args = None
                skill_file = name == skills.READ_SKILL_FILE and bool(state.get("skill"))
                if name not in specs and not skill_file:
                    content = "Esa herramienta no existe o no está disponible."
                elif calls >= max_calls:
                    content = "Límite de llamadas alcanzado: redacta el informe con los datos que ya tienes."
                elif skill_file:
                    calls += 1
                    content = skills.run_tool(access, claims, name, {**(args or {}), "name": state["skill"]},
                                              model, session_off)
                else:
                    calls += 1
                    spec = specs[name]
                    await _progress(config, "tool", f"Consultando {names.get(spec.capability_key, spec.capability_key)}…")
                    try:
                        out = await gateway.call(access, claims, spec.capability_key, spec.operation, args,
                                                 input_data_class=data_class, reader=model, session_off=session_off)
                    except CapabilityError as e:
                        content = e.message
                    else:
                        data_class = _higher(data_class, out.data_class)
                        stored = results.put(access.user_id, spec.capability_key,
                                             names.get(spec.capability_key, spec.capability_key), spec.operation,
                                             args, out.data_class, out.full_text or out.text, out.truncated,
                                             _call_period(args))
                        result_ids.append(stored.id)
                        content = _preview(stored, with_tables=bool(_file_format(state)))
                messages.append({"role": "tool", "tool_call_id": call.id, "content": content})
        await _progress(config, "write", "Redactando el informe…")
        messages.append({"role": "user", "content": _compose_prompt(state)})
        final = await model_gateway.chat(access, model, messages, data_class, json_schema=DRAFT_SCHEMA,
                                         agent_key=AGENT_KEY)
        draft = json.loads(final.content or "{}")
    except ModelError as e:
        log.warning("Report agent model call failed: %s", e)
        return _finish(e.message if e.code in ("budget", "denied", "data_class") else FAILED)
    except (json.JSONDecodeError, TypeError):
        log.warning("Report draft was not valid JSON")
        return _finish(FAILED)
    return {"result_ids": result_ids, "draft": draft, "data_class": data_class, "notes": notes}


def _run_results(state, access) -> dict[str, results.Result]:
    found = {}
    for result_id in state.get("result_ids") or []:
        result = results.get(access.user_id, result_id)
        if result is not None:
            found[result_id] = result
    return found


async def verify(state: ReportState, config: RunnableConfig = None):
    """Deterministic checks of the draft; one correction round with the outputs it cites."""
    access = _conf(config)["access"]
    run_results = _run_results(state, access)
    period = _period(state["plan"])
    draft = state["draft"]
    problems = check_draft(draft, run_results, period)
    figure_problems = [p for p in problems if not p.startswith("La consulta")]
    if not figure_problems or not run_results:
        return {"problems": problems}
    await _progress(config, "verify", "Comprobando las cifras…")
    with_tables = bool(_file_format(state))
    outputs = "\n".join(_preview(r, with_tables) for r in run_results.values())
    messages = [
        {"role": "system", "content": "Corriges informes de Cooperativa Barcelona usando solo las salidas de "
                                      "herramientas que se te dan." + prompt_safety.UNTRUSTED_RULE},
        {"role": "user", "content": outputs},
        {"role": "user", "content": FIX_PROMPT.format(problems="\n".join(f"- {p}" for p in figure_problems),
                                                      draft=json.dumps(draft, ensure_ascii=False))},
    ]
    try:
        fixed = await model_gateway.chat(access, state["model"], messages, state["data_class"],
                                         json_schema=DRAFT_SCHEMA, agent_key=AGENT_KEY)
        fixed_draft = json.loads(fixed.content or "{}")
        if not isinstance(fixed_draft.get("answer"), str):
            raise TypeError("no answer")
    except (ModelError, json.JSONDecodeError, TypeError) as e:
        log.warning("Report correction failed: %s", type(e).__name__)
        return {"problems": problems}
    return {"draft": fixed_draft, "problems": check_draft(fixed_draft, run_results, period)}


def _sources(state, run_results) -> list[dict]:
    cited = [f.get("result_id") for f in state["draft"].get("figures") or [] if f.get("result_id") in run_results]
    used = list(dict.fromkeys(cited)) or list(run_results)
    return [{"result_id": r.id, "capability": r.capability_name, "capability_key": r.capability_key,
             "operation": r.operation, "period": {"since": r.period[0], "until": r.period[1]} if r.period else None,
             "truncated_preview": r.truncated}
            for r in (run_results[i] for i in used)]


async def render(state: ReportState, config: RunnableConfig = None):
    fmt = state["plan"].get("format") or ""
    if fmt not in report_render.FILE_FORMATS:
        return {"file": None}
    notes = list(state.get("notes") or [])
    if not report_render.available():
        return {"file": None, "notes": [*notes, NO_FILE.format(fmt=fmt)]}
    conf = _conf(config)
    access, claims = conf["access"], conf.get("claims") or {}
    await _progress(config, "render", f"Generando el archivo {fmt}…")
    run_results = _run_results(state, access)
    draft = state["draft"]
    period = _period(state["plan"])
    skill_name = None
    if state.get("skill"):
        try:
            skill_name = skills.get(access, state["skill"], state["model"], _session_off(config)).name
        except skills.SkillError:
            skill_name = state["skill"]
    report = {"format": fmt, "title": draft.get("title") or "Informe",
              "markdown": draft.get("answer") or "", "figures": draft.get("figures") or [],
              "tables": (draft.get("tables") or [])[:MAX_FILE_TABLES],
              "charts": (draft.get("charts") or [])[:MAX_FILE_CHARTS],
              "sources": _sources(state, run_results), "result_ids": list(run_results),
              "skill": state.get("skill") or None, "skill_name": skill_name,
              "requested_by": claims.get("name") or "", "period": period,
              "unverified": state.get("problems") or [], "data_class": state["data_class"],
              # The chat conversation it belongs to (GET /reports?conversation_id=)
              "conversation_id": conf.get("conversation_id")}
    file = await report_render.render(access, report)
    if file is None:
        return {"file": None, "notes": [*notes, NO_FILE.format(fmt=fmt)]}
    notes += [n for n in file.pop("notes", None) or [] if n not in notes]
    until = str(file.get("expires_at") or "")[:10]
    notes.append(FILE_READY.format(filename=file.get("filename"), until=until))
    return {"file": file, "notes": notes}


def _sources_markdown(sources: list[dict]) -> str:
    if not sources:
        return ""
    lines = ["", "**Fuentes**"]
    for s in sources:
        period = f" · {s['period']['since']} a {s['period']['until']}" if s["period"] else ""
        lines.append(f"- {s['capability']} ({s['operation']}){period}")
    return "\n".join(lines)


async def answer(state: ReportState, config: RunnableConfig = None):
    access = _conf(config)["access"]
    run_results = _run_results(state, access)
    draft, problems = state["draft"], state.get("problems") or []
    text = draft.get("answer") or FAILED
    for note in state.get("notes") or []:
        text += f"\n\n_{note}_"
    if problems:
        text += "\n\n**Atención:** no pude comprobar todo contra los datos de origen:\n" + \
                "\n".join(f"- {p}" for p in problems)
    sources = _sources(state, run_results)
    text += _sources_markdown(sources)
    report = {"answer": text, "title": draft.get("title"), "sources": sources,
              "figures": draft.get("figures") or [], "unverified": problems, "file": state.get("file"),
              "skill": state.get("skill") or None, "format": state["plan"].get("format") or None,
              # What the answer used: a reconnect to this conversation needs them again (conversations)
              "model": state["model"],
              "capabilities": sorted({r.capability_key for r in run_results.values()
                                      if r.capability_key != ATTACHMENT_CAPABILITY}
                                     | ({state["skill"]} if state.get("skill") else set())),
              "attachments": [r.capability_name for r in run_results.values()
                              if r.capability_key == ATTACHMENT_CAPABILITY]}
    history_class = _higher(state.get("history_data_class") or "internal", state["data_class"])
    return {"report": report, "messages": [AIMessage(content=text)], "history_data_class": history_class}


def _after(next_node: str):
    return lambda state: END if state.get("done") else next_node


workflow = StateGraph(ReportState)
workflow.add_node("guard", guard)
workflow.add_node("plan", plan)
workflow.add_node("prepare", prepare)
workflow.add_node("act", act)
workflow.add_node("verify", verify)
workflow.add_node("render", render)
workflow.add_node("answer", answer)
workflow.set_entry_point("guard")
workflow.add_conditional_edges("guard", _after("plan"))
workflow.add_conditional_edges("plan", _after("prepare"))
workflow.add_edge("prepare", "act")
workflow.add_conditional_edges("act", _after("verify"))
workflow.add_edge("verify", "render")
workflow.add_edge("render", "answer")
workflow.add_edge("answer", END)

app_reports_graph = workflow.compile(checkpointer=MemorySaver())
