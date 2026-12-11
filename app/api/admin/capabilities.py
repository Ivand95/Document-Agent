"""Admin API for the capability registry: capabilities, their operation whitelist and their connections.

Everything needs `admin` on the `capabilities` admin area. On top of that:
- only a super_admin sets a data class below `sensitive`, or lowers a capability's data class (it decides
  which LLM models may read the output, WP4b);
- only a super_admin marks an operation read-only on a capability whose risk is `write` or `financial`;
- only a super_admin changes or removes an MCP's read-only guard (config.guard); adding one where there
  was none only tightens and is open to any capabilities admin. A guard must be registered (GET /guards).
  When the guard changes, the tools already discovered are reclassified with it (the PATCH answer's
  `reclassified`: marked, unmarked, needs_review; see mcp_runtime.reclassify);
- native tools come from code: they can't be created or deleted here, and their operations' schema,
  description and read-only flag can't be edited (only enabled and limits);
- MCP and CLI capabilities are created here; skills, prompt tools and code tools have their own flows
  (WP13, WP4b) and can only be enabled/disabled here (a prompt tool only after a successful test run of
  its current version, see /admin/prompt-tools);
- secrets are write-only: stored encrypted, never returned, never written to the audit log;
- MCP servers: POST /{id}/discover copies the server's tools into the whitelist (new ones disabled);
  an OAuth connection is authorized with POST /connections/{id}/oauth/start (WP5).
- SQL databases (WP9, capabilities/sql/service.py): created with their built-in operations (disabled);
  POST /{id}/discover imports the allowed schemas' stored procedures (disabled, not read-only) and only a
  super_admin marks a procedure read-only; saved queries (`query.<name>`) are added by hand with their
  SELECT, checked by the SQL guard, and are read-only by construction. POST .../operations/{op}/test runs a
  saved query or routine with sample arguments before enabling it.
Who may *use* a capability is set in the permission matrix (/admin/rbac, resource_type "capability").
"""
import asyncio
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from postgrest.exceptions import APIError

from api.deps import get_access, require
from capabilities import cli_runner  # noqa: F401  (registers the CLI executor and health check)
from capabilities.code_tools import service as _code_tools  # noqa: F401  (registers the code tool executor)
from capabilities.skills import service as _skills  # noqa: F401  (registers the skill config validator)
from capabilities.sql import service as sql_service
from capabilities import guards, health, native, prompt_tools, registry, secrets
from capabilities.gateway import CapabilityError
from capabilities.mcp import oauth
from capabilities.mcp import runtime as mcp_runtime
from capabilities.mcp.transport import Target
from core.security import normalize_origin, origin_allowed
from capabilities.catalog import AUTH_TYPES, CREATABLE_KINDS, DATA_CLASSES, KINDS, RISKS, data_class_rank
from models.capabilities import (
    CapabilityCreate, CapabilityUpdate, ConnectionCreate, ConnectionUpdate, OAuthStart, OperationCreate,
    OperationUpdate, SecretSet,
)
from rbac import audit
from rbac.model import Access

log = logging.getLogger("capabilities")

router = APIRouter(prefix="/admin/capabilities")

require_capabilities_admin = require("admin", "admin_area", "capabilities")

ONLY_SUPER_ADMIN = "Solo un super administrador puede hacer este cambio."
FROM_CODE = "Las herramientas nativas vienen del código: esto no se puede cambiar aquí."
OWN_EDITOR = "Este tipo de capacidad se configura en su propio editor."


def by(claims: dict) -> str:
    return claims.get("sub") or claims.get("user_id") or "?"


def db_errors(error: APIError):
    code = getattr(error, "code", None)
    if code == "23505":
        raise HTTPException(status_code=409, detail="Ya existe.")
    if code == "23503":
        raise HTTPException(status_code=404, detail="No existe.")
    if code in ("23514", "22P02"):
        raise HTTPException(status_code=422, detail="Valor no válido.")
    raise error


def invalid(error: ValueError):
    raise HTTPException(status_code=422, detail=str(error))


def capability_or_404(capability_id) -> dict:
    capability = registry.get_capability(capability_id)
    if capability is None:
        raise HTTPException(status_code=404, detail="Capacidad no encontrada.")
    return capability


