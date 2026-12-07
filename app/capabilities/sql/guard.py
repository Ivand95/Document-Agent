"""SQL guard (WP9 MSSQL, WP10 PostgreSQL): only one read-only SELECT on the allowed schemas reaches the database.

The text is parsed with sqlglot (dialect `tsql` or `postgres`) and refused unless it is exactly one SELECT
(a WITH, a UNION/INTERSECT/EXCEPT of SELECTs included) with no INTO, no data or schema changes, no EXEC or
COPY, no row locks (FOR UPDATE), and none of the functions that reach outside the database, run SQL
from a string or change the session (SQL Server: OPENROWSET, OPENQUERY, xp_/sp_...; PostgreSQL:
pg_read_file, dblink, lo_*, query_to_xml, set_config, pg_sleep...), and every table it reads is in an
allowed schema of the capability's own database (no other database, no linked server). What runs is the
SQL sqlglot writes back from the checked tree, not the original text: what was checked is what runs
(comments are dropped on the way). Saved queries name their parameters as @name (SQL Server) or :name
(PostgreSQL, sent as $1, $2... by `numbered`).

The guard is one layer. The others: a database login that can only read the allowed schemas (and run
the allowed procedures), a transaction that is always rolled back, and the row and time limits.
"""
import re

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

DIALECT = "tsql"
DIALECTS = {"mssql": "tsql", "postgres": "postgres"}
NAMES = {"tsql": "SQL Server", "postgres": "PostgreSQL"}
MAX_SQL_CHARS = 20_000
DEFAULT_SCHEMAS = {"tsql": "dbo", "postgres": "public"}
DEFAULT_SCHEMA = DEFAULT_SCHEMAS["tsql"]
IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")
# Functions that read outside the database, run SQL from a string, wait, lock or change the session:
# refused wherever they appear
BLOCKED_FUNCTIONS = {
    "tsql": re.compile(r"^(open(rowset|query|datasource|xml)|xp_.*|sp_.*|fn_get_audit_file|fn_dblog)$", re.I),
    "postgres": re.compile(
        r"^(pg_read_(binary_)?file|pg_ls_.*|pg_stat_file|lo_.*|dblink.*|(query|cursor|table|schema|database)_to_xml.*"
        r"|ts_stat|set_config|pg_sleep.*|pg_(terminate|cancel)_backend|pg_reload_conf|pg_rotate_logfile"
        r"|pg_(try_)?advisory.*|pg_notify|pg_logical_.*|pg_replication_.*|pg_create_.*|pg_drop_.*|pg_switch_wal"
        r"|pg_promote|pg_backup_.*|pg_import_system_collations|pg_file_.*|pg_catalog\..*"
        r"|current_setting|nextval|setval)$", re.I),
}
# Tables an unqualified (or default-schema) name can reach although they are system catalogs (WP16):
# PostgreSQL searches pg_catalog before the search_path, so `pg_shadow` is pg_catalog.pg_shadow; SQL Server
# resolves its compatibility views (sysobjects, syscomments: procedure source...) without `sys.`.
SYSTEM_TABLES = {
    "postgres": re.compile(r"^pg_", re.I),
    "tsql": re.compile(
        r"^sys(objects|columns|comments|users|logins|databases|processes|indexes|indexkeys|depends|types"
        r"|filegroups|files|foreignkeys|fulltextcatalogs|members|messages|permissions|protects|references"
        r"|configures|curconfigs|lockinfo|oledbusers|remotelogins|servers|cacheobjects|charsets|constraints"
        r"|altfiles|devices|language|languages|perfinfo|login|xlogins|xusers|sql_logins|lock)$", re.I),
}
# SQL Server table hints that don't take locks; any other (UPDLOCK, XLOCK, TABLOCKX, HOLDLOCK...) is refused
READ_HINTS = {"NOLOCK", "READUNCOMMITTED", "NOWAIT", "READPAST"}
WRITES = (exp.Insert, exp.Update, exp.Delete, exp.Merge, exp.Create, exp.Drop, exp.Alter, exp.TruncateTable,
          exp.Into, exp.Command, exp.Execute, exp.Set, exp.Use, exp.Transaction, exp.Commit, exp.Rollback, exp.Grant,
          exp.Copy, exp.Lock)
READS = (exp.Select, exp.Union, exp.Intersect, exp.Except)


class Refused(ValueError):
    """The SQL is not a single read-only SELECT on the allowed schemas (the message says why, in Spanish)."""


def _lower(values) -> set[str]:
    return {str(v).lower() for v in values or ()}


def _cte_names(tree: exp.Expression) -> set[str]:
    return {cte.alias_or_name.lower() for cte in tree.find_all(exp.CTE)}


def _check_tables(tree: exp.Expression, schemas: set[str], database: str | None, dialect: str = DIALECT) -> list[str]:
    ctes, tables, default = _cte_names(tree), [], DEFAULT_SCHEMAS[dialect]
    for table in tree.find_all(exp.Table):
        if not isinstance(table.this, exp.Identifier):
            # A built-in set function (generate_series...) is fine; any other one must be of an allowed schema
            if isinstance(table.this, exp.Func) and not isinstance(table.this, exp.Anonymous) and not table.db:
                continue
            if not table.db or table.db.lower() not in schemas:
                raise Refused("Solo se leen tablas, vistas y funciones de los esquemas permitidos.")
            tables.append(f"{table.db.lower()}.{table.this.name.lower()}")
            continue
        name = table.name
        if not table.db and not table.catalog and name.lower() in ctes:
            continue
        if name.startswith("#") or table.this.args.get("temporary") or table.this.args.get("global_"):
            raise Refused("No se usan tablas temporales.")
        if SYSTEM_TABLES[dialect].match(name):
            raise Refused(f"No se consultan las tablas del sistema ({name}).")
        if table.catalog and (database is None or table.catalog.lower() != database.lower()):
            raise Refused("Solo se consulta la base de datos de esta conexión (sin otras bases ni servidores "
                          "vinculados).")
        schema = (table.db or default).lower()
        if schema not in schemas:
            raise Refused(f"El esquema {table.db or default} no está permitido. Esquemas permitidos: "
                          f"{', '.join(sorted(schemas))}.")
        tables.append(f"{schema}.{name.lower()}")
    return tables


