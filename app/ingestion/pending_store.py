"""The batch-ingestion queue: files found in the source that are not indexed yet (table ingestion_pending).
A file that fails MAX_FILE_FAILURES times is blocked until an admin resets it."""
from datetime import datetime, timezone

from core.config import SUPABASE_SCHEMA, global_supabase_client

TABLE = "ingestion_pending"
BATCH_SIZE = 5
MAX_FILE_FAILURES = 3
CHUNK = 500  # rows per request body (upsert)
IN_FILTER_CHUNK = 50  # values per in_() filter: they travel in the URL, which gateways cap at ~8-16 KB
_PAGE = 1000  # PostgREST's default row cap per request
_COLUMNS = "path,item_id,folder,name,remote_modified,failures,last_error"


def _table():
    return global_supabase_client.schema(SUPABASE_SCHEMA).table(TABLE)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _chunks(items, size=None):
    items, size = list(items), size or CHUNK
    for i in range(0, len(items), size):
        yield items[i:i + size]


def _with_blocked(r: dict) -> dict:
    return {**r, "blocked": (r.get("failures") or 0) >= MAX_FILE_FAILURES}


def _existing_paths(kind: str) -> set:
    paths, start = set(), 0
    while True:
        page = (_table().select("path").eq("kind", kind).order("path")
                .range(start, start + _PAGE - 1).execute().data)
        paths.update(r["path"] for r in page)
        if len(page) < _PAGE:
            return paths
        start += _PAGE


def replace_pending(kind: str, rows: list[dict]) -> None:
    """Makes the queue of `kind` equal to `rows`, keeping the failure counters of paths already queued."""
    now = _now()
    rows = list({r["path"]: r for r in rows}.values())  # one row per path: a duplicate breaks the upsert
    payload = [{"kind": kind, "path": r["path"], "item_id": r["item_id"], "folder": r["folder"],
                "name": r["name"], "remote_modified": r["remote_modified"], "updated_at": now} for r in rows]
    for chunk in _chunks(payload):
        # default_to_null=False: the columns not sent (failures, last_error) keep their stored values
        _table().upsert(chunk, on_conflict="kind,path", default_to_null=False).execute()
    gone = _existing_paths(kind) - {r["path"] for r in rows}
    for chunk in _chunks(sorted(gone), IN_FILTER_CHUNK):
        _table().delete().eq("kind", kind).in_("path", chunk).execute()


def folder_summary(kind: str) -> list[dict]:
    data = global_supabase_client.schema(SUPABASE_SCHEMA).rpc(
        "ingestion_pending_summary", {"kind": kind}).execute().data or []
    return sorted(({"folder": r["folder"], "pending": r["pending"], "blocked": r["blocked"]} for r in data),
                  key=lambda r: r["folder"])


def list_files(kind: str, folder: str | None = None, offset: int = 0, limit: int = 50, query: str | None = None) -> dict:
    """Pending files of a kind, all folders unless `folder` is given, in the order the next batch takes them."""
    q = _table().select(_COLUMNS, count="exact").eq("kind", kind)
    if folder is not None:
        q = q.eq("folder", folder)
    if query:
        q = q.ilike("name", f"*{query}*")
    res = q.order("folder").order("name").order("path").range(offset, offset + limit - 1).execute()
    return {"total": res.count or 0, "items": [_with_blocked(r) for r in res.data]}


def get_files(kind: str, paths: list[str]) -> list[dict]:
    found = {}
    for chunk in _chunks(paths, IN_FILTER_CHUNK):
        for r in _table().select(_COLUMNS).eq("kind", kind).in_("path", chunk).execute().data:
            found[r["path"]] = r
    return [_with_blocked(found[p]) for p in paths if p in found]


def next_batch(kind: str, size: int = BATCH_SIZE, exclude: set[str] = frozenset()) -> list[dict]:
    res = (_table().select(_COLUMNS).eq("kind", kind).lt("failures", MAX_FILE_FAILURES)
           .order("folder").order("name").order("path").limit(size + len(exclude)).execute())
    return [_with_blocked(r) for r in res.data if r["path"] not in exclude][:size]


def record_failure(kind: str, path: str, error: str) -> int:
    rows = _table().select("failures").eq("kind", kind).eq("path", path).execute().data
    failures = ((rows[0]["failures"] or 0) if rows else 0) + 1
    _table().update({"failures": failures, "last_error": error, "updated_at": _now()}) \
        .eq("kind", kind).eq("path", path).execute()
    return failures


def clear(kind: str, paths: list[str]) -> None:
    for chunk in _chunks(paths, IN_FILTER_CHUNK):
        _table().delete().eq("kind", kind).in_("path", chunk).execute()


def reset_failures(kind: str, paths: list[str]) -> None:
    for chunk in _chunks(paths, IN_FILTER_CHUNK):
        _table().update({"failures": 0, "last_error": None, "updated_at": _now()}) \
            .eq("kind", kind).in_("path", chunk).execute()
