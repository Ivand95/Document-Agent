"""Read-only guards: checked right before every call to an external server (MCP, later CLI).

The whitelist already refuses any operation not marked read_only. A guard adds per-server rules on the
arguments, for servers whose "read-only" tools can still be steered into writing (e.g. a generic
`execute_operation` tool, WP8). A capability names its guard in config ("guard"); a named guard that
isn't registered refuses every call, so a typo never means "no guard".
"""
import importlib
import logging
from collections.abc import Callable

from capabilities.gateway import CapabilityError
from capabilities.registry import Capability, Operation

log = logging.getLogger("capabilities")

# guard(capability, operation, args): raises CapabilityError("not_read_only", ...) to refuse
Guard = Callable[[Capability, Operation, dict], None]
GUARDS: dict[str, Guard] = {}
# classify(tool name) -> True if the tool only reads: discovery marks new tools read-only with it
CLASSIFIERS: dict[str, Callable[[str], bool]] = {}
# Guards shipped with the app, imported the first time they are named
BUILTIN = {"meta_ads": "integrations.meta.mcp_guard", "gohighlevel": "integrations.ghl.mcp_guard"}
# Names shown in the admin panel (a guard without one is shown by its id)
LABELS = {"meta_ads": "Meta Ads", "gohighlevel": "GoHighLevel"}


def register(name: str, guard: Guard, classify: Callable[[str], bool] | None = None) -> None:
    GUARDS[name] = guard
    if classify is not None:
        CLASSIFIERS[name] = classify


def _load(name: str) -> None:
    if name not in GUARDS and name in BUILTIN:
        try:
            importlib.import_module(BUILTIN[name])
        except Exception:
            log.exception("Could not load guard %s", name)


def list_guards() -> list[dict]:
    """Every guard a capability may name: the ones shipped with the app and any other registered. `loaded`
    is false for a shipped guard whose module failed to import (naming it would refuse every call)."""
    for name in BUILTIN:
        _load(name)
    return [{"id": name, "label": LABELS.get(name, name), "loaded": name in GUARDS,
             "classifies_tools": name in CLASSIFIERS}
            for name in sorted(set(BUILTIN) | set(GUARDS))]


def known(name: str) -> bool:
    """Whether a capability may name this guard (it is registered, loading it if it ships with the app)."""
    _load(name)
    return name in GUARDS


def classify(name: str | None, tool: str) -> bool:
    """Whether discovery may mark a new tool read-only: only with a guard that says so."""
    if name is None:
        return False
    _load(name)
    classifier = CLASSIFIERS.get(name)
    return bool(classifier and classifier(tool))


def check(capability: Capability, op: Operation, args: dict) -> None:
    if not op.read_only:  # never reached through the gateway, which refuses it first: defence in depth
        raise CapabilityError("not_read_only", f"{capability.key}.{op.operation}")
    name = (capability.config or {}).get("guard")
    if name is None:
        return
    _load(name)
    guard = GUARDS.get(name)
    if guard is None:
        raise CapabilityError("not_available", f"{capability.key}: guard {name!r} is not registered")
    guard(capability, op, args)
