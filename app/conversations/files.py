"""Attachments of saved conversations, in a private Supabase Storage bucket (CHAT_FILES_BUCKET, default
`chat-files`, created by migration 0016). Each object is one attachment (its extracted text or image and
metadata) encrypted with CAPABILITY_SECRET_KEY, at <user_id>/<conversation_id>/<attachment_id>. They are
deleted with their conversation. Names and contents are never logged."""
import json
import logging
import os

from capabilities import secrets
from core.config import global_supabase_client

log = logging.getLogger("main")

BUCKET_ENV = "CHAT_FILES_BUCKET"
DEFAULT_BUCKET = "chat-files"


def bucket_name() -> str:
    return os.getenv(BUCKET_ENV) or DEFAULT_BUCKET


def _bucket():
    return global_supabase_client.storage.from_(bucket_name())


def path(user_id, conversation_id, attachment_id) -> str:
    return f"{user_id}/{conversation_id}/{attachment_id}"


def save(user_id, conversation_id, record: dict) -> None:
    data = secrets.encrypt_bytes(json.dumps(record, separators=(",", ":")).encode())
    _bucket().upload(path(user_id, conversation_id, record["id"]), data,
                     {"content-type": "application/octet-stream", "upsert": "true"})


def load(user_id, conversation_id, attachment_id) -> dict | None:
    """The attachment, or None if it is gone or unreadable."""
    try:
        data = _bucket().download(path(user_id, conversation_id, attachment_id))
        return json.loads(secrets.decrypt_bytes(data))
    except Exception as e:
        log.warning("Conversation attachment %s could not be read (%s)", attachment_id, type(e).__name__)
        return None


def remove(user_id, conversation_id, attachment_ids) -> None:
    paths = [path(user_id, conversation_id, a) for a in attachment_ids]
    if not paths:
        return
    try:
        _bucket().remove(paths)
    except Exception as e:  # what is left is deleted by the next expiry pass of the conversation, or by hand
        log.warning("Could not delete %d conversation attachment(s) (%s)", len(paths), type(e).__name__)
