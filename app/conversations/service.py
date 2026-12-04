"""The `conversations` table (migration 0016) and the conversation settings.

A row is a conversation saved after its first answer: its owner, agent, title and state (the questions and
answers the agent remembers, plus a few agent values) encrypted with CAPABILITY_SECRET_KEY, what it used
(requirements: keys and versions, nothing secret) and the ids of its attachments. Without that key nothing
is saved: conversations then live only while their socket is open (as before).

Settings:
  CHAT_MAX_CONVERSATIONS_PER_AGENT (default 3): saved conversations a user may have per agent; a new one is
    refused at the limit until they delete one or one expires.
  CHAT_CONVERSATION_SLEEP_MINUTES (default 30): a conversation with no question for that long leaves memory
    (it sleeps) and is reloaded when used again.
  CHAT_CONVERSATION_DELETE_HOURS (default 48): a conversation not used (no question, no reconnect) for that
    long is deleted with its attachments.
"""
import json
import logging
import os
from datetime import datetime, timedelta, timezone

from capabilities import secrets
from conversations import files
from core.config import SUPABASE_SCHEMA, global_supabase_client

log = logging.getLogger("main")

TABLE = "conversations"
AGENTS = ("documents", "audio", "reports")
LIST_FIELDS = "id,user_id,agent_key,title_ciphertext,requirements,attachment_ids,message_count,created_at,last_used_at"
MAX_TITLE_CHARS = 80


def _db():
    return global_supabase_client.schema(SUPABASE_SCHEMA)


def _setting(name: str, default: float, minimum: float) -> float:
    try:
        value = float(os.getenv(name, default))
    except ValueError:
        log.warning("%s is not a number; using %s", name, default)
        return default
    return max(value, minimum)


def max_per_agent() -> int:
    return int(_setting("CHAT_MAX_CONVERSATIONS_PER_AGENT", 3, 1))


def sleep_seconds() -> float:
    return _setting("CHAT_CONVERSATION_SLEEP_MINUTES", 30, 1) * 60


def keep_hours() -> float:
    return _setting("CHAT_CONVERSATION_DELETE_HOURS", 48, 1)


def enabled() -> bool:
    """Conversations are saved only when CAPABILITY_SECRET_KEY is set (and valid)."""
    return secrets.configured() and not secrets.setting_problems()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def delete_at(last_used_at: str) -> str:
    return (datetime.fromisoformat(last_used_at) + timedelta(hours=keep_hours())).isoformat()


def title_of(question: str) -> str:
    text = " ".join(question.split())
    return text if len(text) <= MAX_TITLE_CHARS else text[: MAX_TITLE_CHARS - 1] + "…"


def _encrypt(value) -> str:
    return secrets.encrypt_bytes(json.dumps(value, separators=(",", ":")).encode()).decode()


def _decrypt(ciphertext: str):
    return json.loads(secrets.decrypt_bytes(ciphertext.encode()))


# --- Reading --------------------------------------------------------------------------------------------------


def get(conversation_id, user_id) -> dict | None:
    """The user's conversation (with its state), or None (unknown, someone else's)."""
    rows = _db().table(TABLE).select("*").eq("id", str(conversation_id)).eq("user_id", str(user_id)).execute().data
    return rows[0] if rows else None


def list_for(user_id, agent: str | None = None) -> list[dict]:
    query = _db().table(TABLE).select(LIST_FIELDS).eq("user_id", str(user_id))
    if agent:
        query = query.eq("agent_key", agent)
    return query.order("last_used_at", desc=True).execute().data


def count(user_id, agent: str) -> int:
    return len(list_for(user_id, agent))


def state_of(row: dict) -> dict:
    return _decrypt(row["state_ciphertext"])


def title(row: dict) -> str:
    try:
        return _decrypt(row["title_ciphertext"])
    except secrets.SecretUnreadable:
        return "(no se puede leer)"


def public(row: dict, awake: bool = False) -> dict:
    return {"id": row["id"], "agent": row["agent_key"], "title": title(row), "created_at": row["created_at"],
            "last_used_at": row["last_used_at"], "delete_at": delete_at(row["last_used_at"]),
            "messages": row["message_count"], "attachments": len(row.get("attachment_ids") or []),
            "state": "awake" if awake else "sleeping"}


# --- Changing -------------------------------------------------------------------------------------------------


def save(conversation_id, user_id, agent: str, title_text: str, state: dict, requirements: dict,
         attachment_ids: list[str], message_count: int, exists: bool) -> None:
    values = {"title_ciphertext": _encrypt(title_text), "state_ciphertext": _encrypt(state),
              "requirements": requirements, "attachment_ids": list(attachment_ids),
              "message_count": message_count, "last_used_at": now_iso()}
    if exists:
        _db().table(TABLE).update(values).eq("id", str(conversation_id)).eq("user_id", str(user_id)).execute()
    else:
        _db().table(TABLE).insert({"id": str(conversation_id), "user_id": str(user_id), "agent_key": agent,
                                   **values}).execute()


def touch(conversation_id, user_id, **changes) -> None:
    """A reconnect counts as a use (it pushes the deletion back)."""
    _db().table(TABLE).update({"last_used_at": now_iso(), **changes}).eq("id", str(conversation_id)) \
        .eq("user_id", str(user_id)).execute()


def delete(row: dict) -> None:
    """The conversation and its attachments."""
    files.remove(row["user_id"], row["id"], row.get("attachment_ids") or [])
    _db().table(TABLE).delete().eq("id", str(row["id"])).execute()


def expired() -> list[dict]:
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=keep_hours())).isoformat()
    return _db().table(TABLE).select("id,user_id,agent_key,attachment_ids,last_used_at") \
        .lt("last_used_at", cutoff).execute().data


def with_attachment(user_id, attachment_id: str) -> list[dict]:
    return [r for r in list_for(user_id) if attachment_id in (r.get("attachment_ids") or [])]
