"""SQL Server access through pymssql (WP9): one connection per call, and nothing it does is ever kept.

Every batch runs in a transaction that is always rolled back: SET NOCOUNT, XACT_ABORT, LOCK_TIMEOUT and the
isolation level, then BEGIN TRANSACTION, the statement, the result sets, and ROLLBACK. A procedure that
commits or rolls back that transaction itself is caught afterwards (@@TRANCOUNT is 0) and reported as
`ended_transaction`: whatever it wrote may already be committed, so the caller disables it. The rollback is
a second line: the first is a database login that can only read (and run the allowed procedures).
"""
from capabilities.sql.common import MAX_RESULT_SETS, Settings, SqlError, result_sets, value  # noqa: F401

ISOLATION = {"read_uncommitted": "READ UNCOMMITTED", "read_committed": "READ COMMITTED", "snapshot": "SNAPSHOT"}
APP_NAME = "coop-agent"


def _driver():
    import pymssql  # imported on first use: only deployments with a SQL capability need it

    return pymssql


def connect(settings: Settings):
    driver = _driver()
    try:
        return driver.connect(
            server=settings.host, port=str(settings.port), user=settings.user, password=settings.password,
            database=settings.database, timeout=settings.timeout_seconds,
            login_timeout=settings.login_timeout_seconds, appname=APP_NAME, encryption=settings.encryption,
            read_only=settings.read_only_intent, autocommit=True)
    except Exception as e:
        raise SqlError("login", _message(e)) from None


def _message(error: Exception) -> str:
    """SQL Server's own message (never the credentials: pymssql doesn't put them in its errors)."""
    args = getattr(error, "args", ()) or ()
    first = args[0] if args else error
    if isinstance(first, tuple) and len(first) > 1:
        first = first[1]
    if isinstance(first, bytes):
        first = first.decode("utf-8", "replace")
    text = " ".join(str(first).split())
    return text[:400]


def run(settings: Settings, statement: str, params: dict | None = None, max_rows: int = 5000,
        procedure: bool = False) -> list[dict]:
    """The result sets of one statement, run inside a transaction that is rolled back. Raises SqlError."""
    isolation = ISOLATION[settings.isolation]
    connection = connect(settings)
    try:
        cursor = connection.cursor()
        try:
            cursor.execute(f"SET NOCOUNT ON; SET XACT_ABORT ON; SET LOCK_TIMEOUT {int(settings.lock_timeout_ms)}; "
                           f"SET TRANSACTION ISOLATION LEVEL {isolation}; BEGIN TRANSACTION;")
            cursor.execute(statement, params or None)
            sets = result_sets(cursor, max_rows)
            cursor.execute("SELECT @@TRANCOUNT")
            open_transactions = (cursor.fetchone() or (0,))[0]
        except SqlError:
            raise
        except Exception as e:
            message = _message(e)
            kind = "timeout" if "timeout" in message.lower() or "timed out" in message.lower() else "database"
            raise SqlError(kind, message) from None
        if procedure and not open_transactions:
            raise SqlError("ended_transaction", "El procedimiento confirmó o deshizo la transacción por su cuenta.")
        return sets
    finally:
        try:
            connection.cursor().execute("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION")
        except Exception:
            pass
        try:
            connection.close()  # closing also rolls back anything still open
        except Exception:
            pass
