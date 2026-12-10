"""Reasoning effort: what admins allow per model, what users pick per conversation (migration 0023).

An admin lists the levels a model accepts (`Model.efforts`, in LEVELS order) and whether users may leave it
to the provider (`Model.effort_auto`). A user's choice for a conversation is a level, AUTO, or None (no
choice). For each call on a model:
  - a model with no levels takes no effort: nothing is sent, whatever the user chose;
  - no choice: the model's lowest level (the default is the cheapest effort possible);
  - AUTO: nothing is sent (the provider decides) if the model allows auto, else the lowest level;
  - a level the model accepts: that level; one it doesn't: the nearest accepted level below it, or the
    lowest when every accepted level is above it.
The choice reaches the gateway through `effort_context`, set by the chat API around an agent run. Only the
agents' calls use it: admin-built capabilities (capability_key) keep the model's own default.
"""
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

LEVELS = ("none", "minimal", "low", "medium", "high", "xhigh")
AUTO = "auto"
CHOICES = (*LEVELS, AUTO)

_RANK = {level: i for i, level in enumerate(LEVELS)}


def validate_levels(levels) -> list[str]:
    """An admin's list of accepted levels, without repeats, in LEVELS order. Raises ValueError."""
    if not isinstance(levels, (list, tuple)):
        raise ValueError("reasoning_efforts debe ser una lista")
    unknown = sorted({str(level) for level in levels if level not in _RANK})
    if unknown:
        raise ValueError(f"Niveles de esfuerzo desconocidos: {', '.join(unknown)}")
    return sorted(set(levels), key=_RANK.__getitem__)


def validate_choice(choice) -> str | None:
    """A user's choice: a level, AUTO or None. Raises ValueError."""
    if choice is None or choice in CHOICES:
        return choice
    raise ValueError("Ese nivel de esfuerzo no existe.")


def options(efforts, auto: bool) -> list[str]:
    """What a user may pick for a model, lowest first (AUTO last)."""
    levels = validate_levels(list(efforts or ()))
    return [*levels, AUTO] if levels and auto else levels


def effective(efforts, auto: bool, choice: str | None) -> str | None:
    """The level to send for this model and choice; None: send nothing (no levels, or auto)."""
    levels = [level for level in LEVELS if level in set(efforts or ())]
    if not levels:
        return None
    if choice == AUTO:
        return None if auto else levels[0]
    if choice not in _RANK:
        return levels[0]
    below = [level for level in levels if _RANK[level] <= _RANK[choice]]
    return below[-1] if below else levels[0]


def request_kwargs(provider: str, level: str | None) -> dict:
    """The chat-completion arguments that carry the level: OpenAI's reasoning_effort, OpenRouter's
    reasoning object (merged into extra_body by the gateway)."""
    if level is None:
        return {}
    if provider == "openrouter":
        return {"extra_body": {"reasoning": {"effort": level}}}
    return {"reasoning_effort": level}


_choice: ContextVar[str | None] = ContextVar("reasoning_effort_choice", default=None)


@contextmanager
def effort_context(choice: str | None) -> Iterator[None]:
    """Agent calls made inside (LangGraph nodes, threads from asyncio.to_thread) use this choice."""
    token = _choice.set(choice)
    try:
        yield
    finally:
        _choice.reset(token)


def current() -> str | None:
    return _choice.get()
