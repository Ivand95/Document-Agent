"""What a conversation used, and whether the user still has it.

Recorded after every answer (merged across answers, keys and versions only):
  {"models": ["openrouter:vendor/model"],      models called through the model gateway (report agent)
   "data_class": "internal",                   the most restricted data class the conversation has seen
   "capabilities": {"meta_ads": 3},            capabilities used (tools, MCP, skills), with their version
   "features": ["chat_attachments"],           agent features the conversation used
   "core_model": "gpt-4o"}                     the documents and calls agents' model (not permission-based)

A reconnect is refused when the user may no longer use one of the models (for the conversation's data
class), capabilities or features, or a capability was disabled or removed. A capability at a different
version, or a changed core model, is allowed with a warning; the recorded versions then become the
current ones.
"""
from capabilities import registry
from capabilities.catalog import data_class_rank
from core.config import CHAT_MODEL
from providers import gateway as model_gateway
from rbac.model import Access

TOOL_AGENTS = ("reports",)  # agents whose model drives tool calls (and answers in JSON)


def _higher(a: str, b: str) -> str:
    return a if data_class_rank(a) >= data_class_rank(b) else b


def used(agent: str, *, model: str | None = None, data_class: str | None = None, capabilities=(),
         attachments: bool = False) -> dict:
    """What one answer used."""
    snap = registry.snapshot()
    found = {}
    for key in capabilities:
        capability = snap.get(key)
        if capability is not None:
            found[key] = capability.version
    out = {"models": [model] if model else [], "capabilities": found,
           "features": ["chat_attachments"] if attachments else []}
    if data_class:
        out["data_class"] = data_class
    if agent not in TOOL_AGENTS:
        out["core_model"] = CHAT_MODEL
    return out


def merge(old: dict, new: dict) -> dict:
    """Earlier versions are kept: a reconnect compares with what the conversation first used."""
    merged = {
        "models": sorted(set(old.get("models") or []) | set(new.get("models") or [])),
        "capabilities": {**(new.get("capabilities") or {}), **(old.get("capabilities") or {})},
        "features": sorted(set(old.get("features") or []) | set(new.get("features") or [])),
    }
    classes = [c for c in (old.get("data_class"), new.get("data_class")) if c]
    if classes:
        merged["data_class"] = classes[0] if len(classes) == 1 else _higher(*classes)
    core = old.get("core_model") or new.get("core_model")
    if core:
        merged["core_model"] = core
    return merged


def check(access: Access, agent: str, requirements: dict) -> tuple[list[str], list[str], dict]:
    """(problems, warnings, requirements updated to the current versions)."""
    problems, warnings = [], []
    snap = registry.snapshot()
    current = dict(requirements)
    versions = dict(requirements.get("capabilities") or {})
    for key, version in sorted(versions.items()):
        capability = snap.get(key)
        name = capability.name if capability else key
        if capability is None or not capability.enabled or not access.can("use", "capability", key):
            problems.append(f"Ya no tienes acceso a «{name}», que se usó en esta conversación.")
        elif capability.version != version:
            warnings.append(f"«{name}» cambió de versión (v{version} → v{capability.version}) desde que se usó en "
                            "esta conversación: las respuestas nuevas pueden diferir de las anteriores.")
            versions[key] = capability.version
    current["capabilities"] = versions
    data_class = requirements.get("data_class") or "internal"
    for ref in requirements.get("models") or []:
        try:
            model_gateway.authorize(access, ref, data_class, needs_tools=agent in TOOL_AGENTS,
                                    needs_json_schema=agent in TOOL_AGENTS)
        except model_gateway.ModelError:
            problems.append(f"Ya no tienes acceso al modelo {ref}, que se usó en esta conversación.")
    for feature in requirements.get("features") or []:
        if not access.can("use", "feature", feature):
            problems.append("Ya no tienes permiso para adjuntar archivos, y esta conversación tiene archivos adjuntos."
                            if feature == "chat_attachments" else f"Ya no tienes acceso a la función {feature}.")
    core = requirements.get("core_model")
    if core and agent not in TOOL_AGENTS and core != CHAT_MODEL:
        warnings.append(f"El modelo del asistente cambió ({core} → {CHAT_MODEL}) desde que empezaste esta "
                        "conversación.")
        current["core_model"] = CHAT_MODEL
    return problems, warnings, current