def connection_or_404(connection_id) -> dict:
    """Only connections of a capability: provider connections (no capability) belong to the models area."""
    connection = registry.get_connection(connection_id)
    if connection is None or connection.get("capability_id") is None:
        raise HTTPException(status_code=404, detail="Conexión no encontrada.")
    return connection


def guard_data_class(actor: Access, new: str, current: str | None = None):
    lowered = data_class_rank(new) < data_class_rank(current or "sensitive")
    if lowered and not actor.is_super_admin:
        raise HTTPException(status_code=403, detail=ONLY_SUPER_ADMIN)


def check_guard(actor: Access, config: dict | None, current: dict | None = None):
    """config.guard must name a registered guard; changing or removing one is super_admin-only."""
    new = (config or {}).get("guard")
    if new is not None and not guards.known(new):
        raise HTTPException(status_code=422, detail=f"El guard {new!r} no existe. Consulta /admin/capabilities/guards.")
    old = (current or {}).get("guard")
    if old is not None and new != old and not actor.is_super_admin:
        raise HTTPException(status_code=403, detail="Solo un super administrador puede cambiar o quitar el guard de "
                                                    "solo lectura.")


def native_ready(capability: dict, snap=None) -> bool:
    """Whether a native tool is set up (NativeTool.ready, e.g. web_search has its API key). The gateway
    hides a tool that isn't, so the UI shows it as «Sin configurar». A tool with no readiness check, or one
    no longer in the code, counts as ready (in_code says the latter)."""
    tool = native.get(capability["key"])
    if tool is None or tool.ready is None:
        return True
    loaded = (snap or registry.snapshot()).get(capability["key"])
    if loaded is None:  # not in the snapshot yet (just synced): ask with the row itself
        loaded = registry.Capability(id=capability["id"], key=capability["key"], kind=capability["kind"],
                                     name=capability.get("name") or capability["key"],
                                     config=capability.get("config") or {})
    try:
        return bool(tool.ready(loaded))
    except Exception:
        log.exception("Readiness check of native tool %s failed", capability["key"])
        return False


def add_native_status(capability: dict, snap=None) -> dict:
    """kind "tool" only: in_code, ready and its negation not_set_up."""
    if capability["kind"] == "tool":
        capability["in_code"] = native.get(capability["key"]) is not None
        capability["ready"] = native_ready(capability, snap)
        capability["not_set_up"] = not capability["ready"]
    return capability


def with_details(capability: dict) -> dict:
    result = dict(capability)
    result["operations"] = registry.list_operations(capability["id"])
    result["connections"] = registry.list_connections(capability["id"])
    return add_native_status(result)


# --- Catalog and sync ---------------------------------------------------------------------------------------


@router.get("/catalog")
def catalog_endpoint(_claims: dict = Depends(require_capabilities_admin)):
    return {
        "kinds": list(KINDS), "creatable_kinds": list(CREATABLE_KINDS), "risks": list(RISKS),
        "data_classes": list(DATA_CLASSES), "auth_types": list(AUTH_TYPES),
        "secrets_configured": secrets.configured(),
    }


@router.get("/guards")
def guards_endpoint(_claims: dict = Depends(require_capabilities_admin)):
    """The read-only guards an MCP may name in config.guard (capabilities/guards.py). A guard checks the
    arguments of every call from the moment it is set; it also lets discovery mark the tools it recognises
    as read-only (classifies_tools), which only affects tools discovered after that. Changing or removing
    a capability's guard is super_admin-only."""
    return {"guards": guards.list_guards()}


@router.post("/sync-native")
def sync_native_endpoint(claims: dict = Depends(require_capabilities_admin)):
    """Copies the native tools in the code into the registry (also done at start-up)."""
    report = registry.sync_native_tools(by=by(claims))
    audit.record(claims, "capability.sync_native", "capability", None, details=report)
    return report


# --- Capabilities -----------------------------------------------------------------------------------------


@router.get("")
def list_endpoint(kind: str | None = Query(None), _claims: dict = Depends(require_capabilities_admin)):
    if kind is not None and kind not in KINDS:
        raise HTTPException(status_code=422, detail="Tipo desconocido.")
    capabilities = registry.list_capabilities(kind)
    counts: dict = {}
    snap = registry.snapshot()
    for cap in snap.capabilities.values():
        counts[cap.id] = (sum(1 for o in cap.operations if o.enabled), len(cap.operations))
    for cap in capabilities:
        cap["operations_enabled"], cap["operations_total"] = counts.get(cap["id"], (0, 0))
        add_native_status(cap, snap)
    return {"capabilities": capabilities}


