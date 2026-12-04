"""Report files (WP11): the signed-in user's reports, and their download.

A user with `use` on the reports agent sees, downloads and deletes their own reports; an admin of the
`reports` area may list a user's reports and download any of them (written to the audit log). Files are served as
attachments with nosniff and a sandbox CSP, so an html report is never run on the API's origin.
"""
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from api.deps import get_access, get_current_user_claims, require
from rbac import audit
from rbac.model import Access
from reports import service

router = APIRouter()

NOT_FOUND = "Informe no encontrado."
NOT_ALLOWED = "No tienes acceso al asistente de informes."
UNAVAILABLE = "Los archivos de informes no están disponibles."


def _reports_user(access: Access = Depends(get_access)) -> Access:
    if not access.can("use", "agent", "reports"):
        raise HTTPException(status_code=403, detail=NOT_ALLOWED)
    return access


def _enabled():
    if not service.enabled():
        raise HTTPException(status_code=503, detail=UNAVAILABLE)


@router.get("/reports")
def my_reports(conversation_id: str | None = Query(None, max_length=64), access: Access = Depends(_reports_user)):
    """The user's reports that have not expired, newest first (title, format, size, sources, dates, the
    conversation it was generated in). With conversation_id, only that conversation's."""
    wanted = None
    if conversation_id is not None:
        wanted = service.valid_id(conversation_id)
        if wanted is None:
            raise HTTPException(status_code=422, detail="conversation_id no válido.")
    rows = service.list_for(access.user_id, wanted) if service.enabled() else []
    return {"reports": [service.public(r) for r in rows], "retention_days": service.retention_days()}


@router.get("/reports/{report_id}/download")
def download(report_id: str, access: Access = Depends(get_access), claims: dict = Depends(get_current_user_claims)):
    _enabled()
    row = service.get(report_id)
    own = row is not None and row["user_id"] == access.user_id and access.can("use", "agent", "reports")
    if row is None or not (own or access.can("admin", "admin_area", "reports")):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    try:
        data = service.download(row)
    except Exception:
        raise HTTPException(status_code=404, detail=NOT_FOUND) from None
    if not own:
        audit.record(claims, "report.download", "report", row["id"], details={"owner": row["user_id"]})
    name = service.filename(service.title(row), row["extension"], row["created_at"])
    return Response(content=data, media_type=row["media_type"], headers={
        "Content-Disposition": f"attachment; filename=\"{name}\"; filename*=UTF-8''{quote(name)}",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, no-store",
    })


@router.delete("/reports/{report_id}", status_code=204)
def delete(report_id: str, access: Access = Depends(_reports_user)):
    _enabled()
    row = service.get(report_id)
    if row is None or row["user_id"] != access.user_id:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    service.delete(row)
    return Response(status_code=204)


@router.get("/admin/reports")
def user_reports(user_id: str = Query(..., min_length=1), _claims: dict = Depends(require("admin", "admin_area",
                                                                                          "reports"))):
    """A user's reports, for an admin of the `reports` area (to download one: /reports/{id}/download)."""
    if service.valid_id(user_id) is None:
        raise HTTPException(status_code=422, detail="user_id no válido.")
    rows = service.list_for(user_id) if service.enabled() else []
    return {"reports": [{**service.public(r), "user_id": r["user_id"]} for r in rows]}