def _check_parameter(node: exp.Expression, parameters: set[str], dialect: str) -> None:
    if dialect == "tsql" and isinstance(node, (exp.Parameter, exp.SessionParameter)):
        name = node.name.lstrip("@").lower()
        if node.sql(dialect).startswith("@@") or name not in parameters:
            raise Refused(f"Variable no permitida: {node.sql(dialect)}.")
    elif isinstance(node, exp.Placeholder):
        if dialect == "tsql" or not node.name or node.name.lower() not in parameters:
            raise Refused(f"Parámetro no permitido: {node.sql(dialect)}.")
    elif dialect == "postgres" and isinstance(node, (exp.Parameter, exp.SessionParameter)):
        raise Refused(f"Parámetro no permitido: {node.sql(dialect)}.")


def _check_function(node: exp.Expression, schemas: set[str], dialect: str) -> None:
    blocked = BLOCKED_FUNCTIONS[dialect]
    if isinstance(node, exp.Anonymous) and blocked.match(str(node.name)):
        raise Refused(f"La función {node.name} no está permitida.")
    # schema.function(...): only functions of an allowed schema
    if isinstance(node, exp.Dot) and isinstance(node.expression, exp.Anonymous):
        schema = node.this.name if isinstance(node.this, (exp.Column, exp.Identifier)) else node.this.sql(dialect)
        if blocked.match(str(node.expression.name)) or schema.lower() not in schemas:
            raise Refused(f"La función {node.sql(dialect)[:80]} no está permitida.")


def check(sql: str, schemas, database: str | None = None, max_rows: int | None = None,
          parameters=(), dialect: str = DIALECT) -> tuple[str, list[str]]:
    """(the SQL to run, the tables it reads). Raises Refused.

    schemas: the allowed schemas; database: the connection's database (a three-part name must use it);
    max_rows: adds TOP/LIMIT to the outer query when it has none (or a larger one); parameters: the names
    the query may use (saved queries: @name in SQL Server, :name in PostgreSQL), any other is refused;
    dialect: "tsql" or "postgres"."""
    if not isinstance(sql, str) or not sql.strip():
        raise Refused("La consulta está vacía.")
    if len(sql) > MAX_SQL_CHARS:
        raise Refused(f"La consulta supera {MAX_SQL_CHARS} caracteres.")
    try:
        statements = [s for s in sqlglot.parse(sql, read=dialect) if s is not None]
    except SqlglotError:
        raise Refused(f"No se pudo interpretar la consulta como SQL de {NAMES[dialect]}.") from None
    if len(statements) != 1:
        raise Refused("Envía una sola consulta SELECT.")
    tree = statements[0]
    if not isinstance(tree, READS):
        raise Refused("Solo se permiten consultas SELECT.")
    allowed, names = _lower(schemas), _lower(parameters)
    for node in tree.walk():
        if isinstance(node, WRITES):
            raise Refused("La consulta solo puede leer: sin INTO, EXEC, COPY, bloqueos ni cambios de datos o de "
                          "estructura.")
        if isinstance(node, exp.WithTableHint):
            hints = {h.sql(dialect).upper() for h in node.expressions}
            if hints - READ_HINTS:
                raise Refused("Solo se permiten las sugerencias de tabla que no bloquean (NOLOCK, READUNCOMMITTED).")
        if isinstance(node, exp.QueryOption):
            raise Refused("No se permiten opciones de consulta (OPTION ...).")
        _check_function(node, allowed, dialect)
        _check_parameter(node, names, dialect)
    tables = _check_tables(tree, allowed, database, dialect)
    if max_rows:
        limit = tree.args.get("limit")
        current = limit.expression if isinstance(limit, exp.Limit) else None
        if not (isinstance(current, exp.Literal) and current.is_int and int(current.this) <= max_rows):
            tree = tree.limit(max_rows)
    return tree.sql(dialect=dialect, comments=False, normalize_functions=False), sorted(set(tables))


def numbered(sql: str) -> tuple[str, list[str]]:
    """A checked PostgreSQL query with its :name parameters as $1, $2... (server-side binding, so values
    never become SQL text), and the names in that order."""
    tree = sqlglot.parse_one(sql, read="postgres")
    names: list[str] = []

    def replace(node):
        if isinstance(node, exp.Placeholder) and node.name:
            if node.name not in names:
                names.append(node.name)
            return exp.Parameter(this=exp.Literal.number(names.index(node.name) + 1))
        return node

    return tree.transform(replace).sql(dialect="postgres", comments=False, normalize_functions=False), names


def identifier(value: str, what: str = "identificador") -> str:
    """A plain SQL Server name (schema, procedure, parameter), safe to put in brackets."""
    if not isinstance(value, str) or not IDENTIFIER.match(value):
        raise ValueError(f"{what} no válido: {value!r}")
    return value


def quoted(schema: str, name: str) -> str:
    return f"[{identifier(schema, 'esquema')}].[{identifier(name, 'nombre')}]"


def pg_quoted(*names: str) -> str:
    return ".".join(f'"{identifier(n)}"' for n in names)