@router.get("/{capability_id}")
def get_endpoint(capability_id: uuid.UUID, _claims: dict = Depends(require_capabilities_admin)):
    return with_details(capability_or_404(capability_id))


@router.post("", status_code=201)
def create_endpoint(
    request: CapabilityCreate, claims: dict = Depends(require_capabilities_admin), actor: Access = Depends(get_access)
):
    """New capabilities start disabled, with no operations (MCP: discovered in WP5; CLI: added by hand;
    SQL: the built-in ones, disabled)."""
    guard_data_class(actor, request.data_class)
    check_guard(actor, request.config)
    try:
        capability = registry.create_capability(
            request.key, request.kind, request.name, request.description, request.risk, request.data_class,
            request.config, by(claims),
        )
    except ValueError as e:
        invalid(e)
    except APIError as e:
        db_errors(e)
    if capability["kind"] == sql_service.KIND:
        sql_service.ensure_builtins(capability, by(claims))
    audit.record(claims, "capability.create", "capability", capability["key"],
                 details={"kind": request.kind, "risk": request.risk, "data_class": request.data_class,
                          "config": capability["config"]})
    return capability


@router.patch("/{capability_id}")
def update_endpoint(
    capability_id: uuid.UUID, request: CapabilityUpdate,
    claims: dict = Depends(require_capabilities_admin), actor: Access = Depends(get_access),
):
    capability = capability_or_404(capability_id)
    changes = request.model_dump(exclude_none=True)
    if not changes:
        return capability
    own_editor = capability["kind"] in ("skill", "prompt_tool", "code_tool")
    if own_editor and ("config" in changes or ("data_class" in changes and capability["kind"] != "skill")):
        raise HTTPException(status_code=400, detail=OWN_EDITOR)
    if "data_class" in changes:
        guard_data_class(actor, changes["data_class"], capability["data_class"])
    if "config" in changes:
        check_guard(actor, changes["config"], capability.get("config"))
    if capability["kind"] == sql_service.KIND and "config" in changes \
            and sql_service.dialect_of(changes["config"]) != sql_service.dialect_of(capability["config"]):
        raise HTTPException(status_code=409, detail="El tipo de base de datos (dialect) no cambia: crea otra capacidad.")
    if changes.get("enabled") and capability["kind"] == "code_tool" \
            and not (capability.get("config") or {}).get("active_version_id"):
        raise HTTPException(status_code=409, detail="La herramienta no tiene una versión aprobada.")
    if changes.get("enabled") and capability["kind"] == "skill" \
            and not (capability.get("config") or {}).get("active_version_id"):
        raise HTTPException(status_code=409, detail="El skill no tiene una versión activa.")
    if changes.get("enabled") and not capability["enabled"] and capability["kind"] == "prompt_tool":
        try:
            prompt_tools.ready_to_enable(capability)
        except prompt_tools.NotReady as e:
            raise HTTPException(status_code=409, detail=str(e))
    if changes.get("enabled") and capability["kind"] == "tool" and native.get(capability["key"]) is None:
        raise HTTPException(status_code=409, detail="Esta herramienta ya no existe en el código.")
    try:
        updated = registry.update_capability(capability, changes, by(claims))
    except ValueError as e:
        invalid(e)
    except APIError as e:
        db_errors(e)
    if capability["kind"] == sql_service.KIND and "config" in changes:
        sql_service.ensure_builtins(updated, by(claims))  # their schema lists follow config.schemas
    reclassified = None
    old_guard = (capability.get("config") or {}).get("guard")
    new_guard = (updated.get("config") or {}).get("guard")
    if capability["kind"] == "mcp" and "config" in changes and old_guard != new_guard:
        # The tools already discovered follow the new guard (see mcp_runtime.reclassify). Marking read-only
        # on a write/financial capability is super_admin-only, as in PATCH .../operations
        read_risk = capability["risk"] == "read" and updated.get("risk", "read") == "read"
        reclassified = mcp_runtime.reclassify(updated, old_guard, new_guard, by(claims),
                                              may_mark=read_risk or actor.is_super_admin)
    audit.record(claims, "capability.update", "capability", capability["key"],
                 details={"changes": changes, "before": {k: capability.get(k) for k in changes},
                          **({"reclassified": reclassified} if reclassified else {})})
    if reclassified is not None:
        updated = {**updated, "reclassified": reclassified}
    return updated


