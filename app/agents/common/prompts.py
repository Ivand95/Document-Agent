"""Agent prompts (WP14, migration 0021): each agent's editable instructions, versioned, with role addenda
and starter prompts.

Every agent builds its system prompt in code, always in this order:
  1. the agent's instructions (persona, tone, domain rules): the active version's text, edited by admins;
  2. role addenda: extra instructions for the user's roles, from the same version (in role key order);
  3. the agent's fixed rules: the JSON fields the code reads, the report plan and tool loop, the
     attachment rules. Not editable, so an edit can't break what the code expects back;
  4. skills (reports), then the safety base (prompt_safety.UNTRUSTED_RULE): not editable, and last, so
     nothing written before it can override it.
Version 1 of each agent is the wording that was in the code (source "builtin", added at start-up by
sync_builtin), so behaviour doesn't change until an admin activates another version. When the code's
wording changes, a new builtin version is added, and it becomes active only if a builtin one was active.

A version never changes once saved: an admin saves a new one, previews it (the composed prompt), tries it
(one question, as themselves; api/admin/agent_prompts.py), activates it, and can activate an older one to
roll back. Every step is audited. The active version is cached for CAPABILITY_CACHE_SECONDS; if the
database can't be read, the agents use the code's wording (and say so in the log).

Starter prompts are the suggested questions the chat shows as buttons (GET /me/starter-prompts): per
agent, each one for everyone or only for some roles.
"""
import hashlib
import json
import logging
import os
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable

from core.config import SUPABASE_SCHEMA, global_supabase_client

log = logging.getLogger("agent")

VERSIONS_TABLE = "agent_prompt_versions"
ACTIVE_TABLE = "agent_prompt_active"
AGENTS = {"documents": "Documentos", "reports": "Informes", "assistant": "Asistente", "audio": "Llamadas"}
CACHE_SECONDS = float(os.getenv("CAPABILITY_CACHE_SECONDS", "30"))
MIN_INSTRUCTIONS, MAX_INSTRUCTIONS = 20, 20_000
MAX_ADDENDUM, MAX_ADDENDA = 4_000, 30
MAX_STARTERS, MIN_STARTER, MAX_STARTER = 20, 3, 200
MAX_NOTES = 2_000
ROLE_HEADER = "Indicaciones adicionales para el rol del usuario:"


class PromptError(ValueError):
    """A version that can't be saved; problems lists every reason (in Spanish)."""

    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


@dataclass(frozen=True)
class Prompt:
    agent_key: str
    instructions: str
    role_addenda: dict = field(default_factory=dict)
    starter_prompts: tuple = ()
    version: int | None = None  # None: the code's wording, not read from the database
    version_id: str | None = None
    source: str = "builtin"

    def text(self, roles=()) -> str:
        """The editable part of the system prompt for a user with these roles (steps 1 and 2)."""
        parts = [self.instructions.strip()]
        addenda = [self.role_addenda[r].strip() for r in sorted(set(roles or ())) if self.role_addenda.get(r)]
        if addenda:
            parts.append(ROLE_HEADER + "\n" + "\n".join(addenda))
        return "\n\n".join(parts)

    def starters(self, roles=()) -> list[str]:
        mine = set(roles or ())
        return [s["text"] for s in self.starter_prompts if not s.get("roles") or mine & set(s["roles"])]


@dataclass(frozen=True)
class _Registered:
    instructions: str
    preview: Callable[[str], str]


_registered: dict[str, _Registered] = {}
_cache: dict[str, tuple[float, Prompt]] = {}
_lock = threading.Lock()


def register(agent_key: str, instructions: str, preview: Callable[[str], str]) -> None:
    """Called by each agent module: its wording (version 1) and how its whole system prompt is put together
    around the editable text (for the admins' preview; placeholders where the run fills in data)."""
    if agent_key not in AGENTS:
        raise ValueError(f"unknown agent {agent_key}")
    _registered[agent_key] = _Registered(instructions.strip(), preview)


def _load_agents() -> None:
    """Imports the agent modules, so every agent's wording is registered (lazily: they are heavy)."""
    import agents.assistant.graph  # noqa: F401  (imports documents and reports)
    import agents.audio.graph  # noqa: F401


