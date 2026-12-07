"""Code tool lifecycle and execution.

Upload (any tool admin) -> validation (package.py) -> the manifest's tests run in the tool-runner, with
ctx.llm answered from each test's `llm_responses` (no model is called) -> status `validated` or `failed`
-> approval by a tool admin other than the uploader (also enforced by the database; a version with risky
imports or calls, package.risky_notes, needs a super_admin) -> the version
becomes the capability's active version: its manifest sets the name, description, data class and the
`run` operation's schema. Any new upload is a new version that needs approval again; rollback makes an
earlier approved version active. Enabling the capability and granting it stay in /admin/capabilities
and the permission matrix.

A call (after the gateway's RBAC, whitelist and schema checks): the arguments may not carry data more
restricted than the tool's data class; the active version runs in the tool-runner with its limits; with
`llm` in the manifest, the run gets a short-lived token so ctx.llm comes back through the app's model
gateway (RBAC on the model for the calling user, data class, budget, usage), and the code never sees a
provider key; the output must match output_schema.
"""
import asyncio
import functools
import hashlib
import json
import logging
import os
from datetime import datetime, timedelta

import jsonschema

from capabilities import configs, gateway
from capabilities import registry as capability_registry
from capabilities.catalog import data_class_rank
from capabilities.code_tools import run_tokens, runner_client
from capabilities.code_tools import package as package_checks
from capabilities.code_tools.package import Package
from capabilities.gateway import CapabilityError
from capabilities.registry import Capability, Operation
from core.config import SUPABASE_SCHEMA, global_supabase_client
from providers import gateway as model_gateway
from providers.gateway import ModelError
from rbac.model import Access

log = logging.getLogger("capabilities")

KIND = "code_tool"
OPERATION = "run"
TABLE = "code_tool_versions"
LIST_FIELDS = ("id,capability_id,version,manifest,sha256,status,report,uploaded_by_user,uploaded_by,uploaded_at,"
               "reviewed_by_user,reviewed_by,reviewed_at,review_note,self_approved")
CALLBACK_ENV = "CODE_TOOLS_CALLBACK_URL"
TOOL_ERROR = "La herramienta de código falló."
RISKY_NEEDS_SUPER_ADMIN = ("Esta versión usa importaciones o llamadas de riesgo (os, subprocess, eval...): solo un "
                           "super administrador puede aprobarla.")


class NotAllowed(Exception):
    """A lifecycle step that this admin, or this version's state, doesn't allow (the API answers 403/409)."""

    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


def _db():
    return global_supabase_client.schema(SUPABASE_SCHEMA)


def _now() -> str:
    return datetime.now().astimezone().isoformat()


def callback_url() -> str:
    return os.getenv(CALLBACK_ENV, "http://localhost:8000/internal/code-tools/llm")


def validate_config(config: dict) -> dict:
    """A code tool's config only points at its active version (set by approval or rollback)."""
    if set(config) - {"active_version", "active_version_id"}:
        raise ValueError("config de una herramienta de código: solo active_version y active_version_id")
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


@functools.lru_cache(maxsize=64)
def _files(version_id: str) -> tuple:
    """(capability_id, status, sha256 ok, manifest, files) of a version: they never change once approved, so
    they are cached (only approved versions are, see _active)."""
    row = get_version(version_id, with_files=True)
    if row is None:
        raise CapabilityError("not_available", f"code tool version {version_id} not found")
    digest = hashlib.sha256(json.dumps(row["files"], sort_keys=True).encode()).hexdigest()
    return str(row["capability_id"]), row["status"], digest == row["sha256"], row["manifest"], row["files"]


def _update_version(version_id, changes: dict) -> dict:
    rows = _db().table(TABLE).update(changes).eq("id", str(version_id)).execute().data
    return rows[0] if rows else None


def check_model(manifest: dict) -> None:
    """With ctx.llm, the model must be allowlisted and accept the tool's data class (raises ValueError)."""
    if manifest.get("llm"):
        from capabilities import prompt_tools

        prompt_tools.check_model({"model": manifest["llm"]["model"]}, manifest["data_class"])