@router.delete("/{capability_id}", status_code=204)
def delete_endpoint(capability_id: uuid.UUID, claims: dict = Depends(require_capabilities_admin)):
    """Also deletes its operations, connections (and secrets) and every permission on it."""
    capability = capability_or_404(capability_id)
    if capability["kind"] == "tool" and native.get(capability["key"]) is not None:
        raise HTTPException(status_code=400, detail=FROM_CODE + " Desactívala en su lugar.")
    registry.delete_capability(capability_id)
    audit.record(claims, "capability.delete", "capability", capability["key"], details={"kind": capability["kind"]})


@router.post("/{capability_id}/discover")
async def discover_endpoint(capability_id: uuid.UUID, claims: dict = Depends(require_capabilities_admin)):
    """MCP: reads the server's tool list into the whitelist. New tools start disabled and not read-only;
    a whitelisted tool whose description or schema changed upstream, or that disappeared, is disabled.
    The server's own read-only/destructive hints come back in `hints`, for the admin to judge."""
    capability = capability_or_404(capability_id)
    if capability["kind"] == sql_service.KIND:
        try:
            report = await asyncio.to_thread(sql_service.discover, capability, by(claims))
        except CapabilityError as e:
            raise HTTPException(status_code=502, detail=e.message) from None
        audit.record(claims, "capability.discover", "capability", capability["key"], details=report)
        return report
    if capability["kind"] != "mcp":
        raise HTTPException(status_code=400, detail="Solo los servidores MCP y las bases de datos tienen descubrimiento.")
    try:
        report = await mcp_runtime.discover(capability, by(claims))
    except CapabilityError as e:
        raise HTTPException(status_code=502, detail=e.message) from None
    audit.record(claims, "capability.discover", "capability", capability["key"],
                 details={k: v for k, v in report.items() if k != "hints"})
    return report


# --- Operations (the whitelist) ---------------------------------------------------------------------------


@router.get("/{capability_id}/operations")
def list_operations_endpoint(capability_id: uuid.UUID, _claims: dict = Depends(require_capabilities_admin)):
    capability_or_404(capability_id)
    return {"operations": registry.list_operations(capability_id)}


@router.post("/{capability_id}/operations", status_code=201)
def add_operation_endpoint(
    capability_id: uuid.UUID, request: OperationCreate,
    claims: dict = Depends(require_capabilities_admin), actor: Access = Depends(get_access),
):
    """CLI: its operations (subcommands) are defined by hand, each with its command template (see
    capabilities/configs.py validate_command). SQL: saved queries (`query.<name>`, with `sql`). Added
    disabled."""
    capability = capability_or_404(capability_id)
    if capability["kind"] == sql_service.KIND:
        return add_saved_query(capability, request, claims)
    if capability["kind"] != "cli":
        raise HTTPException(status_code=400, detail="Solo las capacidades CLI definen operaciones a mano.")
    if request.command is None:
        raise HTTPException(status_code=422, detail="command es obligatorio para una operación CLI.")
    if request.read_only and capability["risk"] != "read" and not actor.is_super_admin:
        raise HTTPException(status_code=403, detail=ONLY_SUPER_ADMIN)
    try:
        operation = registry.add_operation(capability_id, request.operation, request.description, request.arg_schema,
                                           request.limits, request.read_only, by(claims), request.command)
    except ValueError as e:
        invalid(e)
    except APIError as e:
        db_errors(e)
    audit.record(claims, "operation.create", "capability", capability["key"],
                 details={"operation": request.operation, "read_only": request.read_only, "command": request.command})
    return operation