def builtin(agent_key: str) -> Prompt:
    if agent_key not in _registered:
        _load_agents()
    return Prompt(agent_key, _registered[agent_key].instructions)


def preview(prompt: Prompt, roles=()) -> str:
    if prompt.agent_key not in _registered:
        _load_agents()
    return _registered[prompt.agent_key].preview(prompt.text(roles))


def _db():
    return global_supabase_client.schema(SUPABASE_SCHEMA)


def sha256(instructions: str, role_addenda: dict, starter_prompts: list) -> str:
    payload = json.dumps([instructions, role_addenda, starter_prompts], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()


def from_row(row: dict) -> Prompt:
    return Prompt(row["agent_key"], row["instructions"], dict(row.get("role_addenda") or {}),
                  tuple(row.get("starter_prompts") or ()), row["version"], str(row["id"]), row.get("source") or "admin")


# --- Runtime -------------------------------------------------------------------------------------------


def invalidate(agent_key: str | None = None) -> None:
    with _lock:
        if agent_key is None:
            _cache.clear()
        else:
            _cache.pop(agent_key, None)


def active(agent_key: str) -> Prompt:
    """The version the agent uses now (cached), or the code's wording if none is set or the database fails."""
    now = time.monotonic()
    with _lock:
        hit = _cache.get(agent_key)
    if hit and now - hit[0] < CACHE_SECONDS:
        return hit[1]
    try:
        row = active_row(agent_key)
        version = get_version(row["version_id"]) if row else None
        prompt = from_row(version) if version else builtin(agent_key)
    except Exception:
        log.exception("Could not read the active %s prompt; using the built-in wording", agent_key)
        return hit[1] if hit else builtin(agent_key)
    with _lock:
        _cache[agent_key] = (now, prompt)
    return prompt


def _conf(config) -> dict:
    return (config or {}).get("configurable") or {}


def roles_of(config) -> list[str]:
    conf = _conf(config)
    if conf.get("prompt_roles") is not None:
        return list(conf["prompt_roles"])
    access = conf.get("access")
    return list(access.role_keys) if access is not None else []


def for_run(agent_key: str, config=None) -> str:
    """The editable part of this agent's system prompt for this run: the version an admin is trying
    (config "prompt_version", a Prompt of this agent) or the active one, with the user's role addenda."""
    prompt = _conf(config).get("prompt_version")
    if not isinstance(prompt, Prompt) or prompt.agent_key != agent_key:
        prompt = active(agent_key)
    return prompt.text(roles_of(config))


def starters_for(agent_key: str, roles) -> list[str]:
    return active(agent_key).starters(roles)


# --- Versions ------------------------------------------------------------------------------------------


def list_versions(agent_key: str) -> list[dict]:
    return _db().table(VERSIONS_TABLE).select("*").eq("agent_key", agent_key).order("version").execute().data


def get_version(version_id) -> dict | None:
    rows = _db().table(VERSIONS_TABLE).select("*").eq("id", str(version_id)).execute().data
    return rows[0] if rows else None


def active_row(agent_key: str) -> dict | None:
    rows = _db().table(ACTIVE_TABLE).select("*").eq("agent_key", agent_key).execute().data
    return rows[0] if rows else None


def role_keys() -> set[str]:
    return {r["key"] for r in _db().table("roles").select("key").execute().data}


def validate(instructions, role_addenda, starter_prompts, notes, known_roles: set[str]) -> tuple:
    """(instructions, role_addenda, starter_prompts, notes) cleaned up. Raises PromptError."""
    problems = []
    instructions = (instructions or "").strip() if isinstance(instructions, str) else ""
    if not MIN_INSTRUCTIONS <= len(instructions) <= MAX_INSTRUCTIONS:
        problems.append(f"Las instrucciones deben tener entre {MIN_INSTRUCTIONS} y {MAX_INSTRUCTIONS} caracteres.")
    addenda = {}
    if not isinstance(role_addenda, dict) or len(role_addenda) > MAX_ADDENDA:
        problems.append(f"role_addenda: un objeto {{rol: texto}} de hasta {MAX_ADDENDA} roles.")
        role_addenda = {}
    for role, text in role_addenda.items():
        text = text.strip() if isinstance(text, str) else ""
        if role not in known_roles:
            problems.append(f"Rol desconocido: {role}.")
        elif not 1 <= len(text) <= MAX_ADDENDUM:
            problems.append(f"Las indicaciones del rol {role} deben tener entre 1 y {MAX_ADDENDUM} caracteres.")
        else:
            addenda[role] = text
    starters = []
    if not isinstance(starter_prompts, list) or len(starter_prompts) > MAX_STARTERS:
        problems.append(f"starter_prompts: una lista de hasta {MAX_STARTERS} sugerencias.")
        starter_prompts = []
    for item in starter_prompts:
        item = {"text": item} if isinstance(item, str) else item
        text = item.get("text").strip() if isinstance(item, dict) and isinstance(item.get("text"), str) else ""
        roles = item.get("roles") if isinstance(item, dict) else None
        roles = [] if roles is None else roles
        if not MIN_STARTER <= len(text) <= MAX_STARTER or "\n" in text:
            problems.append(f"Cada sugerencia es una línea de {MIN_STARTER} a {MAX_STARTER} caracteres.")
            continue
        if not isinstance(roles, list) or not all(isinstance(r, str) for r in roles):
            problems.append("roles de una sugerencia: una lista de claves de rol.")
            continue
        unknown = sorted(set(roles) - known_roles)
        if unknown:
            problems.append(f"Rol desconocido en una sugerencia: {', '.join(unknown)}.")
            continue
        starters.append({"text": text, "roles": sorted(set(roles))})
    if notes is not None and (not isinstance(notes, str) or len(notes) > MAX_NOTES):
        problems.append(f"Las notas tienen como máximo {MAX_NOTES} caracteres.")
    if problems:
        raise PromptError(problems)
    return instructions, addenda, starters, (notes.strip() or None) if isinstance(notes, str) else None


def _next_version(agent_key: str) -> int:
    rows = list_versions(agent_key)
    return max((r["version"] for r in rows), default=0) + 1


def create_version(agent_key: str, instructions, role_addenda, starter_prompts, notes, user_id, by: str,
                   source: str = "admin") -> dict:
    """A new version (not active). Raises PromptError."""
    if agent_key not in AGENTS:
        raise PromptError([f"Agente desconocido: {agent_key}."])
    known = role_keys() if (role_addenda or any(isinstance(s, dict) and s.get("roles")
                                                 for s in starter_prompts or [])) else set()
    instructions, addenda, starters, notes = validate(instructions, role_addenda or {}, starter_prompts or [],
                                                      notes, known)
    row = {"agent_key": agent_key, "version": _next_version(agent_key), "instructions": instructions,
           "role_addenda": addenda, "starter_prompts": starters, "notes": notes,
           "sha256": sha256(instructions, addenda, starters), "source": source,
           "created_by_user": user_id, "created_by": by}
    return _db().table(VERSIONS_TABLE).insert(row).execute().data[0]


def activate(version: dict, by: str) -> dict | None:
    """Makes the version the agent's active one. Returns the previous active row (None if there was none)."""
    previous = active_row(version["agent_key"])
    _db().table(ACTIVE_TABLE).upsert({"agent_key": version["agent_key"], "version_id": str(version["id"]),
                                      "activated_by": by, "activated_at": _now()},
                                     on_conflict="agent_key").execute()
    invalidate(version["agent_key"])
    return previous


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def sync_builtin() -> list[str]:
    """Adds the code's wording of each agent as a builtin version when it isn't stored yet. It becomes active
    when the agent has no active version or a builtin one is active (an admin's version stays). Returns the
    agents whose wording was added."""
    added = []
    for agent_key in AGENTS:
        prompt = builtin(agent_key)
        versions = list_versions(agent_key)
        builtins = [v for v in versions if v.get("source") == "builtin"]
        current = active_row(agent_key)
        active_version = next((v for v in versions if current and str(v["id"]) == str(current["version_id"])), None)
        if builtins and builtins[-1]["instructions"] == prompt.instructions:
            if active_version is None:
                activate(builtins[-1], "system")
            continue
        row = create_version(agent_key, prompt.instructions, {}, [], "Redacción incluida en el código.", None,
                             "system", source="builtin")
        added.append(agent_key)
        if active_version is None or active_version.get("source") == "builtin":
            activate(row, "system")
    return added
