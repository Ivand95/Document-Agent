"""Where the report generator (WP11) plugs in.

WP11 registers a renderer: renderer(access, report) -> {"file_id", "filename", "format", "url"} or None.
`report` is {"format", "title", "markdown", "figures", "sources", "result_ids", "skill"}; the renderer reads
whole tool outputs with results.get(access.user_id, result_id) and the skill's templates with
capabilities.skills.runtime.file_bytes. Until one is registered, every report is answered in the chat.
"""
import logging
from collections.abc import Awaitable, Callable

log = logging.getLogger("agent")

FILE_FORMATS = ("csv", "xlsx", "pdf", "html", "docx", "pptx")
Renderer = Callable[[object, dict], Awaitable[dict | None]]
_renderer: Renderer | None = None


def register(renderer: Renderer | None) -> None:
    global _renderer
    _renderer = renderer


def available() -> bool:
    return _renderer is not None


async def render(access, report: dict) -> dict | None:
    """The generated file, or None (no renderer, or it failed: the report stays in the chat)."""
    if _renderer is None:
        return None
    try:
        return await _renderer(access, report)
    except Exception:
        log.exception("The report renderer failed")
        return None