@router.patch("/{capability_id}/operations/{operation}")
def update_operation_endpoint(
    capability_id: uuid.UUID, operation: str, request: OperationUpdate,
    claims: dict = Depends(require_capabilities_admin), actor: Access = Depends(get_access),
):
    capability = capability_or_404(capability_id)
    current = registry.get_operation(capability_id, operation)
    if current is None:
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    changes = request.model_dump(exclude_none=True)
    if not changes:
        return current
    kind = capability["kind"]
    if kind == sql_service.KIND:
        changes = sql_operation_changes(capability, current, changes, actor)
    editable = {"enabled", "limits"}
    if kind in ("mcp", "cli"):
        editable.add("read_only")
    if kind == "cli":
        editable |= {"description", "arg_schema", "command"}
    if kind == sql_service.KIND:
        editable |= {"description", "arg_schema", "sql", "read_only"}
    refused = set(changes) - editable
    if refused:
        detail = FROM_CODE if kind == "tool" else f"No se puede cambiar: {', '.join(sorted(refused))}"
        raise HTTPException(status_code=400, detail=detail)
    if changes.get("read_only") and not current["read_only"] and capability["risk"] != "read" \
            and not actor.is_super_admin:
        raise HTTPException(status_code=403, detail=ONLY_SUPER_ADMIN)
    try:
        updated = registry.update_operation(capability_id, operation, changes, by(claims))
    except ValueError as e:
        invalid(e)
    audit.record(claims, "operation.update", "capability", capability["key"],
                 details={"operation": operation, "changes": changes,
                          "before": {k: current.get(k) for k in changes}})
    return updated


@router.delete("/{capability_id}/operations/{operation}", status_code=204)
def delete_operation_endpoint(
    capability_id: uuid.UUID, operation: str, claims: dict = Depends(require_capabilities_admin)
):
    capability = capability_or_404(capability_id)
    sql_own = capability["kind"] == sql_service.KIND and operation not in sql_service.BUILTINS
    if capability["kind"] != "cli" and not sql_own:
        raise HTTPException(status_code=400, detail="Solo se eliminan operaciones de capacidades CLI y las consultas "
                                                    "y procedimientos de una base de datos.")
    if not registry.delete_operation(capability_id, operation):
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    audit.record(claims, "operation.delete", "capability", capability["key"], details={"operation": operation})


# --- SQL operations (WP9) -----------------------------------------------------------------------------------


class OperationTrial(BaseModel):
    args: dict = Field(default_factory=dict)
    max_rows: int = Field(sql_service.TEST_MAX_ROWS, ge=1, le=sql_service.TEST_MAX_ROWS)


@router.post("/{capability_id}/operations/{operation}/test")
async def test_operation_endpoint(
    capability_id: uuid.UUID, operation: str, request: OperationTrial,
    claims: dict = Depends(require_capabilities_admin), actor: Access = Depends(get_access),
):
    """SQL: runs a saved query (`query.<name>`) or a routine (`proc.` / `func.`) with sample arguments
    before it is enabled, enabled or not, on at most 20 rows per result set (in the same rolled-back
    transaction as a real call; masked columns stay masked). Answers {"ok", "output", "error": {code,
    message}, "disabled", "duration_ms"}; `disabled` is true when a SQL Server procedure ended the safety
    transaction, which disables it and removes its read-only mark. The test shows real data, so the admin
    needs `use` on the capability too (a super_admin doesn't); a routine not yet marked read-only (it might
    write) is tested only by a super_admin. Neither the arguments nor the output go to the audit log."""
    capability = capability_or_404(capability_id)
    if capability["kind"] != sql_service.KIND:
        raise HTTPException(status_code=400, detail="Solo se prueban consultas y rutinas de una base de datos.")
    if not actor.is_super_admin and not actor.can("use", "capability", capability["key"]):
        raise HTTPException(status_code=403, detail="Necesitas permiso para usar esta base de datos para probarla.")
    current = registry.get_operation(capability_id, operation)
    if current is None:
        raise HTTPException(status_code=404, detail="Operación no encontrada.")
    routine = (current.get("sql") or {}).get("type") in sql_service.ROUTINES
    if routine and not current.get("read_only") and not actor.is_super_admin:
        raise HTTPException(status_code=403, detail="Solo un super administrador prueba una rutina que no está "
                                                    "marcada como de solo lectura.")
    try:
        result = await sql_service.test_operation(actor, capability, operation, request.args, request.max_rows)
    except sql_service.TrialRefused as e:
        raise HTTPException(status_code=e.status, detail=e.message) from None
    audit.record(claims, "operation.test", "capability", capability["key"],
                 details={"operation": operation, "ok": result["ok"],
                          **({"error": result["error"]["code"]} if result["error"] else {}),
                          **({"disabled": True} if result["disabled"] else {})})
    return result



