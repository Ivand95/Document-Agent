"""SQL databases (WP9 MSSQL, WP10 PostgreSQL): a capability of kind `sql` per database, read-only in layers.

An admin registers the database (config: host, port, database, the allowed schemas, limits) and one
connection (auth type `dsn`, secret {"username": ..., "password": ...}) for a login that can only read
the allowed schemas and run the reporting procedures. Its operations (the whitelist) are of three types,
kept in capability_operations.sql:
- built-in (created with the capability, disabled): `list_tables`, `describe_table` (columns, with the
  database's MS_Description and the config's `notes`), and `run_query`, SQL written by the model. Only
  users with the feature `sql_free_query` see or call `run_query`, and every query goes through the
  guard (sql/guard.py: one SELECT on the allowed schemas, TOP max_rows);
- saved queries (`query.<name>`): a SELECT written by an admin with @parameters from its argument schema,
  checked by the same guard when saved and before each run;
- routines imported by discovery (POST /admin/capabilities/{id}/discover) from the allowed schemas, with
  an argument schema built from their parameters: SQL Server stored procedures (`proc.<schema>.<name>`)
  and PostgreSQL functions (`func.<schema>.<name>`, called as SELECT * FROM schema.name(arg => $1, ...);
  their volatility is recorded for the reviewer). They arrive disabled and not read-only: only a
  super_admin marks one read-only (that it only reads), and one whose parameters change upstream goes back
  to disabled and not read-only.
Every call runs in a transaction that is always rolled back (sql/mssql.py; sql/postgres.py, where the
transaction is also READ ONLY, so PostgreSQL itself refuses writes). A SQL Server procedure that ends that
transaction itself is disabled and loses its read-only mark at once. A PostgreSQL capability may not point
at the app's own Supabase database.

Permissions: `use` on the capability (resource_type "capability", id = its key); the permission's
constraints may narrow it: {"operations": [...]}, {"schemas": [...]}, {"max_rows": n}. Columns named in
config `masked_columns` come back masked unless the user has the feature `sql_unmasked_columns`.
"""
import asyncio
import hashlib
import functools
import json
import logging
import os
import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from capabilities import configs, gateway, health
from capabilities import registry as capability_registry
from capabilities.catalog import reject_secrets
from capabilities.gateway import CapabilityError
from capabilities.registry import Capability, Operation
from capabilities.sql import guard, mssql, postgres
from capabilities.sql.common import Settings, SqlError
from rbac.model import Access

log = logging.getLogger("capabilities")

KIND = "sql"
FREE_QUERY_FEATURE = "sql_free_query"
UNMASKED_FEATURE = "sql_unmasked_columns"
MASK = "****"
QUERY_PREFIX, PROCEDURE_PREFIX, FUNCTION_PREFIX = "query.", "proc.", "func."
ROUTINE_PREFIXES = (PROCEDURE_PREFIX, FUNCTION_PREFIX)
ROUTINES = ("procedure", "function")  # operation types a super_admin must confirm as read-only
DEFAULT_PORTS = {"mssql": 1433, "postgres": 5432}
SERVER_NAMES = {"mssql": "SQL Server", "postgres": "PostgreSQL"}
SUPABASE_HOSTS = (".supabase.co", ".supabase.com")
BUILTINS = ("list_tables", "describe_table", "run_query")
HOST = re.compile(r"^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(\\[A-Za-z0-9_$-]{1,16})?$")
DATABASE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_ .$-]{0,127}$")
NOTE_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_ ]{0,127}(\.[A-Za-z_][A-Za-z0-9_ ]{0,127}){1,2}$")

MESSAGES = {
    "login": "No se pudo conectar con la base de datos {name}: revisa el servidor y las credenciales de la conexión.",
    "timeout": "La base de datos {name} tardó demasiado en responder. Prueba con un periodo o filtro más pequeño.",
    "database": "{server} rechazó la consulta: {detail}",
    "ended_transaction": "El procedimiento {operation} intentó confirmar cambios por su cuenta y se desactivó. Un "
                         "super administrador debe revisarlo.",
}


class SQLConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dialect: Literal["mssql", "postgres"] = "mssql"
    host: str = Field(min_length=1, max_length=270)  # a name or address (SQL Server: optionally \\instance)
    port: int | None = Field(None, ge=1, le=65535)  # default: 1433 (SQL Server), 5432 (PostgreSQL)
    database: str = Field(pattern=DATABASE.pattern)
    # The only schemas any query, table description or procedure may touch
    schemas: list[str] = Field(min_length=1, max_length=50)
    # PostgreSQL also takes verify_full (checks the server's certificate and name)
    encryption: Literal["off", "request", "require", "verify_full"] = "require"
    # SQL Server: ApplicationIntent=ReadOnly (a readable secondary); PostgreSQL: a read-only server (standby)
    read_only_intent: bool = False
    isolation: Literal["read_uncommitted", "read_committed", "snapshot"] = "read_uncommitted"
    timeout_seconds: int = Field(30, ge=1, le=300)
    lock_timeout_ms: int = Field(5000, ge=0, le=60_000)
    max_rows: int = Field(5000, ge=1, le=100_000)
    # Column names whose values come back as **** (any table or procedure), e.g. cedula, telefono
    masked_columns: list[str] = Field(default_factory=list, max_length=200)
    # What the model should know about a table or column: {"schema.table": "...", "schema.table.column": "..."}
    notes: dict[str, str] = Field(default_factory=dict, max_length=500)

    @field_validator("host")
    @classmethod
    def host_name(cls, value: str) -> str:
        if not HOST.match(value):
            raise ValueError("servidor no válido (nombre o dirección, opcionalmente con \\instancia)")
        return value

    @model_validator(mode="after")
    def per_dialect(self):
        if self.port is None:
            self.port = DEFAULT_PORTS[self.dialect]
        if self.dialect == "postgres" and "\\" in self.host:
            raise ValueError("PostgreSQL no usa instancias con nombre (\\instancia): indica el servidor y el puerto")
        if self.dialect == "mssql" and self.encryption == "verify_full":
            raise ValueError("verify_full solo está disponible para PostgreSQL")
        if self.dialect == "postgres" and is_app_database(self.host, self.port, self.database):
            raise ValueError("No se puede registrar la base de datos de la propia aplicación (Supabase)")
        return self

    @field_validator("schemas", "masked_columns")
    @classmethod
    def identifiers(cls, values: list[str]) -> list[str]:
        for v in values:
            guard.identifier(v, "nombre")
        if len({v.lower() for v in values}) != len(values):
            raise ValueError("hay nombres repetidos")
        return values

    @field_validator("notes")
    @classmethod
    def notes_keys(cls, notes: dict[str, str]) -> dict[str, str]:
        for key, text in notes.items():
            if not NOTE_KEY.match(key) or not isinstance(text, str) or len(text) > 1000:
                raise ValueError(f"nota no válida: {key!r} (esquema.tabla o esquema.tabla.columna, hasta 1000 "
                                 "caracteres)")
        return notes


def is_app_database(host: str, port: int, database: str) -> bool:
    """Whether a PostgreSQL target is the app's own Supabase database (never exposed to the agent)."""
    host = host.lower().rstrip(".")
    if host.endswith(SUPABASE_HOSTS):
        return True
    app = urlparse(os.getenv("SUPABASE_DB_URL") or "")
    if app.hostname and app.hostname.lower() == host:
        return (app.port or 5432) == port and (app.path.lstrip("/") or "postgres").lower() == database.lower()
    return False


def validate_config(config: dict) -> dict:
    reject_secrets(config, "config")
    try:
        return SQLConfig.model_validate(config).model_dump()
    except ValidationError as e:
        raise ValueError(f"config: {configs._errors(e)}") from None


configs.register_validator(KIND, validate_config)


def settings(config: dict, secret: dict | None) -> Settings:
    cfg = SQLConfig.model_validate(config)
    secret = secret or {}
    user, password = secret.get("username") or secret.get("user"), secret.get("password")
    if not user or not password:
        raise CapabilityError("not_available", "sql: the connection needs username and password",
                              message="La conexión de la base de datos necesita usuario (username) y contraseña.")
    return Settings(host=cfg.host, port=cfg.port, database=cfg.database, user=user, password=password,
                    timeout_seconds=cfg.timeout_seconds, encryption=cfg.encryption,
                    read_only_intent=cfg.read_only_intent, isolation=cfg.isolation,
                    lock_timeout_ms=cfg.lock_timeout_ms, dialect=cfg.dialect)


def dialect_of(config: dict) -> str:
    return (config or {}).get("dialect") or "mssql"


def sqlglot_dialect(config: dict) -> str:
    return guard.DIALECTS[dialect_of(config)]


# --- Operation definitions --------------------------------------------------------------------------------


