"""The report agent's renderer (registered in agents/reports/render.py when files can be kept, see
service.enabled): builds the document, renders it off the event loop and stores the file."""
import asyncio
import logging

from reports import document, formats, service

log = logging.getLogger("agent")


async def generate(access, report: dict) -> dict | None:
    """The file frame's content: {"file_id", "filename", "format", "extension", "size_bytes", "url",
    "expires_at", "notes"} (notes: tables or charts that could not be built), or None."""
    doc = document.build(access.user_id, report)
    try:
        rendered = await asyncio.to_thread(formats.render, doc, report["format"])
    except Exception:
        log.exception("Rendering a %s report failed", report.get("format"))
        return None
    sources = [{"capability_key": s.get("capability_key"), "operation": s.get("operation"), "period": s.get("period")}
               for s in report.get("sources") or []]
    try:
        row = await asyncio.to_thread(service.store, access.user_id, doc.title, report["format"], rendered.extension,
                                      rendered.media_type, rendered.data, sources,
                                      report.get("data_class") or "internal", report.get("conversation_id"))
    except service.ReportFileError:
        log.warning("A %s report was too big to keep (%d bytes)", report["format"], len(rendered.data))
        return None
    except Exception as e:
        log.warning("A %s report could not be stored (%s)", report["format"], type(e).__name__)
        return None
    return {"file_id": row["id"], "filename": service.filename(doc.title, rendered.extension, row["created_at"]),
            "format": report["format"], "extension": rendered.extension, "size_bytes": row["size_bytes"],
            "url": f"/reports/{row['id']}/download", "expires_at": row["expires_at"], "notes": doc.notes}