def add_saved_query(capability: dict, request: OperationCreate, claims: dict) -> dict:
    if not request.operation.startswith(sql_service.QUERY_PREFIX) or request.sql is None:
        raise HTTPException(status_code=422, detail="Una consulta guardada se llama query.<nombre> y lleva su SELECT "
                                                    "en sql.")
    if request.command is not None:
        raise HTTPException(status_code=422, detail="command es solo para operaciones CLI.")
    try:
        definition = sql_service.saved_query(request.sql, request.arg_schema, capability["config"])
        operation = registry.add_operation(capability["id"], request.operation, request.description,
                                           request.arg_schema, request.limits, True, by(claims), sql=definition)
    except ValueError as e:
        invalid(e)
    except APIError as e:
        db_errors(e)
    audit.record(claims, "operation.create", "capability", capability["key"],
                 details={"operation": request.operation, "read_only": True, "tables": definition["tables"]})
    return operation


def sql_operation_changes(capability: dict, current: dict, changes: dict, actor: Access) -> dict:
    """What an SQL operation may change: built-ins only enabled and limits; a procedure or function its
    description, a narrower argument schema and (super_admin only) read_only; a saved query its SELECT,
    schema and description (checked again, and always read-only)."""
    definition = current.get("sql") or {}
    kind = definition.get("type")
    changes = dict(changes)
    if kind in sql_service.ROUTINES:
        if "sql" in changes:
            raise HTTPException(status_code=400, detail="Un procedimiento o función se actualiza con el "
                                                        "descubrimiento.")
        if "read_only" in changes and changes["read_only"] != current["read_only"] and not actor.is_super_admin:
            raise HTTPException(status_code=403, detail="Solo un super administrador confirma si un procedimiento o "
                                                        "función es de solo lectura.")
        if changes.get("enabled") and not changes.get("read_only", current["read_only"]):
            raise HTTPException(status_code=409, detail="Antes de activarlo, un super administrador debe confirmar "
                                                        "que es de solo lectura.")
        if "arg_schema" in changes:
            try:
                sql_service.check_procedure_schema(definition, changes["arg_schema"])
            except ValueError as e:
                invalid(e)
        return changes
    if kind == "query":
        if changes.get("read_only") is False:
            raise HTTPException(status_code=400, detail="Una consulta guardada siempre es de solo lectura.")
        changes.pop("read_only", None)
        if "sql" in changes or "arg_schema" in changes:
            arg_schema = changes.get("arg_schema", current.get("arg_schema"))
            text = changes.get("sql", definition.get("text"))
            try:
                changes["sql"] = sql_service.saved_query(text, arg_schema, capability["config"])
            except ValueError as e:
                invalid(e)
        return changes
    refused = set(changes) - {"enabled", "limits"}
    if refused:
        raise HTTPException(status_code=400, detail=f"No se puede cambiar: {', '.join(sorted(refused))}")
    return changes


# --- Connections ------------------------------------------------------------------------------------------


@router.get("/{capability_id}/connections")
def list_connections_endpoint(capability_id: uuid.UUID, _claims: dict = Depends(require_capabilities_admin)):
    capability_or_404(capability_id)
    return {"connections": registry.list_connections(capability_id)}


@router.post("/{capability_id}/connections", status_code=201)
def create_connection_endpoint(
    capability_id: uuid.UUID, request: ConnectionCreate, claims: dict = Depends(require_capabilities_admin)
):
    """The secret is set afterwards with PUT /connections/{id}/secret."""
    capability = capability_or_404(capability_id)
    try:
        connection = registry.create_connection(capability_id, request.name, request.auth_type, request.config,
                                                request.scopes, claims.get("user_id"), by(claims))
    except ValueError as e:
        invalid(e)
    except APIError as e:
        db_errors(e)
    audit.record(claims, "connection.create", "connection", connection["id"],
                 details={"capability": capability["key"], "name": request.name, "auth_type": request.auth_type})
    return connection


