"""Admin API for skills (WP13): upload, versions, activate, roll back.

Everything needs `admin` on the `skills` admin area (the tool_admin role). The first upload of a skill
creates it (disabled) with that version active; a later upload is a new version that becomes active only
when an admin activates it. Enabling the skill and granting it (resource type `capability`, action `use`)
are in /admin/capabilities and the permission matrix, like every other capability.
"""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from postgrest.exceptions import APIError

from api.deps import require
from capabilities import registry
from capabilities.skills import package, service
from models.code_tools import Rollback
from rbac import audit

router = APIRouter(prefix="/admin/skills")

require_skills_admin = require("admin", "admin_area", "skills")


def by(claims: dict) -> str:
    return claims.get("sub") or claims.get("user_id") or "?"


def not_allowed(error: service.NotAllowed):
    raise HTTPException(status_code=error.status, detail=str(error))


async def read_body(request: Request) -> bytes:
    data = b""
    async for chunk in request.stream():
        data += chunk
        if len(data) > package.MAX_ZIP_BYTES:
            raise HTTPException(status_code=413,
                                detail=f"El zip supera {package.MAX_ZIP_BYTES // (1024 * 1024)} MB.")
    return data


def skill_or_404(capability_id) -> dict:
    capability = registry.get_capability(capability_id)
    if capability is None or capability["kind"] != service.KIND:
        raise HTTPException(status_code=404, detail="Skill no encontrado.")
    return capability


@router.get("")
def list_endpoint(_claims: dict = Depends(require_skills_admin)):
    skills = []
    for capability in registry.list_capabilities(service.KIND):
        versions = service.list_versions(capability["id"])
        active = (capability.get("config") or {}).get("active_version")
        skills.append({**capability, "versions": len(versions),
                       "newer_versions": [v["version"] for v in versions if active and v["version"] > active]})
    return {"skills": skills}


@router.post("/upload", status_code=201)
async def upload_endpoint(request: Request, claims: dict = Depends(require_skills_admin)):
    """Body: the zip itself (Content-Type: application/zip). 422 lists every problem of a package that can't
    be stored; the response's version.report.warnings lists what is worth a look."""
    try:
        pkg = package.read_zip(await read_body(request))
        result = service.upload(pkg, claims.get("user_id"), by(claims))
    except package.PackageError as e:
        raise HTTPException(status_code=422, detail={"problems": e.problems}) from None
    except service.NotAllowed as e:
        not_allowed(e)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
    audit.record(claims, "skill.upload", "capability", pkg.frontmatter["key"],
                 details={"version": result["version"]["version"], "sha256": pkg.sha256,
                          "activated": result["activated"]})
    return result


@router.get("/{capability_id}")
def skill_endpoint(capability_id: uuid.UUID, _claims: dict = Depends(require_skills_admin)):
    skill = skill_or_404(capability_id)
    return {"skill": skill, "versions": service.list_versions(capability_id)}


@router.get("/versions/{version_id}")
def version_endpoint(version_id: uuid.UUID, _claims: dict = Depends(require_skills_admin)):
    """SKILL.md's instructions and the text files, for the admin to read (binary files: path and size)."""
    version = service.get_version(version_id, with_files=True)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada.")
    texts = {p: v for p, v in version["files"].items() if not package.is_binary(p)}
    return {**service.public_version(version), "body": version["body"], "texts": texts}


@router.post("/versions/{version_id}/activate")
def activate_endpoint(version_id: uuid.UUID, claims: dict = Depends(require_skills_admin)):
    """Makes this version the active one (also how an earlier version is restored)."""
    version = service.get_version(version_id)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada.")
    before = skill_or_404(version["capability_id"])
    try:
        capability = service.activate(version, by(claims))
    except service.NotAllowed as e:
        not_allowed(e)
    except APIError as e:
        raise HTTPException(status_code=409, detail="No se pudo activar la versión.") from e
    audit.record(claims, "skill.activate", "capability", capability["key"],
                 details={"from": (before.get("config") or {}).get("active_version"), "to": version["version"]})
    return capability


@router.post("/{capability_id}/rollback")
def rollback_endpoint(capability_id: uuid.UUID, request: Rollback, claims: dict = Depends(require_skills_admin)):
    skill = skill_or_404(capability_id)
    try:
        capability = service.rollback(capability_id, request.version, by(claims))
    except service.NotAllowed as e:
        not_allowed(e)
    audit.record(claims, "skill.rollback", "capability", skill["key"],
                 details={"from": (skill.get("config") or {}).get("active_version"), "to": request.version})
    return capability
