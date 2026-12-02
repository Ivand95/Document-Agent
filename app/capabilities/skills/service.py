"""Skill lifecycle: upload, versions, activation, rollback, built-in skills.

- A skill is a capability of kind `skill` (registry): enabled/disabled in /admin/capabilities and granted in
  the permission matrix (resource type `capability`, action `use`), like every other capability.
- Every upload is a new version in `skill_versions`; versions never change afterwards. The first version
  becomes the active one; later ones are activated by an admin (POST /admin/skills/versions/{id}/activate),
  and rollback activates an earlier one. Skills hold no code, so there is no two-person review: activation
  checks that every required capability exists.
- The skill's data class is the most restricted class among its required capabilities (at least
  `internal`: its templates are the company's), so a skill's model (frontmatter `model`) must accept it.
- Built-in skills live in capabilities/skills/builtin/<folder>/ and are synced at start-up: new ones are
  added disabled, and a changed one becomes a new active version (keeping whether it is enabled). An upload
  can't replace a built-in skill.
"""
import functools
import logging
from pathlib import Path

from capabilities import configs
from capabilities import registry as capability_registry
from capabilities.catalog import data_class_rank
from capabilities.skills import package as skill_package
from capabilities.skills.package import Package, PackageError
from core.config import SUPABASE_SCHEMA, global_supabase_client

log = logging.getLogger("capabilities")

KIND = "skill"
TABLE = "skill_versions"
BUILTIN_DIR = Path(__file__).parent / "builtin"
LIST_FIELDS = "id,capability_id,version,frontmatter,sha256,source,report,uploaded_by_user,uploaded_by,uploaded_at"
MIN_DATA_CLASS = "internal"


class NotAllowed(Exception):
    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


def _db():
    return global_supabase_client.schema(SUPABASE_SCHEMA)


def validate_config(config: dict) -> dict:
    """A skill's config only points at its active version (set by activation, rollback or the sync)."""
    if set(config) - {"active_version", "active_version_id", "builtin"}:
        raise ValueError("config de un skill: solo active_version, active_version_id y builtin")
    return config


configs.register_validator(KIND, validate_config)


# --- Versions ------------------------------------------------------------------------------------------


def list_versions(capability_id) -> list[dict]:
    return _db().table(TABLE).select(LIST_FIELDS).eq("capability_id", str(capability_id)).order("version").execute().data


def get_version(version_id, with_files: bool = False) -> dict | None:
    if not capability_registry.valid_uuid(version_id):
        return None
    rows = _db().table(TABLE).select("*" if with_files else LIST_FIELDS).eq("id", str(version_id)).execute().data
    return rows[0] if rows else None


@functools.lru_cache(maxsize=128)
def version_content(version_id: str) -> tuple[dict, str, dict]:
    """(frontmatter, body, files) of a version: they never change, so they are cached."""
    row = get_version(version_id, with_files=True)
    if row is None:
        raise LookupError(version_id)
    return row["frontmatter"], row["body"], row["files"]


def public_version(row: dict) -> dict:
    """A version for the API: file list with sizes instead of contents."""
    out = {k: v for k, v in row.items() if k not in ("files", "body")}
    if "files" in row:
        out["files"] = [{"path": p, "binary": v.startswith("base64:") and skill_package.is_binary(p),
                         "chars": len(v)} for p, v in sorted(row["files"].items())]
    return out


# --- Checks ----------------------------------------------------------------------------------------------


def requirements(frontmatter: dict) -> tuple[list[str], list[str], str]:
    """(problems, warnings, data class) of the required capabilities: each must exist and not be a skill."""
    by_key = {c["key"]: c for c in capability_registry.list_capabilities()}
    problems, warnings, data_class = [], [], MIN_DATA_CLASS
    for key in frontmatter.get("required_capabilities") or []:
        capability = by_key.get(key)
        if capability is None:
            problems.append(f"La capacidad requerida '{key}' no existe")
        elif capability["kind"] == KIND:
            problems.append(f"'{key}' es otro skill: un skill no puede requerir skills")
        else:
            if not capability["enabled"]:
                warnings.append(f"La capacidad requerida '{key}' está deshabilitada: el skill no se mostrará "
                                "hasta que se habilite")
            if data_class_rank(capability["data_class"]) > data_class_rank(data_class):
                data_class = capability["data_class"]
    return problems, warnings, data_class


def model_warning(frontmatter: dict, data_class: str) -> str | None:
    """The frontmatter's model must be allowlisted and accept the skill's data class; otherwise the agent's
    default model is used (a warning, not an error)."""
    if not frontmatter.get("model"):
        return None
    from capabilities import prompt_tools

    try:
        prompt_tools.check_model({"model": frontmatter["model"]}, data_class)
    except ValueError as e:
        return f"model: {e}. Se usará el modelo por defecto del agente."
    return None