@router.patch("/connections/{connection_id}")
def update_connection_endpoint(
    connection_id: uuid.UUID, request: ConnectionUpdate, claims: dict = Depends(require_capabilities_admin)
):
    current = connection_or_404(connection_id)
    changes = request.model_dump(exclude_none=True)
    if not changes:
        return current
    try:
        connection = registry.update_connection(connection_id, changes, by(claims))
    except ValueError as e:
        invalid(e)
    except APIError as e:
        db_errors(e)
    audit.record(claims, "connection.update", "connection", connection_id, details={"changes": changes})
    return connection


@router.put("/connections/{connection_id}/secret")
def set_secret_endpoint(
    connection_id: uuid.UUID, request: SecretSet, claims: dict = Depends(require_capabilities_admin)
):
    """Stores the secret encrypted. The response says only that there is one."""
    connection = connection_or_404(connection_id)
    try:
        updated = registry.set_secret(connection, request.secret, by(claims))
    except secrets.SecretsUnavailable as e:
        raise HTTPException(status_code=503, detail=str(e))
    except ValueError as e:
        invalid(e)
    audit.record(claims, "connection.secret_set", "connection", connection_id,
                 details={"fields": sorted(request.secret)})  # the field names, never the values
    return updated


@router.delete("/connections/{connection_id}/secret")
def clear_secret_endpoint(connection_id: uuid.UUID, claims: dict = Depends(require_capabilities_admin)):
    connection_or_404(connection_id)
    updated = registry.clear_secret(connection_id, by(claims))
    audit.record(claims, "connection.secret_clear", "connection", connection_id)
    return updated


@router.delete("/connections/{connection_id}", status_code=204)
def delete_connection_endpoint(connection_id: uuid.UUID, claims: dict = Depends(require_capabilities_admin)):
    connection = connection_or_404(connection_id)
    registry.delete_connection(connection_id)
    audit.record(claims, "connection.delete", "connection", connection_id, details={"name": connection["name"]})


@router.post("/connections/{connection_id}/oauth/start")
async def oauth_start_endpoint(
    connection_id: uuid.UUID, request: OAuthStart, http_request: Request,
    claims: dict = Depends(require_capabilities_admin),
):
    """Starts the OAuth consent of an MCP server's connection (auth_type "oauth"). Open the returned
    authorization_url in a popup; when the admin consents, the provider redirects to
    /admin/capabilities/oauth/callback, which stores the tokens and posts {"type": "mcp-oauth-callback",
    "connection_id", "status", "error"} to the window that called this (its Origin). connected=true:
    the server needed no consent."""
    connection = connection_or_404(connection_id)
    if connection["auth_type"] != "oauth":
        raise HTTPException(status_code=400, detail="La conexión no es de tipo OAuth.")
    capability = capability_or_404(connection["capability_id"])
    transport_kind = (capability.get("config") or {}).get("transport", "streamable_http")
    if capability["kind"] != "mcp" or transport_kind != "streamable_http":
        raise HTTPException(status_code=400, detail="OAuth solo se usa con servidores MCP por HTTP.")
    if not secrets.configured():
        raise HTTPException(status_code=503, detail="Falta CAPABILITY_SECRET_KEY: no se pueden guardar los tokens.")
    origin = http_request.headers.get("origin")
    opener = normalize_origin(origin) if origin and origin_allowed(origin) else None
    try:
        url = await oauth.start(Target(registry._capability(capability), connection), opener, claims,
                                request.client_id, request.client_secret)
    except CapabilityError as e:
        raise HTTPException(status_code=502, detail=e.message) from None
    audit.record(claims, "connection.oauth_start", "connection", connection_id,
                 details={"capability": capability["key"], "client": "manual" if request.client_id else "registered"})
    return {"authorization_url": url, "connected": url is None}


@router.post("/connections/{connection_id}/check")
async def check_connection_endpoint(connection_id: uuid.UUID, claims: dict = Depends(require_capabilities_admin)):
    connection = connection_or_404(connection_id)
    result = await health.check_connection(connection)
    audit.record(claims, "connection.check", "connection", connection_id,
                 outcome="ok" if result and result["status"] != "error" else "error",
                 details={"status": result and result["status"]})
    return result
