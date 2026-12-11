"""Which model each agent answers with, for each user (migration 0019).

Candidates, in order; the first one this user may use for the conversation's data class wins:
  1. the user's own choice (user_model_preferences), picked among the models they were allowed;
  2. the default an admin set for the user's department;
  3. the default an admin set for one of the user's roles (several: by role key);
  4. the agent's model in the environment (DOCUMENTS_AGENT_MODEL, REPORTS_AGENT_MODEL; default
     openai:CHAT_MODEL).
"May use" is the model gateway's check (allowlist, RBAC `use` on the model, data class, the features the
agent needs, budget at call time): a default or a choice never grants a model. A candidate that fails is
skipped, so a conversation whose data became more restricted moves on to a model that may read it.

The documents agent's environment default stays open to everyone who may use the agent, as it was before
the agent moved to the gateway (`ungated`, see providers/gateway.py). The reports agent's needs a grant.
"""
import logging
import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from core import llm
from core.config import CHAT_MODEL, SUPABASE_SCHEMA, _plain, global_supabase_client
from providers import effort, gateway, registry
from providers.gateway import ModelError
from rbac.model import Access

log = logging.getLogger("providers")

DEFAULTS_TABLE = "agent_model_defaults"
PREFERENCES_TABLE = "user_model_preferences"
CACHE_SECONDS = float(os.getenv("CAPABILITY_CACHE_SECONDS", "30"))
MAX_DEPARTMENT_CHARS = 200


@dataclass(frozen=True)
class AgentSpec:
    name: str
    env: str
    needs_tools: bool
    needs_json_schema: bool
    ungated_default: bool


AGENTS = {
    "documents": AgentSpec("Documentos", "DOCUMENTS_AGENT_MODEL", needs_tools=False, needs_json_schema=True,
                           ungated_default=True),
    "reports": AgentSpec("Informes", "REPORTS_AGENT_MODEL", needs_tools=True, needs_json_schema=True,
                         ungated_default=False),
}
SOURCES = ("user", "department", "role", "env")


class NoModel(Exception):
    """No candidate model may be used by this user for this data."""

    def __init__(self, agent: str, data_class: str, errors: list[str]):
        super().__init__(f"{agent} at {data_class}: {'; '.join(errors)}")
        self.agent, self.data_class, self.errors = agent, data_class, errors


@dataclass(frozen=True)
class Choice:
    model: str  # "provider:model_id"
    source: str  # user | department | role | env
    preferred: str | None = None  # the user's own choice when it could not be used (and something else was)
    # Why `preferred` was skipped: "data_class" (it may not read this conversation's data) or "unavailable"
    preferred_reason: str | None = None
    data_class: str | None = field(default=None, compare=False)  # the data class the choice was made for


NOTICE_TEXT = {
    "data_class": "Se usó {model}: el modelo que elegiste ({preferred}) no puede recibir estos datos.",
    "unavailable": "Se usó {model}: el modelo que elegiste ({preferred}) ya no está disponible para ti.",
}


def model_notice(choice: "Choice | None") -> dict | None:
    """The structured notice for an answer that did not use the user's chosen model, for the UI to show next
    to «Modelo: …» (answers carry it as `model_notice`; null when the user's choice was used):
    {"model", "preferred", "reason": "data_class" | "unavailable", "data_class", "message"}."""
    if choice is None or not choice.preferred:
        return None
    reason = choice.preferred_reason or "unavailable"
    return {"model": choice.model, "preferred": choice.preferred, "reason": reason,
            "data_class": choice.data_class,
            "message": NOTICE_TEXT[reason].format(model=choice.model, preferred=choice.preferred)}


def _db():
    return global_supabase_client.schema(SUPABASE_SCHEMA)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize(ref: str) -> str:
    """'gpt-4o' -> 'openai:gpt-4o'. Raises ValueError."""
    return str(llm.parse_model(ref))


def env_default(agent: str) -> str:
    raw = os.getenv(AGENTS[agent].env) or f"openai:{CHAT_MODEL}"
    try:
        return normalize(raw)
    except ValueError:
        return raw


def ungated(agent: str, ref: str) -> bool:
    if not AGENTS[agent].ungated_default:
        return False
    try:
        return normalize(ref) == env_default(agent)
    except ValueError:
        return False


def authorize(access: Access, agent: str, ref: str, data_class: str) -> gateway.Authorized:
    """Whether this user may use `ref` for this agent's work on data of `data_class`. Raises ModelError."""
    spec = AGENTS[agent]
    return gateway.authorize(access, ref, data_class, needs_tools=spec.needs_tools,
                             needs_json_schema=spec.needs_json_schema, ungated=ungated(agent, ref))


