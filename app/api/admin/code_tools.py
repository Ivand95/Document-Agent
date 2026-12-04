"""Admin API for code tools (WP4b): upload, review, approve, roll back.

Everything needs `admin` on the `code_tools` admin area (the tool_admin role). Any tool admin uploads;
a version becomes active only when a tool admin other than its uploader approves it (also enforced by the
database). For testing, ALLOW_SUPER_ADMIN_SELF_APPROVAL=true lets a super_admin review their own upload
(recorded as self_approved on the version and in the audit log; refused in production). Reviewers read the files and the validation report (warnings, test results) here. Enabling the
tool and granting it are in /admin/capabilities and the permission matrix.
"""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from postgrest.exceptions import APIError

from api.deps import get_access, require
from capabilities import registry
from capabilities.code_tools import package, service
from models.code_tools import Review, Rollback
from rbac import audit
from rbac.model import Access

router = APIRouter(prefix="/admin/code-tools")

require_code_tools_admin = require("admin", "admin_area", "code_tools")


def by(claims: dict) -> str:
    return claims.get("sub") or claims.get("user_id") or "?"


def not_allowed(error: service.NotAllowed):
    raise HTTPException(status_code=error.status, detail=str(error))


async def read_body(request: Request) -> bytes:
    data = b""
    async for chunk in request.stream():
        data += chunk
        if len(data) > package.MAX_ZIP_BYTES:
            raise HTTPException(status_code=413, detail=f"El zip supera {package.MAX_ZIP_BYTES // 1024} KB.")
    return data


def tool_key(capability_id) -> str:
    """What the audit log records for every code tool action: the tool's key (as upload and approve do), so
    its activity is found by one id."""
    capability = registry.get_capability(capability_id)
    return capability["key"] if capability else str(capability_id)


def tool_or_404(capability_id) -> dict:
    capability = registry.get_capability(capability_id)
    if capability is None or capability["kind"] != service.KIND:
        raise HTTPException(status_code=404, detail="Herramienta no encontrada.")
    return capability


@router.get("")
def list_endpoint(_claims: dict = Depends(require_code_tools_admin)):
    tools = []
    for capability in registry.list_capabilities(service.KIND):
        versions = service.list_versions(capability["id"])
        tools.append({**capability, "versions": len(versions),
                      "awaiting_review": [v["version"] for v in versions if v["status"] == "validated"]})
    return {"tools": tools}


@router.post("/upload", status_code=201)
async def upload_endpoint(request: Request, claims: dict = Depends(require_code_tools_admin)):
    """Body: the zip itself (Content-Type: application/zip). Creates a new version and runs its tests.
    422 lists every problem of a package that can't be stored."""
    try:
        pkg = package.read_package(await read_body(request))
    except package.PackageError as e:
        raise HTTPException(status_code=422, detail={"problems": e.problems}) from None
    try:
        version = service.upload(pkg, claims.get("user_id"), by(claims))
    except service.NotAllowed as e:
        not_allowed(e)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
    audit.record(claims, "code_tool.upload", "capability", pkg.manifest["key"],
                 details={"version": version["version"], "sha256": pkg.sha256})
    tested = await service.run_tests(version["id"])
    audit.record(claims, "code_tool.test", "capability", pkg.manifest["key"],
                 outcome="ok" if tested["status"] == "validated" else "error",
                 details={"version": version["version"], "status": tested["status"]})
    return tested


@router.get("/{capability_id}/versions")
def versions_endpoint(capability_id: uuid.UUID, _claims: dict = Depends(require_code_tools_admin)):
    tool = tool_or_404(capability_id)
    return {"tool": tool, "versions": service.list_versions(capability_id)}


@router.get("/versions/{version_id}")
def version_endpoint(version_id: uuid.UUID, _claims: dict = Depends(require_code_tools_admin)):
    """With the files, for the review."""
    version = service.get_version(version_id, with_files=True)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada.")
    return version


@router.post("/versions/{version_id}/test")
async def retest_endpoint(version_id: uuid.UUID, claims: dict = Depends(require_code_tools_admin)):
    """Runs the tests again: for a version left pending because the runner was down."""
    version = service.get_version(version_id)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada.")
    if version["status"] != "pending":
        raise HTTPException(status_code=409, detail="Solo se prueban de nuevo las versiones pendientes.")
    tested = await service.run_tests(version_id)
    audit.record(claims, "code_tool.test", "capability", tool_key(version["capability_id"]),
                 details={"version": version["version"], "status": tested["status"]})
    return tested


@router.post("/versions/{version_id}/approve")
def approve_endpoint(version_id: uuid.UUID, request: Review, claims: dict = Depends(require_code_tools_admin),
                     actor: Access = Depends(get_access)):
    """By a tool admin other than the uploader; the version becomes the active one. With
    ALLOW_SUPER_ADMIN_SELF_APPROVAL=true (testing only), a super_admin may approve their own upload."""
    try:
        capability = service.approve(version_id, claims.get("user_id"), by(claims), request.note,
                                     super_admin=actor.is_super_admin)
    except service.NotAllowed as e:
        not_allowed(e)
    except APIError as e:  # the database's own two-person check
        if getattr(e, "code", None) == "23514":
            raise HTTPException(status_code=403, detail="Otro administrador de herramientas debe revisar esta versión.")
        raise
    approved = service.get_version(version_id) or {}
    audit.record(claims, "code_tool.approve", "capability", capability["key"],
                 details={"version": capability["config"]["active_version"],
                          **({"self_approved": True} if approved.get("self_approved") else {})})
    return capability


@router.post("/versions/{version_id}/reject")
def reject_endpoint(version_id: uuid.UUID, request: Review, claims: dict = Depends(require_code_tools_admin),
                    actor: Access = Depends(get_access)):
    try:
        version = service.reject(version_id, claims.get("user_id"), by(claims), request.note,
                                 super_admin=actor.is_super_admin)
    except service.NotAllowed as e:
        not_allowed(e)
    audit.record(claims, "code_tool.reject", "capability", tool_key(version["capability_id"]),
                 details={"version": version["version"], **({"self_approved": True} if version.get("self_approved") else {})})
    return {k: v for k, v in version.items() if k != "files"}


@router.post("/{capability_id}/rollback")
def rollback_endpoint(capability_id: uuid.UUID, request: Rollback, claims: dict = Depends(require_code_tools_admin)):
    """Makes an earlier approved version the active one (it was already reviewed by two people)."""
    tool = tool_or_404(capability_id)
    try:
        capability = service.rollback(capability_id, request.version, by(claims))
    except service.NotAllowed as e:
        not_allowed(e)
    audit.record(claims, "code_tool.rollback", "capability", tool["key"],
                 details={"from": (tool.get("config") or {}).get("active_version"), "to": request.version})
    return capability
