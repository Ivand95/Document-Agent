"""What the SQL drivers share (capabilities/sql/mssql.py, postgres.py): settings, errors, result sets."""
import datetime as dt
import decimal
import ipaddress
import uuid
from dataclasses import dataclass

MAX_RESULT_SETS = 10
MAX_CELL_CHARS = 2_000


class SqlError(Exception):
    """kind: login (connection or credentials), timeout, database (the server refused the statement),
    ended_transaction (the statement ended the safety transaction)."""

    def __init__(self, kind: str, message: str = ""):
        super().__init__(message or kind)
        self.kind = kind
        self.message = message


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    database: str
    user: str
    password: str
    timeout_seconds: int = 30
    login_timeout_seconds: int = 10
    encryption: str = "require"
    read_only_intent: bool = False
    isolation: str = "read_uncommitted"
    lock_timeout_ms: int = 5000
    dialect: str = "mssql"


def value(cell):
    """A cell as JSON: dates as ISO text, decimals as numbers (as text past 15 digits), binary left out."""
    if cell is None or isinstance(cell, (bool, int, str)):
        return cell[:MAX_CELL_CHARS] if isinstance(cell, str) else cell
    if isinstance(cell, float):
        return cell
    if isinstance(cell, decimal.Decimal):
        if not cell.is_finite():
            return str(cell)
        if cell == cell.to_integral_value() and abs(cell) < 10**15:
            return int(cell)
        return float(cell) if abs(cell) < 10**15 else str(cell)
    if isinstance(cell, (dt.datetime, dt.date, dt.time)):
        return cell.isoformat()
    if isinstance(cell, (uuid.UUID, dt.timedelta, ipaddress.IPv4Address, ipaddress.IPv6Address,
                         ipaddress.IPv4Network, ipaddress.IPv6Network)):
        return str(cell)
    if isinstance(cell, (bytes, bytearray, memoryview)):
        return f"<binario, {len(bytes(cell))} bytes>"
    if isinstance(cell, (list, tuple)):
        return [value(c) for c in cell][:1000]
    if isinstance(cell, dict):  # json / jsonb
        text = str(cell)
        return cell if len(text) <= MAX_CELL_CHARS else text[:MAX_CELL_CHARS]
    return str(cell)[:MAX_CELL_CHARS]


def result_sets(cursor, max_rows: int) -> list[dict]:
    """Every result set of the cursor (at most MAX_RESULT_SETS), each cut at max_rows."""
    sets = []
    while True:
        if cursor.description:
            columns = [c[0] or f"columna_{i + 1}" for i, c in enumerate(cursor.description)]
            rows = cursor.fetchmany(max_rows + 1)
            truncated = len(rows) > max_rows
            rows = [[value(c) for c in row] for row in rows[:max_rows]]
            sets.append({"columns": columns, "rows": rows, "rows_returned": len(rows), "truncated": truncated})
            if len(sets) >= MAX_RESULT_SETS:
                break
        if not cursor.nextset():
            break
    return sets