async def chat(access: Access, agent: str, ref: str, messages: list, data_class: str, **kwargs):
    """model_gateway.chat on the agent's model (usage recorded under the agent). Raises ModelError."""
    kwargs.setdefault("agent_key", agent)
    return await gateway.chat(access, ref, messages, data_class, ungated=ungated(agent, ref), **kwargs)


def supports_vision(ref: str) -> bool:
    try:
        parsed = llm.parse_model(ref)
    except ValueError:
        return False
    model = registry.snapshot().models.get(str(parsed))
    if model is None:
        return parsed.provider == llm.OPENAI  # a core OpenAI model (ungated default)
    return model.supports_vision


# --- Defaults set by admins (cached like the registries) ---------------------------------------------------

_lock = threading.Lock()
_defaults: tuple[float, list[dict]] | None = None
_preferences: dict[str, tuple[float, dict]] = {}


def invalidate(user_id=None) -> None:
    global _defaults
    with _lock:
        if user_id is None:
            _defaults = None
            _preferences.clear()
        else:
            _preferences.pop(str(user_id), None)


def _all_defaults() -> list[dict]:
    global _defaults
    now = time.monotonic()
    with _lock:
        if _defaults is not None and now - _defaults[0] < CACHE_SECONDS:
            return _defaults[1]
    rows = _db().table(DEFAULTS_TABLE).select("*").execute().data
    with _lock:
        _defaults = (now, rows)
    return rows


def preferences(user_id) -> dict:
    """{agent: model} the user chose."""
    key = str(user_id)
    now = time.monotonic()
    with _lock:
        cached = _preferences.get(key)
        if cached is not None and now - cached[0] < CACHE_SECONDS:
            return cached[1]
    rows = _db().table(PREFERENCES_TABLE).select("agent_key,model").eq("user_id", key).execute().data
    found = {r["agent_key"]: r["model"] for r in rows}
    with _lock:
        _preferences[key] = (now, found)
    return found


def candidates(access: Access, agent: str) -> list[tuple[str, str]]:
    """(model, source) in the order they are tried, without repeats. A table that can't be read is skipped
    (the environment default is always there)."""
    found: list[tuple[str, str]] = []
    try:
        chosen = preferences(access.user_id).get(agent)
        if chosen:
            found.append((chosen, "user"))
    except Exception:
        log.exception("Could not read the model preferences of user %s", access.user_id)
    try:
        rows = [r for r in _all_defaults() if r["agent_key"] == agent]
    except Exception:
        log.exception("Could not read the agent model defaults")
        rows = []
    department = _plain(access.subject.department or "")
    if department:
        found += [(r["model"], "department") for r in rows
                  if r.get("department") and _plain(r["department"]) == department]
    held = sorted(access.roles, key=lambda h: h.role.key)
    by_role = {r["role_id"]: r["model"] for r in rows if r.get("role_id")}
    found += [(by_role[h.role.id], "role") for h in held if h.role.id in by_role]
    found.append((env_default(agent), "env"))
    seen, unique = set(), []
    for ref, source in found:
        try:
            ref = normalize(ref)
        except ValueError:
            continue
        if ref not in seen:
            seen.add(ref)
            unique.append((ref, source))
    return unique


def resolve(access: Access, agent: str, data_class: str) -> Choice:
    """The model this agent uses for this user on data of `data_class`. Raises NoModel."""
    errors, preferred, reason = [], None, None
    for ref, source in candidates(access, agent):
        try:
            authorize(access, agent, ref, data_class)
        except ModelError as e:
            errors.append(f"{ref} ({e.code})")
            if source == "user":
                preferred, reason = ref, "data_class" if e.code == "data_class" else "unavailable"
            continue
        return Choice(ref, source, preferred, reason, data_class)
    raise NoModel(agent, data_class, errors)


def available(access: Access, agent: str, data_class: str = "public") -> list[dict]:
    """The models this user may pick for the agent (for the model picker), with what each may read."""
    spec = AGENTS[agent]
    snap = registry.snapshot()
    refs = set(gateway.models_for(access, data_class, spec.needs_tools, spec.needs_json_schema))
    default = env_default(agent)
    try:
        authorize(access, agent, default, data_class)
        refs.add(default)
    except ModelError:
        pass
    out = []
    for ref in sorted(refs):
        model = snap.models.get(ref)
        if model is None:
            model = gateway.core_model(llm.parse_model(ref).model)
        out.append({"model": ref, "name": model.name or ref, "provider": model.provider,
                    "max_data_class": model.max_data_class, "supports_vision": model.supports_vision,
                    # Reasoning effort a conversation may pick on it, lowest first ("auto" last); [] takes none
                    "efforts": effort.options(model.efforts, model.effort_auto)})
    return out


