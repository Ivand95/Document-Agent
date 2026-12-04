"""Generated report files: a row in `reports` (migration 0017) and the file, encrypted with
CAPABILITY_SECRET_KEY, in the private Storage bucket REPORTS_BUCKET (default `reports`) at <user_id>/<id>.

Files are downloaded through the API (GET /reports/{id}/download), never by a public or signed bucket URL,
so every download is checked (owner, or an admin of the `reports` area, audited) and the file stays
encrypted at rest. They are deleted after REPORT_RETENTION_DAYS (default 30). Titles are encrypted too (they
can name members or accounts); names and contents are never logged.
"""
import asyncio
import logging
import os
import re
import unicodedata
import uuid
from datetime import datetime, timedelta, timezone

from capabilities import secrets
from core.config import SUPABASE_SCHEMA, global_supabase_client

log = logging.getLogger("main")

TABLE = "reports"
BUCKET_ENV = "REPORTS_BUCKET"
DEFAULT_BUCKET = "reports"
RETENTION_ENV = "REPORT_RETENTION_DAYS"
DEFAULT_RETENTION_DAYS = 30
MAX_BYTES_ENV = "REPORT_MAX_FILE_MB"
DEFAULT_MAX_MB = 25
LIST_FIELDS = ("id,user_id,title_ciphertext,format,extension,media_type,size_bytes,sources,data_class,created_at,"
               "expires_at,conversation_id")
MAX_LIST = 200
SWEEP_SECONDS = 3600


class ReportFileError(Exception):
    pass


def _db():
    return global_supabase_client.schema(SUPABASE_SCHEMA)


def _bucket():
    return global_supabase_client.storage.from_(os.getenv(BUCKET_ENV) or DEFAULT_BUCKET)


def _positive_int(env: str, default: int) -> int:
    try:
        value = int(os.getenv(env) or default)
    except ValueError:
        log.warning("%s is not a number: using %s", env, default)
        return default
    return value if value > 0 else default


def retention_days() -> int:
    return _positive_int(RETENTION_ENV, DEFAULT_RETENTION_DAYS)


def max_bytes() -> int:
    return _positive_int(MAX_BYTES_ENV, DEFAULT_MAX_MB) * 1024 * 1024


def enabled() -> bool:
    """Files are generated only when CAPABILITY_SECRET_KEY is set (and valid): they are kept encrypted."""
    return secrets.configured() and not secrets.setting_problems()


def filename(report_title: str, extension: str, created_at: str) -> str:
    """ASCII download name: "Informe de campañas" -> "informe-de-campanas-2026-12-03.pdf"."""
    ascii_text = unicodedata.normalize("NFKD", report_title).encode("ascii", "ignore").decode()
    name = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_text).strip("-").lower()[:60].strip("-") or "informe"
    return f"{name}-{created_at[:10]}.{extension}"


def path(user_id, report_id) -> str:
    return f"{user_id}/{report_id}"


def valid_id(report_id) -> str | None:
    try:
        return str(uuid.UUID(str(report_id)))
    except ValueError:
        return None


def title(row: dict) -> str:
    try:
        return secrets.decrypt_bytes(row["title_ciphertext"].encode()).decode()
    except Exception:
        return "Informe"


def public(row: dict) -> dict:
    """What the user sees of a report (never its content)."""
    return {"id": row["id"], "title": title(row), "format": row["format"], "extension": row["extension"],
            "size_bytes": row["size_bytes"], "sources": row.get("sources") or [], "created_at": row["created_at"],
            "expires_at": row["expires_at"], "url": f"/reports/{row['id']}/download",
            "conversation_id": row.get("conversation_id")}


def store(user_id: str, report_title: str, fmt: str, extension: str, media_type: str, data: bytes,
          sources: list[dict], data_class: str, conversation_id: str | None = None) -> dict:
    """Uploads the file and writes its row; returns the row. conversation_id: the chat conversation it was
    generated in (kept only if it is a valid id). Raises ReportFileError."""
    if len(data) > max_bytes():
        raise ReportFileError("too_big")
    report_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    _bucket().upload(path(user_id, report_id), secrets.encrypt_bytes(data),
                     {"content-type": "application/octet-stream", "upsert": "false"})
    row = {"id": report_id, "user_id": str(user_id), "title_ciphertext": secrets.encrypt_bytes(report_title.encode()).decode(),
           "format": fmt, "extension": extension, "media_type": media_type, "size_bytes": len(data),
           "sources": sources, "data_class": data_class, "created_at": now.isoformat(),
           "expires_at": (now + timedelta(days=retention_days())).isoformat(),
           "conversation_id": valid_id(conversation_id)}
    try:
        _db().table(TABLE).insert(row).execute()
    except Exception:
        _remove_objects([path(user_id, report_id)])
        raise
    return row


def get(report_id) -> dict | None:
    """The report if it exists and has not expired (whoever owns it: callers check)."""
    report_id = valid_id(report_id)
    if report_id is None:
        return None
    rows = _db().table(TABLE).select(LIST_FIELDS).eq("id", report_id).limit(1).execute().data
    if not rows or _expired(rows[0]):
        return None
    return rows[0]


def _expired(row: dict, now: datetime | None = None) -> bool:
    return datetime.fromisoformat(row["expires_at"]) <= (now or datetime.now(timezone.utc))


def list_for(user_id, conversation_id: str | None = None) -> list[dict]:
    """The user's reports that have not expired, newest first; with conversation_id, only those generated in
    that conversation."""
    query = _db().table(TABLE).select(LIST_FIELDS).eq("user_id", str(user_id))
    if conversation_id is not None:
        query = query.eq("conversation_id", conversation_id)
    rows = query.order("created_at", desc=True).limit(MAX_LIST).execute().data
    return [r for r in rows if not _expired(r)]


def download(row: dict) -> bytes:
    return secrets.decrypt_bytes(_bucket().download(path(row["user_id"], row["id"])))


def _remove_objects(paths: list[str]) -> None:
    if not paths:
        return
    try:
        _bucket().remove(paths)
    except Exception as e:  # what is left is removed by the next expiry pass
        log.warning("Could not delete %d report file(s) (%s)", len(paths), type(e).__name__)


def delete(row: dict) -> None:
    _db().table(TABLE).delete().eq("id", row["id"]).execute()
    _remove_objects([path(row["user_id"], row["id"])])


def delete_expired(now: datetime | None = None) -> int:
    """Deletes the reports past their expiry, files first (a failed file delete is retried next time)."""
    now = now or datetime.now(timezone.utc)
    rows = (_db().table(TABLE).select("id,user_id,expires_at").lt("expires_at", now.isoformat())
            .limit(500).execute().data)
    if not rows:
        return 0
    try:
        _bucket().remove([path(r["user_id"], r["id"]) for r in rows])
    except Exception as e:
        log.warning("Could not delete %d expired report file(s) (%s)", len(rows), type(e).__name__)
        return 0
    _db().table(TABLE).delete().in_("id", [r["id"] for r in rows]).execute()
    return len(rows)


async def run_sweeper() -> None:
    """Started with the API: deletes expired reports every SWEEP_SECONDS."""
    while True:
        try:
            if enabled():
                await asyncio.to_thread(delete_expired)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Report expiry sweep failed")
        await asyncio.sleep(SWEEP_SECONDS)
