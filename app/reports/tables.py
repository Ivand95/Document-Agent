"""Tables read from tool outputs (JSON), so the rows in a report file are the tool's own data.

A table is named by a path to a list of objects in the output:
  "campaigns"              output["campaigns"]
  "accounts[].campaigns"   the campaigns of every account; each row also gets the account's plain fields
  ""                       the output itself, when it is a list of objects
A segment ending in [] walks every item of that list; the plain fields of those items are copied into each
row (as "<segment>.<field>" when the row has a field of the same name). Nested objects in a row become
"parent.child" columns; lists of plain values are joined; lists of objects are left out (they are tables of
their own, with a longer path).
"""
import json
from dataclasses import dataclass

MAX_ROWS = 10_000
MAX_COLUMNS = 60
MAX_DEPTH = 5
MAX_CANDIDATES = 12
MAX_JOINED_CHARS = 500


@dataclass
class Extracted:
    columns: list[str]
    rows: list[dict]
    total_rows: int  # before MAX_ROWS


def parse(text: str):
    """The output as JSON, or None when it is not JSON (plain text, or cut at the full-output limit)."""
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def _scalar(value) -> bool:
    return value is None or isinstance(value, (str, int, float, bool))


def _flatten(item: dict, prefix: str = "", depth: int = 0) -> dict:
    out = {}
    for key, value in item.items():
        name = f"{prefix}{key}"
        if _scalar(value):
            out[name] = value
        elif isinstance(value, dict) and depth < 2:
            out.update(_flatten(value, f"{name}.", depth + 1))
        elif isinstance(value, list) and all(_scalar(v) for v in value):
            joined = ", ".join("" if v is None else str(v) for v in value)
            out[name] = joined[:MAX_JOINED_CHARS]
    return out


def _rows_of(node) -> bool:
    return isinstance(node, list) and bool(node) and all(isinstance(i, dict) for i in node)


def _walk(node, segments: list[str], context: dict, out: list[dict], seen: list[int]):
    """context: field -> (segment it came from, value), from the list items walked so far."""
    if not segments:
        if isinstance(node, list):
            for item in node:
                if isinstance(item, dict):
                    seen[0] += 1
                    if len(out) < MAX_ROWS:
                        row = _flatten(item)
                        parents = {(f"{label}.{k}" if k in row else k): v for k, (label, v) in context.items()}
                        out.append({**parents, **row})
        return
    segment, rest = segments[0], segments[1:]
    many = segment.endswith("[]")
    key = segment[:-2] if many else segment
    if key:
        if not isinstance(node, dict):
            return
        node = node.get(key)
    if not many:
        _walk(node, rest, context, out, seen)
        return
    if not isinstance(node, list):
        return
    label = key or "item"
    for item in node:
        if isinstance(item, dict):
            merged = dict(context)
            for k, v in item.items():
                if _scalar(v):
                    merged[f"{label}.{k}" if k in merged else k] = (label, v)
            _walk(item, rest, merged, out, seen)


def extract(data, path: str) -> Extracted | None:
    """The rows at `path`, or None when the path finds no list of objects."""
    segments = path.strip().split(".") if path and path.strip() else []
    if any(not s.removesuffix("[]") and s != "[]" for s in segments):
        return None
    rows: list[dict] = []
    seen = [0]
    _walk(data, segments, {}, rows, seen)
    if not rows:
        return None
    columns: list[str] = []
    for row in rows:
        for key in row:
            if key not in columns:
                columns.append(key)
    return Extracted(columns[:MAX_COLUMNS], rows, seen[0])


def candidates(data) -> list[tuple[str, int, list[str]]]:
    """(path, rows, first columns) of the tables in an output: shown to the model with its preview."""
    found: list[tuple[str, int, list[str]]] = []

    def visit(node, path: str, depth: int):
        if depth > MAX_DEPTH or len(found) >= MAX_CANDIDATES:
            return
        if isinstance(node, dict):
            for key, value in node.items():
                if isinstance(key, str) and "." not in key and not key.endswith("[]"):
                    visit(value, f"{path}.{key}" if path else key, depth + 1)
        elif _rows_of(node):
            sample = _flatten(node[0])
            found.append((path, len(node), list(sample)[:8]))
            for key in node[0]:
                if isinstance(node[0][key], (list, dict)):
                    visit(node[0][key], f"{path}[].{key}", depth + 1)

    visit(data, "", 0)
    return found


def describe(text: str, max_chars: int = 600) -> str:
    """One line per table of an output, for the model ("" when it has none)."""
    data = parse(text)
    if data is None:
        return ""
    parts = []
    for path, count, columns in candidates(data):
        more = ", …" if len(columns) >= 8 else ""
        rows = f"{count}+ filas" if "[]" in path else f"{count} filas"  # a nested path: rows of the first item
        parts.append(f"{(path or '(salida completa)')!r}: {rows} ({', '.join(columns)}{more})")
    text = "; ".join(parts)
    return text if len(text) <= max_chars else text[:max_chars] + "…"