def upload(package: Package, user_id: str | None, by: str) -> dict:
    """Stores a new version (pending) of the tool its manifest names, creating the capability (disabled)
    the first time. Raises NotAllowed if the key belongs to another kind of capability."""
    manifest = package.manifest
    capability = next((c for c in capability_registry.list_capabilities() if c["key"] == manifest["key"]), None)
    if capability is None:
        capability = capability_registry.create_capability(
            manifest["key"], KIND, manifest["name"], manifest["description"], "read", manifest["data_class"], {}, by)
    elif capability["kind"] != KIND:
        raise NotAllowed(f"La clave {manifest['key']} ya es de otra capacidad ({capability['kind']}).")
    versions = list_versions(capability["id"])
    row = _db().table(TABLE).insert({
        "capability_id": capability["id"], "version": max((v["version"] for v in versions), default=0) + 1,
        "manifest": manifest, "files": package.files, "sha256": package.sha256, "status": "pending",
        "report": {"warnings": package.warnings,
                   "super_admin_required": bool(package_checks.risky_notes(package.files))},
        "uploaded_by_user": user_id, "uploaded_by": by,
    }).execute().data[0]
    return {k: v for k, v in row.items() if k != "files"}


async def run_tests(version_id) -> dict:
    """Runs the manifest's tests in the tool-runner and records the results: `validated` if all pass.
    A test result keeps its name, pass/fail and the error type and line, never inputs or outputs."""
    version = get_version(version_id, with_files=True)
    manifest, results = version["manifest"], []
    for test in manifest["tests"]:
        llm = {"stub": test.get("llm_responses") or []}
        try:
            result = await runner_client.run(version["files"], test.get("args") or {},
                                             timeout_seconds=manifest["timeout_seconds"],
                                             memory_mb=manifest["memory_mb"], llm=llm)
        except CapabilityError as e:  # the runner is down: the version stays pending, to be tested again
            return {**{k: v for k, v in version.items() if k != "files"}, "runner_error": e.message}
        problem = None
        if test.get("expect_error"):
            if result.ok:
                problem = "se esperaba un error"
        elif not result.ok:
            problem = f"{(result.error or {}).get('type')} en {(result.error or {}).get('where') or '?'}: " \
                      f"{(result.error or {}).get('message') or ''}"[:300]
        else:
            problem = _output_problem(manifest, result.output)
            if problem is None and "expect" in test and test["expect"] is not None and result.output != test["expect"]:
                problem = "la salida no coincide con expect"
        results.append({"name": test["name"], "ok": problem is None, "problem": problem,
                        "duration_ms": result.duration_ms})
    status = "validated" if all(r["ok"] for r in results) else "failed"
    updated = _update_version(version_id, {"status": status, "report": {**version["report"], "tests": results}})
    return {k: v for k, v in updated.items() if k != "files"}


# --- Automatic retests -----------------------------------------------------------------------------------
# A version left pending because the runner was down is tested again by the API itself: RETRY_AFTER seconds
# after its upload (or its last attempt), up to MAX_RETRIES times. After that, only by hand
# (POST /admin/code-tools/versions/{id}/test). Attempts are kept in report.retry.
RETRY_AFTER_ENV, MAX_RETRIES_ENV = "CODE_TOOLS_RETRY_AFTER_SECONDS", "CODE_TOOLS_MAX_RETRIES"
RETRY_SWEEP_SECONDS = 60
SYSTEM = {"sub": "system"}  # the audit log's actor for automatic retests


def _env_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.getenv(name, str(default))))
    except ValueError:
        return default


def _when(value) -> datetime | None:
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return when if when.tzinfo else when.astimezone()


def due_for_retry(now: datetime | None = None) -> list[dict]:
    """Pending versions whose next automatic retest is due."""
    now = now or datetime.now().astimezone()
    after, limit = timedelta(seconds=_env_int(RETRY_AFTER_ENV, 300)), _env_int(MAX_RETRIES_ENV, 3)
    due = []
    for version in _db().table(TABLE).select(LIST_FIELDS).eq("status", "pending").execute().data:
        retry = (version.get("report") or {}).get("retry") or {}
        last = _when(retry.get("last_at") or version.get("uploaded_at"))
        if (retry.get("attempts") or 0) < limit and last is not None and now - last >= after:
            due.append(version)
    return due