def my_models(access: Access, agents) -> dict:
    """For GET /me/models: per agent, the user's choice, the model they get by default (and why), and the
    models they may pick."""
    try:
        chosen = preferences(access.user_id)
    except Exception:
        log.exception("Could not read the model preferences of user %s", access.user_id)
        chosen = {}
    out = {}
    for agent in agents:
        try:
            current = resolve(access, agent, "internal")
            effective = {"model": current.model, "source": current.source}
        except NoModel:
            effective = None
        out[agent] = {"name": AGENTS[agent].name, "chosen": chosen.get(agent), "effective": effective,
                      "environment_default": env_default(agent), "models": available(access, agent)}
    return out


# --- Writing -----------------------------------------------------------------------------------------------


def set_preference(access: Access, agent: str, ref: str) -> str:
    """Raises ValueError when the user may not pick it."""
    ref = normalize(ref)
    if ref not in {m["model"] for m in available(access, agent)}:
        raise ValueError("No puedes usar ese modelo con este asistente.")
    table = _db().table(PREFERENCES_TABLE)
    row = {"user_id": str(access.user_id), "agent_key": agent, "model": ref, "updated_at": _now()}
    if table.select("agent_key").eq("user_id", row["user_id"]).eq("agent_key", agent).execute().data:
        _db().table(PREFERENCES_TABLE).update({"model": ref, "updated_at": row["updated_at"]}) \
            .eq("user_id", row["user_id"]).eq("agent_key", agent).execute()
    else:
        table.insert(row).execute()
    invalidate(access.user_id)
    return ref


def clear_preference(access: Access, agent: str) -> bool:
    rows = _db().table(PREFERENCES_TABLE).delete().eq("user_id", str(access.user_id)).eq("agent_key", agent) \
        .execute().data
    invalidate(access.user_id)
    return bool(rows)


def validate_default_model(agent: str, ref: str) -> str:
    """An admin default must be a listed, enabled model with what the agent needs, or the agent's
    environment default. Raises ValueError."""
    ref = normalize(ref)
    spec = AGENTS[agent]
    model = registry.snapshot().models.get(ref)
    if model is None:
        if ref == env_default(agent):
            return ref
        raise ValueError("Ese modelo no está en la lista de modelos permitidos.")
    if not model.enabled or not model.available:
        raise ValueError("Ese modelo está desactivado o el proveedor ya no lo ofrece.")
    if spec.needs_tools and not model.supports_tools:
        raise ValueError("Este asistente necesita un modelo que admita herramientas.")
    if spec.needs_json_schema and not model.supports_json_schema:
        raise ValueError("Este asistente necesita un modelo que admita respuestas con esquema JSON.")
    return ref


def list_defaults(agent: str | None = None) -> list[dict]:
    query = _db().table(DEFAULTS_TABLE).select("*")
    if agent:
        query = query.eq("agent_key", agent)
    rows = query.execute().data
    return sorted(rows, key=lambda r: (r["agent_key"], r.get("department") or "", str(r.get("role_id") or "")))


def get_default(default_id: str) -> dict | None:
    rows = _db().table(DEFAULTS_TABLE).select("*").eq("id", str(default_id)).execute().data
    return rows[0] if rows else None


def set_default(agent: str, ref: str, by: str, role_id: str | None = None, department: str | None = None) -> dict:
    """Creates or replaces the default of the agent for the role or the department. Raises ValueError."""
    if (role_id is None) == (department is None):
        raise ValueError("Indica un rol o un departamento.")
    ref = validate_default_model(agent, ref)
    if department is not None:
        department = department.strip()
        if not department or len(department) > MAX_DEPARTMENT_CHARS:
            raise ValueError("Departamento no válido.")
        existing = [r for r in list_defaults(agent) if r.get("department") and
                    _plain(r["department"]) == _plain(department)]
    else:
        existing = [r for r in list_defaults(agent) if str(r.get("role_id")) == str(role_id)]
    now = _now()
    if existing:
        row = _db().table(DEFAULTS_TABLE).update({"model": ref, "updated_at": now, "updated_by": by}) \
            .eq("id", existing[0]["id"]).execute().data[0]
    else:
        row = _db().table(DEFAULTS_TABLE).insert({
            "id": str(uuid.uuid4()), "agent_key": agent, "role_id": str(role_id) if role_id else None, "department": department,
            "model": ref, "created_at": now, "created_by": by,
        }).execute().data[0]
    invalidate()
    return row


def delete_default(default_id: str) -> dict | None:
    rows = _db().table(DEFAULTS_TABLE).delete().eq("id", str(default_id)).execute().data
    invalidate()
    return rows[0] if rows else None
