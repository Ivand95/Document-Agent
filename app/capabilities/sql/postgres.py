"""PostgreSQL access through psycopg 3 (WP10): one connection per call, in a READ ONLY transaction.

Every call: SET TRANSACTION ISOLATION LEVEL ... READ ONLY as the transaction's first statement, then
SET LOCAL statement_timeout and lock_timeout (and, for SQL the app checked, search_path = public), the
statement, its result set, and ROLLBACK. Unlike SQL Server, PostgreSQL itself refuses any write in a
read-only transaction, functions included, and a function can't switch it to read-write: the rollback
and the login's own privileges are extra layers. Parameters go as $1, $2... with server-side binding
(RawCursor), so values never become SQL text.
"""
from capabilities.sql.common import Settings, SqlError, result_sets

ISOLATION = {"read_uncommitted": "READ COMMITTED", "read_committed": "READ COMMITTED", "snapshot": "REPEATABLE READ"}
SSL_MODES = {"off": "disable", "request": "prefer", "require": "require", "verify_full": "verify-full"}
APP_NAME = "coop-agent"


def _driver():
    import psycopg

    return psycopg


def _message(error: Exception) -> str:
    diag = getattr(error, "diag", None)
    text = getattr(diag, "message_primary", None)
    if not text:
        lines = str(error).splitlines()
        text = lines[0] if lines else type(error).__name__
    return " ".join(str(text).split())[:400]


def connect(settings: Settings):
    driver = _driver()
    kwargs = {"host": settings.host, "port": settings.port, "dbname": settings.database, "user": settings.user,
              "password": settings.password, "sslmode": SSL_MODES[settings.encryption],
              "connect_timeout": settings.login_timeout_seconds, "application_name": APP_NAME, "autocommit": False}
    if settings.read_only_intent:
        kwargs["target_session_attrs"] = "read-only"  # a standby (or any server in read-only mode)
    try:
        return driver.connect(**kwargs)
    except Exception as e:
        raise SqlError("login", _message(e)) from None


def run(settings: Settings, statement: str, params: list | None = None, max_rows: int = 5000,
        procedure: bool = False, checked_sql: bool = False) -> list[dict]:
    """The result set of one statement ($1, $2... parameters), in a read-only transaction that is rolled
    back. checked_sql: SQL the guard checked, whose unqualified names it read as public. Raises SqlError."""
    driver = _driver()
    connection = connect(settings)
    try:
        cursor = driver.RawCursor(connection)
        try:
            cursor.execute(f"SET TRANSACTION ISOLATION LEVEL {ISOLATION[settings.isolation]} READ ONLY")
            cursor.execute(f"SET LOCAL statement_timeout = {int(settings.timeout_seconds) * 1000}")
            cursor.execute(f"SET LOCAL lock_timeout = {int(settings.lock_timeout_ms)}")
            if checked_sql:
                cursor.execute("SET LOCAL search_path = public")
            cursor.execute(statement, params or None)
            return result_sets(cursor, max_rows)
        except driver.errors.QueryCanceled as e:
            raise SqlError("timeout", _message(e)) from None
        except driver.Error as e:
            raise SqlError("database", _message(e)) from None
    finally:
        try:
            connection.rollback()
        except Exception:
            pass
        try:
            connection.close()
        except Exception:
            pass