# --- Upload, activation, rollback -------------------------------------------------------------------------


def _find(key: str) -> dict | None:
    return next((c for c in capability_registry.list_capabilities() if c["key"] == key), None)


def _insert_version(capability: dict, pkg: Package, user_id, by: str, source: str, warnings: list) -> dict:
    versions = list_versions(capability["id"])
    row = _db().table(TABLE).insert({
        "capability_id": capability["id"], "version": max((v["version"] for v in versions), default=0) + 1,
        "frontmatter": pkg.frontmatter, "body": pkg.body, "files": pkg.files, "sha256": pkg.sha256,
        "source": source, "report": {"warnings": warnings}, "uploaded_by_user": user_id, "uploaded_by": by,
    }).execute().data[0]
    return row


def _name(frontmatter: dict) -> str:
    return frontmatter.get("title") or frontmatter["name"]


def upload(pkg: Package, user_id: str | None, by: str, source: str = "upload") -> dict:
    """Stores a new version of the skill its frontmatter names, creating the capability (disabled) the first
    time; the first version is activated. Returns {"version": ..., "capability": ..., "activated": bool}."""
    fm = pkg.frontmatter
    problems, warnings, data_class = requirements(fm)
    if problems:
        raise PackageError(problems)
    warning = model_warning(fm, data_class)
    warnings = pkg.warnings + warnings + ([warning] if warning else [])
    capability = _find(fm["key"])
    if capability is None:
        capability = capability_registry.create_capability(
            fm["key"], KIND, _name(fm), fm["description"], "read", data_class,
            {"builtin": True} if source == "builtin" else {}, by)
    elif capability["kind"] != KIND:
        raise NotAllowed(f"La clave {fm['key']} ya es de otra capacidad ({capability['kind']}).")
    elif (capability.get("config") or {}).get("builtin") and source != "builtin":
        raise NotAllowed(f"{fm['key']} es un skill incluido en la aplicación: no se reemplaza con una subida.")
    row = _insert_version(capability, pkg, user_id, by, source, warnings)
    activated = not (capability.get("config") or {}).get("active_version_id") or source == "builtin"
    if activated:
        capability = activate(row, by)
    return {"version": public_version(row), "capability": capability, "activated": activated}


def activate(version: dict, by: str) -> dict:
    """Makes a version the skill's active one: its name, description and data class become the skill's."""
    fm = version["frontmatter"]
    problems, _, data_class = requirements(fm)
    if problems:
        raise NotAllowed("; ".join(problems))
    capability = capability_registry.get_capability(version["capability_id"])
    config = {**(capability.get("config") or {}), "active_version": version["version"],
              "active_version_id": version["id"]}
    # An admin may have raised the data class by hand: activation never lowers it
    if data_class_rank(capability["data_class"]) > data_class_rank(data_class):
        data_class = capability["data_class"]
    capability_registry.update_capability(capability, {
        "name": _name(fm), "description": fm["description"], "data_class": data_class, "config": config,
    }, by, new_version=True)
    return capability_registry.get_capability(capability["id"])


def rollback(capability_id, version_number: int, by: str) -> dict:
    version = next((v for v in list_versions(capability_id) if v["version"] == version_number), None)
    if version is None:
        raise NotAllowed("Esa versión no existe.", 404)
    return activate(version, by)


# --- Built-in skills -------------------------------------------------------------------------------------


def sync_builtin(folder: Path = BUILTIN_DIR, by: str = "system") -> dict:
    """Copies the skills shipped in `folder` into the registry. A broken one is logged and skipped."""
    report = {"added": [], "updated": [], "unchanged": [], "errors": []}
    if not folder.is_dir():
        return report
    for path in sorted(p for p in folder.iterdir() if (p / "SKILL.md").is_file()):
        try:
            pkg = skill_package.read_folder(path)
            key = pkg.frontmatter["key"]
            capability = _find(key)
            if capability is not None and capability["kind"] == KIND:
                if not (capability.get("config") or {}).get("builtin"):
                    raise NotAllowed(f"ya existe un skill subido con la clave {key}")
                active = (capability.get("config") or {}).get("active_version_id")
                current = get_version(active) if active else None
                if current and current["sha256"] == pkg.sha256:
                    report["unchanged"].append(key)
                    continue
            upload(pkg, None, by, source="builtin")
            report["updated" if capability else "added"].append(key)
        except (PackageError, NotAllowed, ValueError) as e:
            log.error("Built-in skill %s not synced: %s", path.name, e)
            report["errors"].append({"folder": path.name, "error": str(e)})
    capability_registry.invalidate()
    return report