def _schema(properties: dict, required=()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def builtin_operations(config: dict) -> list[dict]:
    schemas = config.get("schemas") or []
    schema_arg = {"type": "string", "enum": schemas, "description": "Esquema."}
    language = "PostgreSQL" if dialect_of(config) == "postgres" else "SQL Server (T-SQL)"
    limit = "LIMIT" if dialect_of(config) == "postgres" else "TOP"
    return [
        {"operation": "list_tables", "description": "Lista las tablas y vistas que se pueden consultar.",
         "arg_schema": _schema({"schema": schema_arg})},
        {"operation": "describe_table", "description": "Columnas de una tabla o vista (tipo, si admite nulos y "
                                                       "descripción) para escribir consultas correctas.",
         "arg_schema": _schema({"schema": schema_arg, "table": {"type": "string", "minLength": 1, "maxLength": 128,
                                                                "pattern": guard.IDENTIFIER.pattern}},
                               required=("schema", "table"))},
        {"operation": "run_query", "description": (
            f"Ejecuta una consulta SELECT de {language} de solo lectura sobre los esquemas "
            f"{', '.join(schemas)}: una sola sentencia, nombres como esquema.tabla, sin variables ni parámetros. "
            f"Antes, usa list_tables y describe_table. Se añade {limit} con el límite de filas configurado."),
         "arg_schema": _schema({"sql": {"type": "string", "minLength": 1, "maxLength": guard.MAX_SQL_CHARS,
                                        gateway.PRIVATE: True}}, required=("sql",))},
    ]


def ensure_builtins(capability: dict, by: str) -> list[str]:
    """Adds the built-in operations that are missing (disabled; read-only, since the guard and the rollback
    keep them so) and refreshes the schema lists of the existing ones."""
    added = []
    for spec in builtin_operations(capability.get("config") or {}):
        current = capability_registry.get_operation(capability["id"], spec["operation"])
        if current is None:
            capability_registry.add_operation(capability["id"], spec["operation"], spec["description"],
                                              spec["arg_schema"], {}, True, by, sql={"type": spec["operation"]})
            added.append(spec["operation"])
        elif current.get("arg_schema") != spec["arg_schema"]:
            capability_registry.update_operation(capability["id"], spec["operation"],
                                                 {"arg_schema": spec["arg_schema"]}, by)
    return added


# JSON Schema type of each SQL Server parameter type; anything else (binary, xml, table types...) isn't offered
_INTEGERS = {"tinyint": (0, 255), "smallint": (-32768, 32767), "int": (-2**31, 2**31 - 1),
             "bigint": (-2**63, 2**63 - 1)}
_NUMBERS = {"decimal", "numeric", "money", "smallmoney", "float", "real"}
_TEXTS = {"char", "varchar", "nchar", "nvarchar", "text", "ntext", "sysname"}
_DATE = r"^\d{4}-\d{2}-\d{2}$"
_DATETIME = r"^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?)?([+-]\d{2}:\d{2}|Z)?$"


# PostgreSQL type names (format_type) as the SQL Server type with the same JSON Schema
_PG_TYPES = {"integer": "int", "int4": "int", "smallint": "smallint", "int2": "smallint", "bigint": "bigint",
             "int8": "bigint", "numeric": "decimal", "real": "real", "double precision": "float", "money": "money",
             "boolean": "bit", "text": "nvarchar", "character varying": "nvarchar", "character": "nchar",
             "name": "sysname", "date": "date", "timestamp without time zone": "datetime2",
             "timestamp with time zone": "datetimeoffset", "time without time zone": "time", "uuid": "uniqueidentifier"}


def parameter_schema(sql_type: str, max_length: int | None = None) -> dict | None:
    t = (sql_type or "").lower()
    t = _PG_TYPES.get(t, t)
    if t in _INTEGERS:
        low, high = _INTEGERS[t]
        return {"type": "integer", "minimum": low, "maximum": high}
    if t == "bit":
        return {"type": "boolean"}
    if t in _NUMBERS:
        return {"type": "number"}
    if t == "date":
        return {"type": "string", "pattern": _DATE, "description": "Fecha AAAA-MM-DD."}
    if t in ("datetime", "datetime2", "smalldatetime", "datetimeoffset"):
        return {"type": "string", "pattern": _DATETIME, "maxLength": 40, "description": "Fecha y hora ISO 8601."}
    if t == "time":
        return {"type": "string", "pattern": r"^\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?$"}
    if t == "uniqueidentifier":
        return {"type": "string", "pattern": r"^[0-9A-Fa-f]{8}-([0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}$"}
    if t in _TEXTS:
        chars = 4000 if not max_length or max_length < 0 else (max_length // 2 if t.startswith("n") else max_length)
        return {"type": "string", "maxLength": max(1, min(chars, 4000))}
    return None


def _declared_type(schema: dict) -> str:
    """The T-SQL type a saved query's @parameter is declared with, from its argument schema."""
    kind, pattern = schema.get("type"), schema.get("pattern")
    if kind == "integer":
        return "bigint"
    if kind == "number":
        return "decimal(38, 10)"
    if kind == "boolean":
        return "bit"
    if kind == "string" and (schema.get("format") == "date" or pattern == _DATE):
        return "date"
    if kind == "string" and (schema.get("format") == "date-time" or pattern == _DATETIME):
        return "datetime2"
    if kind == "string":
        return f"nvarchar({min(int(schema.get('maxLength') or 4000), 4000)})"
    raise ValueError("Los parámetros de una consulta guardada son textos, números, enteros, booleanos o fechas.")


def saved_query(text: str, arg_schema: dict, config: dict) -> dict:
    """The definition of a saved query, checked (raises ValueError): a SELECT on the allowed schemas whose
    parameters (@name in SQL Server, :name in PostgreSQL) are exactly the properties of its argument schema."""
    properties = (arg_schema or {}).get("properties") or {}
    for name in properties:
        guard.identifier(name, "parámetro")
    try:
        checked, tables = guard.check(text, config.get("schemas") or [], config.get("database"),
                                      parameters=list(properties), dialect=sqlglot_dialect(config))
    except guard.Refused as e:
        raise ValueError(str(e)) from None
    if dialect_of(config) == "postgres":  # bound as $1, $2...: PostgreSQL infers the types
        declarations = {name: (schema.get("type") or "string") for name, schema in properties.items()}
        return {"type": "query", "text": checked, "params": declarations, "tables": tables}
    declarations = {name: _declared_type(schema) for name, schema in properties.items()}
    return {"type": "query", "text": checked, "params": declarations, "tables": tables}


def _signature(params: list[dict]) -> str:
    return hashlib.sha256(json.dumps(params, sort_keys=True).encode()).hexdigest()[:16]


def procedure_operation(schema: str, name: str, params: list[dict], description: str | None) -> dict | str:
    """The operation for a stored procedure, or why it can't be offered."""
    try:
        guard.identifier(schema, "esquema")
        guard.identifier(name, "procedimiento")
    except ValueError:
        return "nombre con caracteres no admitidos"
    properties, kept = {}, []
    for p in params:
        if p.get("is_output"):
            return "tiene parámetros de salida (OUTPUT)"
        if p.get("is_table_type"):
            return "tiene parámetros de tipo tabla"
        arg = (p.get("name") or "").lstrip("@")
        schema_of = parameter_schema(p.get("type"), p.get("max_length"))
        if not arg or not guard.IDENTIFIER.match(arg) or schema_of is None:
            return f"el parámetro {p.get('name')} es de un tipo no admitido ({p.get('type')})"
        properties[arg] = schema_of
        kept.append({"name": arg, "type": p.get("type"), "max_length": p.get("max_length")})
    operation = f"{PROCEDURE_PREFIX}{schema}.{name}"
    return {
        "operation": operation,
        "description": (description or f"Procedimiento almacenado {schema}.{name}.")[:1500]
        + " Los parámetros que no indiques usan el valor por defecto del procedimiento.",
        "arg_schema": _schema(properties),
        "sql": {"type": "procedure", "schema": schema, "name": name, "params": kept, "signature": _signature(kept)},
    }


def function_operation(schema: str, name: str, args: list[dict], required: int, description: str | None,
                       volatility: str, returns_set: bool) -> dict | str:
    """The operation for a PostgreSQL function, or why it can't be offered. args: its input arguments in
    order ({name, type}); the first `required` have no default."""
    try:
        guard.identifier(schema, "esquema")
        guard.identifier(name, "función")
    except ValueError:
        return "nombre con caracteres no admitidos"
    properties, kept = {}, []
    for arg in args:
        schema_of = parameter_schema(arg.get("type"))
        if not arg.get("name") or not guard.IDENTIFIER.match(arg["name"]):
            return "tiene argumentos sin nombre (se llaman por nombre)"
        if schema_of is None:
            return f"el argumento {arg['name']} es de un tipo no admitido ({arg.get('type')})"
        properties[arg["name"]] = schema_of
        kept.append({"name": arg["name"], "type": arg.get("type")})
    labels = {"v": "volatile", "s": "stable", "i": "immutable"}
    note = (" Los argumentos que no indiques usan su valor por defecto." if required < len(kept) else "")
    return {
        "operation": f"{FUNCTION_PREFIX}{schema}.{name}",
        "description": (description or f"Función {schema}.{name}.")[:1500] + note,
        "arg_schema": _schema(properties, required=[a["name"] for a in kept[:required]]),
        "sql": {"type": "function", "schema": schema, "name": name, "params": kept,
                "volatility": labels.get(volatility, volatility), "returns_set": bool(returns_set),
                "signature": _signature(kept + [{"required": required}])},
    }


def check_procedure_schema(definition: dict, arg_schema: dict) -> dict:
    """An admin may narrow a procedure's argument schema (enum, required, descriptions), never add arguments."""
    configs.validate_arg_schema(arg_schema)
    known = {p["name"] for p in definition.get("params") or []}
    extra = set((arg_schema.get("properties") or {})) - known
    if extra:
        raise ValueError(f"El procedimiento no tiene estos parámetros: {', '.join(sorted(extra))}")
    return arg_schema


# --- Database work (in a thread) ----------------------------------------------------------------------------

CATALOG_PROCEDURES = (
    "SELECT s.name, p.name, CAST(ep.value AS nvarchar(2000)) FROM sys.procedures p "
    "JOIN sys.schemas s ON s.schema_id = p.schema_id "
    "LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = p.object_id AND ep.minor_id = 0 "
    "AND ep.name = 'MS_Description' WHERE s.name IN ({schemas}) ORDER BY s.name, p.name")
CATALOG_PARAMETERS = (
    "SELECT s.name, p.name, prm.name, TYPE_NAME(prm.user_type_id), prm.max_length, prm.is_output, t.is_table_type "
    "FROM sys.parameters prm JOIN sys.procedures p ON p.object_id = prm.object_id "
    "JOIN sys.schemas s ON s.schema_id = p.schema_id JOIN sys.types t ON t.user_type_id = prm.user_type_id "
    "WHERE s.name IN ({schemas}) ORDER BY s.name, p.name, prm.parameter_id")
LIST_TABLES = (
    "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA IN ({schemas}) "
    "ORDER BY TABLE_SCHEMA, TABLE_NAME")
DESCRIBE_TABLE = (
    "SELECT c.COLUMN_NAME, c.DATA_TYPE, c.CHARACTER_MAXIMUM_LENGTH, c.IS_NULLABLE, CAST(ep.value AS nvarchar(1000)) "
    "FROM INFORMATION_SCHEMA.COLUMNS c "
    "LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.name = 'MS_Description' "
    "AND ep.major_id = OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)) "
    "AND ep.minor_id = COLUMNPROPERTY(ep.major_id, c.COLUMN_NAME, 'ColumnId') "
    "WHERE c.TABLE_SCHEMA = %(schema)s AND c.TABLE_NAME = %(table)s ORDER BY c.ORDINAL_POSITION")


PG_FUNCTIONS = (
    "SELECT n.nspname, p.proname, obj_description(p.oid, 'pg_proc'), p.provolatile, p.proretset, p.pronargs, "
    "p.pronargdefaults, coalesce(p.proargnames, '{}'::text[]), coalesce(p.proargmodes::text[], '{}'::text[]), "
    "array(SELECT format_type(t, NULL) FROM unnest(p.proargtypes) WITH ORDINALITY AS a(t, i) ORDER BY i) "
    "FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace "
    "WHERE p.prokind = 'f' AND n.nspname = ANY($1) AND has_function_privilege(p.oid, 'EXECUTE') "
    "ORDER BY 1, 2")
PG_LIST_TABLES = (
    "SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema = ANY($1) "
    "ORDER BY 1, 2")
PG_DESCRIBE_TABLE = (
    "SELECT a.attname, format_type(a.atttypid, a.atttypmod), NULL, CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END, "
    "col_description(a.attrelid, a.attnum) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid "
    "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 "
    "AND NOT a.attisdropped ORDER BY a.attnum")
HEALTH = {"mssql": "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(50)), DB_NAME()",
          "postgres": "SELECT current_setting('server_version'), current_database()"}


def _run(config: dict, s: Settings, statement: str, params=None, max_rows: int = 5000, procedure: bool = False,
         checked_sql: bool = False) -> list[dict]:
    """One statement through the dialect's driver (in the calling thread). Raises SqlError."""
    if dialect_of(config) == "postgres":
        return postgres.run(s, statement, params, max_rows, checked_sql=checked_sql)
    return mssql.run(s, statement, params, max_rows, procedure)


def _in_list(values: list[str], prefix: str = "s") -> tuple[str, dict]:
    params = {f"{prefix}{i}": v for i, v in enumerate(values)}
    return ", ".join(f"%({k})s" for k in params), params


def _rows(sets: list[dict]) -> list[list]:
    return sets[0]["rows"] if sets else []


def read_pg_catalog(config: dict, secret: dict) -> list[dict]:
    """The functions of the allowed schemas the login may execute, with their input arguments."""
    rows = _rows(postgres.run(settings(config, secret), PG_FUNCTIONS, [config["schemas"]], max_rows=5000))
    found = []
    for schema, name, description, volatility, returns_set, nargs, ndefaults, names, modes, types in rows:
        names, modes, types = list(names or []), list(modes or []), list(types or [])
        if not modes:
            inputs = [{"name": names[i] if i < len(names) else None, "type": types[i]} for i in range(nargs)]
            unusual = False
        else:  # proargnames/proargmodes cover every argument; proargtypes only the inputs
            positions = [i for i, m in enumerate(modes) if m in ("i", "b", "v")]
            unusual = any(modes[i] in ("b", "v") for i in positions)
            inputs = [{"name": names[i] if i < len(names) else None, "type": types[k]}
                      for k, i in enumerate(positions) if k < len(types)]
        found.append({"schema": schema, "name": name, "description": description, "args": inputs,
                      "required": max(0, int(nargs) - int(ndefaults or 0)), "volatility": volatility,
                      "returns_set": returns_set, "unusual": unusual})
    return found


def catalog_operations(config: dict, secret: dict) -> tuple[list[dict], list[dict]]:
    """(operation specs, skipped [{procedure, reason}]) of the allowed schemas' routines."""
    specs, skipped = [], []
    if dialect_of(config) == "postgres":
        functions = read_pg_catalog(config, secret)
        counts: dict = {}
        for f in functions:
            counts[(f["schema"], f["name"])] = counts.get((f["schema"], f["name"]), 0) + 1
        for f in functions:
            label = f"{f['schema']}.{f['name']}"
            if counts[(f["schema"], f["name"])] > 1:
                spec = "tiene varias versiones con distintos argumentos (sobrecarga)"
            elif f["unusual"]:
                spec = "tiene argumentos INOUT o VARIADIC"
            else:
                spec = function_operation(f["schema"], f["name"], f["args"], f["required"], f["description"],
                                          f["volatility"], f["returns_set"])
            if isinstance(spec, str):
                if {"procedure": label, "reason": spec} not in skipped:
                    skipped.append({"procedure": label, "reason": spec})
            else:
                specs.append(spec)
        return specs, skipped
    for proc in read_catalog(config, secret):
        spec = procedure_operation(proc["schema"], proc["name"], proc["params"], proc["description"])
        if isinstance(spec, str):
            skipped.append({"procedure": f"{proc['schema']}.{proc['name']}", "reason": spec})
        else:
            specs.append(spec)
    return specs, skipped


def read_catalog(config: dict, secret: dict) -> list[dict]:
    """The procedures of the allowed schemas with their parameters (what the login can see)."""
    s = settings(config, secret)
    placeholders, params = _in_list(config["schemas"])
    procedures = _rows(mssql.run(s, CATALOG_PROCEDURES.format(schemas=placeholders), params, max_rows=5000))
    parameters = _rows(mssql.run(s, CATALOG_PARAMETERS.format(schemas=placeholders), params, max_rows=50_000))
    by_proc: dict = {}
    for schema, proc, name, sql_type, max_length, is_output, is_table in parameters:
        by_proc.setdefault((schema, proc), []).append({"name": name, "type": sql_type, "max_length": max_length,
                                                       "is_output": bool(is_output), "is_table_type": bool(is_table)})
    return [{"schema": schema, "name": proc, "description": description, "params": by_proc.get((schema, proc), [])}
            for schema, proc, description in procedures]


def discover(capability: dict, by: str) -> dict:
    """Copies the allowed schemas' procedures (SQL Server) or functions (PostgreSQL) into the whitelist. New
    ones are disabled and not read-only; one whose parameters changed goes back to that; one that
    disappeared is disabled."""
    connections = [c for c in capability_registry.list_connections(capability["id"]) if c["status"] != "disabled"]
    if len(connections) != 1:
        raise CapabilityError("not_available", "sql: needs one connection",
                              message="La base de datos necesita una (y solo una) conexión activa.")
    secret = capability_registry.read_secret(connections[0]["id"])
    try:
        specs, skipped = catalog_operations(capability["config"], secret)
    except SqlError as e:
        raise _error(e, capability["name"], config=capability["config"]) from None
    ensure_builtins(capability, by)
    existing = {o["operation"]: o for o in capability_registry.list_operations(capability["id"])
                if o["operation"].startswith(ROUTINE_PREFIXES)}
    report = {"added": [], "changed": [], "disabled": [], "skipped": skipped}
    seen = set()
    for spec in specs:
        seen.add(spec["operation"])
        current = existing.get(spec["operation"])
        if current is None:
            capability_registry.add_operation(capability["id"], spec["operation"], spec["description"],
                                              spec["arg_schema"], {}, False, by, sql=spec["sql"])
            report["added"].append(spec["operation"])
        elif (current.get("sql") or {}).get("signature") != spec["sql"]["signature"]:
            capability_registry.update_operation(capability["id"], spec["operation"], {
                "sql": spec["sql"], "arg_schema": spec["arg_schema"], "enabled": False, "read_only": False}, by)
            report["changed"].append(spec["operation"])
    for name, current in existing.items():
        if name not in seen and current["enabled"]:
            capability_registry.update_operation(capability["id"], name, {"enabled": False}, by)
            report["disabled"].append(name)
    volatile = [s["operation"] for s in specs if (s["sql"].get("volatility") == "volatile")]
    if volatile:  # a hint for the super_admin who confirms them (the READ ONLY transaction still refuses writes)
        report["volatile"] = volatile
    return report


def health_check(capability: dict, connection: dict, secret: dict | None) -> str:
    config = capability.get("config") or {}
    s = settings(config, secret)
    try:
        sets = _run(config, s, HEALTH[dialect_of(config)], max_rows=1)
    except SqlError as e:
        raise RuntimeError(_error(e, capability["name"], config=config).message) from None
    version, database = (_rows(sets) or [[None, None]])[0]
    return f"Conectado a {database} ({SERVER_NAMES[dialect_of(config)]} {version})"


health.register_checker(KIND, health_check)


# --- Calls --------------------------------------------------------------------------------------------------


def _error(e: SqlError, name: str, operation: str = "", config: dict | None = None) -> CapabilityError:
    code = {"login": "not_available", "timeout": "timeout", "ended_transaction": "not_read_only"}.get(e.kind,
                                                                                                    "tool_error")
    message = MESSAGES.get(e.kind, MESSAGES["database"]).format(
        name=name, detail=e.message, operation=operation, server=SERVER_NAMES[dialect_of(config or {})])
    return CapabilityError(code, f"sql: {e.kind}", message=message)


def allowed_schemas(config: dict, constraints: dict) -> list[str]:
    schemas = config.get("schemas") or []
    narrowed = constraints.get("schemas")
    if narrowed is None:
        return schemas
    wanted = {str(s).lower() for s in narrowed}
    return [s for s in schemas if s.lower() in wanted]


def _definition(op: Operation) -> dict:
    return op.sql or ({"type": op.operation} if op.operation in BUILTINS else {})


def operation_check(access: Access, capability: Capability, op: Operation, constraints: dict) -> None:
    definition = _definition(op)
    if definition.get("type") == "run_query" and not access.can("use", "feature", FREE_QUERY_FEATURE):
        raise CapabilityError("denied", f"feature {FREE_QUERY_FEATURE}")
    if definition.get("type") in ROUTINES:
        schemas = {s.lower() for s in allowed_schemas(capability.config, constraints)}
        if definition.get("schema", "").lower() not in schemas:
            raise CapabilityError("denied", "routine schema not allowed")


gateway.register_operation_check(KIND, operation_check)


def _mask(sets: list[dict], config: dict, access: Access | None) -> list[str]:
    masked = {c.lower() for c in config.get("masked_columns") or []}
    if not masked or (access is not None and access.can("use", "feature", UNMASKED_FEATURE)):
        return []
    hidden = set()
    for result in sets:
        positions = [i for i, c in enumerate(result["columns"]) if str(c).lower() in masked]
        for i in positions:
            hidden.add(result["columns"][i])
            for row in result["rows"]:
                if row[i] is not None:
                    row[i] = MASK
    return sorted(hidden)


def _statement(definition: dict, args: dict, config: dict, schemas: list[str], max_rows: int):
    """(statement, params, is_procedure, checked_sql) for one call, in the capability's dialect."""
    kind, pg = definition.get("type"), dialect_of(config) == "postgres"
    dialect = sqlglot_dialect(config)
    if kind == "list_tables":
        wanted = [s for s in schemas if not args.get("schema") or s.lower() == args["schema"].lower()]
        if not wanted:
            raise CapabilityError("denied", "schema", message="No tienes acceso a ese esquema.")
        if pg:
            return PG_LIST_TABLES, [wanted], False, False
        placeholders, params = _in_list(wanted)
        return LIST_TABLES.format(schemas=placeholders), params, False, False
    if kind == "describe_table":
        if args["schema"].lower() not in {s.lower() for s in schemas}:
            raise CapabilityError("denied", "schema", message="No tienes acceso a ese esquema.")
        if pg:
            return PG_DESCRIBE_TABLE, [args["schema"], args["table"]], False, False
        return DESCRIBE_TABLE, {"schema": args["schema"], "table": args["table"]}, False, False
    if kind == "run_query":
        try:
            sql, _ = guard.check(args["sql"], schemas, config.get("database"), max_rows, dialect=dialect)
        except guard.Refused as e:
            raise CapabilityError("bad_arguments", "sql refused", message=f"Consulta rechazada: {e}") from None
        return sql, None, False, True
    if kind == "query":
        params = definition.get("params") or {}
        try:  # checked again: the allowed schemas may have narrowed since it was saved
            sql, _ = guard.check(definition["text"], schemas, config.get("database"), max_rows,
                                 parameters=list(params), dialect=dialect)
        except guard.Refused as e:
            raise CapabilityError("denied", "saved query", message=f"La consulta guardada ya no es válida: {e}") from None
        if pg:
            sql, order = guard.numbered(sql)
            return sql, [args.get(n) for n in order] or None, False, True
        if not params:
            return sql, None, False, True
        declarations = "".join(f"DECLARE @{guard.identifier(n)} {t} = %({n})s; " for n, t in params.items())
        return declarations + sql.replace("%", "%%"), {n: args.get(n) for n in params}, False, True
    if kind == "procedure":
        given = [p["name"] for p in definition.get("params") or [] if p["name"] in args]
        assignments = ", ".join(f"@{guard.identifier(n)} = %({n})s" for n in given)
        statement = f"EXEC {guard.quoted(definition['schema'], definition['name'])} {assignments}".rstrip()
        return statement, {n: args[n] for n in given} or None, True, False
    if kind == "function":
        given = [p["name"] for p in definition.get("params") or [] if p["name"] in args]
        assignments = ", ".join(f"{guard.pg_quoted(n)} => ${i + 1}" for i, n in enumerate(given))
        statement = (f"SELECT * FROM {guard.pg_quoted(definition['schema'], definition['name'])}({assignments}) "
                     f"LIMIT {int(max_rows) + 1}")
        return statement, [args[n] for n in given] or None, False, False
    raise CapabilityError("not_available", f"sql: unknown operation type {kind!r}")


def _notes(config: dict, schema: str, table: str) -> dict:
    prefix = f"{schema}.{table}".lower()
    found = {}
    for key, text in (config.get("notes") or {}).items():
        lowered = key.lower()
        if lowered == prefix:
            found["table"] = text
        elif lowered.startswith(prefix + "."):
            found.setdefault("columns", {})[key.split(".")[-1]] = text
    return found


def _disable_procedure(capability: Capability, op: Operation) -> None:
    from rbac import audit

    capability_registry.update_operation(capability.id, op.operation, {"enabled": False, "read_only": False},
                                         "system")
    audit.record({"sub": "system"}, "operation.update", "capability", capability.key,
                 details={"operation": op.operation, "changes": {"enabled": False, "read_only": False},
                          "reason": "ended_transaction"})
    log.warning("SQL procedure %s.%s ended the safety transaction: disabled", capability.key, op.operation)


async def run(capability: Capability, op: Operation, args: dict, ctx) -> dict:
    config = SQLConfig.model_validate(capability.config).model_dump()
    definition = _definition(op)
    schemas = allowed_schemas(config, ctx.constraints)
    max_rows = min(config["max_rows"], int(ctx.limits.get("max_rows") or config["max_rows"]))
    statement, params, procedure, checked = _statement(definition, args, config, schemas, max_rows)
    s = settings(config, await asyncio.to_thread(ctx.secret, None))
    work = functools.partial(_run, config, s, statement, params, max_rows, procedure, checked)
    try:
        sets = await asyncio.to_thread(work)
    except SqlError as e:
        if e.kind == "ended_transaction":
            await asyncio.to_thread(_disable_procedure, capability, op)
        raise _error(e, capability.name, op.operation, config) from None
    out: dict = {"database": capability.name, "operation": op.operation}
    if definition.get("type") == "list_tables":
        out["tables"] = [{"schema": r[0], "name": r[1], "type": "vista" if "VIEW" in str(r[2]) else "tabla"}
                         for r in _rows(sets)]
        return out
    if definition.get("type") == "describe_table":
        rows = _rows(sets)
        if not rows:
            raise CapabilityError("bad_arguments", "unknown table", message="Esa tabla o vista no existe o no se "
                                                                           "puede consultar.")
        notes = _notes(config, args["schema"], args["table"])
        out["table"] = f"{args['schema']}.{args['table']}"
        if notes.get("table"):
            out["note"] = notes["table"]
        out["columns"] = [{"name": r[0], "type": r[1] + (f"({r[2]})" if r[2] and r[2] > 0 else ""),
                           "nullable": r[3] == "YES",
                           **({"description": (notes.get("columns") or {}).get(r[0]) or r[4]}
                              if (notes.get("columns") or {}).get(r[0]) or r[4] else {})}
                          for r in rows]
        masked = {c.lower() for c in config.get("masked_columns") or []}
        if any(c["name"].lower() in masked for c in out["columns"]):
            out["masked_columns"] = [c["name"] for c in out["columns"] if c["name"].lower() in masked]
        return out
    hidden = _mask(sets, config, ctx.access)
    out["result_sets"] = sets
    if hidden:
        out["masked_columns"] = hidden
    if any(r["truncated"] for r in sets):
        out["note"] = f"Resultado recortado a {max_rows} filas por conjunto: filtra o agrupa más para verlo completo."
    return out


gateway.register_executor(KIND, run)


TEST_MAX_ROWS = 20  # a test run shows a sample: the admin checks the query works, not the data
TESTABLE = ("query", *ROUTINES)


class TrialRefused(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message, self.status = message, status


async def test_operation(access: Access, capability_row: dict, operation: str, args, max_rows: int = TEST_MAX_ROWS,
                         ) -> dict:
    """Runs a saved query or a routine from the admin panel before it is enabled (enabled or not, granted or
    not), with the admin's arguments, on at most `max_rows` rows per result set, in the same always-rolled-back
    transaction as a real call. Masked columns stay masked unless the admin has the unmasking feature.
    Raises TrialRefused (unknown operation, one that isn't a saved query or routine, no connection); a
    failure of the query itself comes back as {"ok": false, "error": {...}}."""
    row = capability_registry.get_operation(capability_row["id"], operation)
    if row is None:
        raise TrialRefused("Operación no encontrada.", 404)
    op = capability_registry._operation(row)
    definition = _definition(op)
    if definition.get("type") not in TESTABLE:
        raise TrialRefused("Solo se prueban las consultas guardadas y los procedimientos o funciones.")
    if definition.get("type") in ROUTINES and definition.get("schema", "").lower() not in \
            {sch.lower() for sch in capability_row["config"].get("schemas") or []}:
        raise TrialRefused("El esquema de esta rutina ya no está entre los permitidos.", 409)
    connections = [c for c in capability_registry.list_connections(capability_row["id"]) if c["status"] != "disabled"]
    if len(connections) != 1:
        raise TrialRefused("La base de datos necesita una (y solo una) conexión activa.", 409)
    capability = capability_registry._capability(capability_row, (op,))
    config = SQLConfig.model_validate(capability.config).model_dump()
    rows = max(1, min(int(max_rows), TEST_MAX_ROWS, config["max_rows"]))
    connection_id = connections[0]["id"]
    ctx = _TrialContext(access=access, constraints={}, limits={"max_rows": rows},
                       secret=lambda _name: capability_registry.read_secret(connection_id))
    started = asyncio.get_running_loop().time()
    output, error = None, None
    try:
        gateway.validate_args(op, args)
        output = await asyncio.wait_for(run(capability, op, args, ctx), config["timeout_seconds"] + 5)
    except asyncio.TimeoutError:
        error = CapabilityError("timeout", f"after {config['timeout_seconds']}s")
    except CapabilityError as e:
        error = e
    return {"ok": error is None, "operation": operation, "max_rows": rows, "output": output,
            "error": None if error is None else {"code": error.code, "message": error.message},
            # A routine that ended the safety transaction was disabled and lost its read-only mark (run)
            "disabled": bool(error is not None and error.code == "not_read_only"),
            "duration_ms": int((asyncio.get_running_loop().time() - started) * 1000)}


@dataclass(frozen=True)
class _TrialContext:
    """The part of a ToolContext that run() reads."""
    access: Access
    constraints: dict
    limits: dict
    secret: object