async def retry_pending(now: datetime | None = None) -> list[dict]:
    """Tests the due pending versions again; the attempt is recorded before the run, so a crash counts."""
    from rbac import audit

    now = now or datetime.now().astimezone()
    results = []
    for version in await asyncio.to_thread(due_for_retry, now):
        report = version.get("report") or {}
        attempts = ((report.get("retry") or {}).get("attempts") or 0) + 1
        await asyncio.to_thread(_update_version, version["id"],
                                {"report": {**report, "retry": {"attempts": attempts, "last_at": now.isoformat()}}})
        tested = await run_tests(version["id"])
        capability = await asyncio.to_thread(capability_registry.get_capability, version["capability_id"])
        await asyncio.to_thread(
            audit.record, SYSTEM, "code_tool.test", "capability",
            capability["key"] if capability else str(version["capability_id"]),
            outcome="ok" if tested["status"] == "validated" else "error",
            details={"version": version["version"], "status": tested["status"], "automatic": True,
                     "attempt": attempts})
        results.append(tested)
    return results


async def run_retry_loop() -> None:
    """Started with the API: retests pending versions every RETRY_SWEEP_SECONDS."""
    while True:
        await asyncio.sleep(RETRY_SWEEP_SECONDS)
        try:
            await retry_pending()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Automatic retest of pending code tool versions failed")


def _output_problem(manifest: dict, output) -> str | None:
    if manifest.get("output_schema") is None:
        return None
    try:
        jsonschema.validate(output, manifest["output_schema"])
    except jsonschema.ValidationError as e:
        return f"la salida no cumple output_schema ({e.validator} en {e.json_path})"
    return None


SELF_APPROVAL_ENV = "ALLOW_SUPER_ADMIN_SELF_APPROVAL"


def self_approval_enabled() -> bool:
    """For testing: lets a super_admin review their own uploads (refused in production by validate_settings)."""
    return os.getenv(SELF_APPROVAL_ENV, "false").strip().lower() == "true"


def _review(version: dict, reviewer_id: str | None, super_admin: bool = False) -> bool:
    """Whether this is a self-review (allowed only to a super_admin with ALLOW_SUPER_ADMIN_SELF_APPROVAL=true).
    Raises NotAllowed when the reviewer may not review this version."""
    if reviewer_id is None or version.get("uploaded_by_user") is None:
        raise NotAllowed("Otro administrador de herramientas debe revisar esta versión.", status=403)
    if str(reviewer_id) != str(version["uploaded_by_user"]):
        return False
    if super_admin and self_approval_enabled():
        return True
    raise NotAllowed("Otro administrador de herramientas debe revisar esta versión.", status=403)


def approve(version_id, reviewer_id: str | None, by: str, note: str | None = None,
            super_admin: bool = False) -> dict:
    """Approves a validated version and makes it the active one. super_admin: the reviewer holds the
    super_admin role (they may approve their own upload when self-approval is enabled)."""
    version = get_version(version_id, with_files=True)
    if version is None:
        raise NotAllowed("Versión no encontrada.", status=404)
    self_review = _review(version, reviewer_id, super_admin)
    if version["status"] != "validated":
        raise NotAllowed("Solo se aprueba una versión validada (pruebas superadas).")
    if not super_admin and package_checks.risky_notes(version["files"]):
        raise NotAllowed(RISKY_NEEDS_SUPER_ADMIN, status=403)
    version = {k: v for k, v in version.items() if k != "files"}
    try:
        check_model(version["manifest"])
    except ValueError as e:
        raise NotAllowed(str(e)) from None
    _update_version(version_id, {"status": "approved", "reviewed_by_user": reviewer_id, "reviewed_by": by,
                                 "reviewed_at": _now(), "review_note": note, "self_approved": self_review})
    if self_review:
        log.warning("Code tool version %s approved by its own uploader (self-approval enabled)", version_id)
    return activate(version, by)


def reject(version_id, reviewer_id: str | None, by: str, note: str | None = None,
           super_admin: bool = False) -> dict:
    version = get_version(version_id)
    if version is None:
        raise NotAllowed("Versión no encontrada.", status=404)
    self_review = _review(version, reviewer_id, super_admin)
    if version["status"] in ("approved", "rejected"):
        raise NotAllowed("Esta versión ya fue revisada.")
    return _update_version(version_id, {"status": "rejected", "reviewed_by_user": reviewer_id, "reviewed_by": by,
                                        "reviewed_at": _now(), "review_note": note, "self_approved": self_review})


