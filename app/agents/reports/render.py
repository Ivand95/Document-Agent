"""Where the report generator (WP11, reports/generator.py) plugs in.

The API registers it at start-up when files can be kept (CAPABILITY_SECRET_KEY set):
renderer(access, report) -> {"file_id", "filename", "format", "extension", "size_bytes", "url", "expires_at",
"notes"} or None. `report` is {"format", "title", "markdown", "figures", "sources", "result_ids", "tables",
"charts", "skill", "skill_name", "requested_by", "period", "unverified", "data_class"}; tables and charts name
where their rows are (result_id + path), and the renderer reads whole tool outputs with
results.get(access.user_id, result_id). Without a renderer, every report is answered in the chat.
"""
import logging
from collections.abc import Awaitable, Callable

log = logging.getLogger("agent")

FILE_FORMATS = ("md", "csv", "xlsx", "pdf", "html", "pptx")
FORMAT_NAMES = {"md": "Markdown", "csv": "CSV", "xlsx": "Excel", "pdf": "PDF", "html": "página web HTML",
                "pptx": "PowerPoint"}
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