def activate(version: dict, by: str) -> dict:
    """Makes an approved version the capability's active one (approval and rollback)."""
    manifest = version["manifest"]
    capability = capability_registry.get_capability(version["capability_id"])
    capability_registry.update_capability(capability, {
        "name": manifest["name"], "description": manifest["description"], "data_class": manifest["data_class"],
        "config": {"active_version": version["version"], "active_version_id": version["id"]},
    }, by, new_version=True)
    # The gateway's own timeout must leave room for the runner's
    values = {"description": manifest["description"], "arg_schema": manifest["input_schema"],
              "limits": {"timeout_seconds": manifest["timeout_seconds"] + 15}}
    if capability_registry.get_operation(capability["id"], OPERATION) is None:
        capability_registry.add_operation(capability["id"], OPERATION, manifest["description"],
                                          manifest["input_schema"], {}, True, by)
    # Read-only: the runner has no route to the app's data or the company databases
    capability_registry.update_operation(capability["id"], OPERATION, {**values, "read_only": True, "enabled": True}, by)
    return capability_registry.get_capability(capability["id"])


def rollback(capability_id, version_number: int, by: str) -> dict:
    version = next((v for v in list_versions(capability_id) if v["version"] == version_number), None)
    if version is None or version["status"] != "approved":
        raise NotAllowed("Solo se vuelve a una versión aprobada.")
    try:
        check_model(version["manifest"])
    except ValueError as e:
        raise NotAllowed(str(e)) from None
    return activate(version, by)


# --- Running -------------------------------------------------------------------------------------------


def _active(capability: Capability) -> tuple[str, dict, dict]:
    version_id = (capability.config or {}).get("active_version_id")
    if not version_id:
        raise CapabilityError("not_available", f"{capability.key} has no approved version")
    capability_id, status, intact, manifest, files = _files(str(version_id))
    # The config only ever points at an approved version of this tool (approve, rollback); checked again here
    # so that nothing else (a database edit) can run unapproved or changed code (WP16)
    if status != "approved" or capability_id != str(capability.id) or not intact:
        _files.cache_clear()
        log.error("Code tool %s: active version %s is not an approved, unchanged version of this tool",
                  capability.key, version_id)
        raise CapabilityError("not_available", f"{capability.key}: active version not approved or changed")
    return str(version_id), manifest, files


def check(access: Access, capability: Capability) -> None:
    """Kind check: an approved version exists and, with ctx.llm, its model is usable by this user."""
    _, manifest, _ = _active(capability)
    if manifest.get("llm"):
        try:
            model_gateway.authorize(access, manifest["llm"]["model"], capability.data_class)
        except ModelError as e:
            raise CapabilityError("model", f"{manifest['llm']['model']}: {e.code}", message=e.message) from None


async def run(capability: Capability, op: Operation, args: dict, ctx) -> object:
    version_id, manifest, files = await asyncio.to_thread(_active, capability)
    if data_class_rank(ctx.input_data_class) > data_class_rank(capability.data_class):
        raise CapabilityError("data_class", f"{ctx.input_data_class} > {capability.data_class}")
    llm = None
    if manifest.get("llm") and ctx.access is not None:
        token = run_tokens.issue(ctx.user_id, capability.key, version_id, manifest["llm"]["model"],
                                 capability.data_class, manifest["llm"]["max_calls"], manifest["llm"]["max_tokens"],
                                 manifest["timeout_seconds"] + 60)
        llm = {"callback_url": callback_url(), "token": token, "max_calls": manifest["llm"]["max_calls"]}
    result = await runner_client.run(files, args, timeout_seconds=manifest["timeout_seconds"],
                                     memory_mb=manifest["memory_mb"], llm=llm)
    if not result.ok:
        error = result.error or {}
        log.warning("Code tool %s failed: %s at %s", capability.key, error.get("type"), error.get("where"))
        code = "timeout" if error.get("type") == "Timeout" else "tool_error"
        raise CapabilityError(code, f"{error.get('type')} at {error.get('where')}", message=TOOL_ERROR)
    problem = _output_problem(manifest, result.output)
    if problem:
        raise CapabilityError("bad_output", problem)
    return result.output


gateway.register_executor(KIND, run)
gateway.register_check(KIND, check)
gateway.MESSAGES.setdefault("tool_error", TOOL_ERROR)
