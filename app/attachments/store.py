"""Attachments kept in memory, per user, for a limited time.

- Only their owner can see, use or delete them: another user's id answers like an unknown one.
- An upload not yet used in a conversation expires CHAT_ATTACHMENT_TTL_MINUTES after its last use.
- Once a conversation uses it, it is also kept (encrypted) with the conversation in the chat files bucket
  (conversations/files.py) until the conversation is deleted; this memory copy is dropped when the
  conversation sleeps and restored (`restore`) when it needs it again.
- Limits: MAX_PER_USER live attachments per user, STORE_MAX_BYTES in all (an upload past it is refused).
- Uploads not yet in a conversation are in memory only: a restart drops them, and the API must run as one
  process (or with sticky sessions) for one to be found by the next request.
"""
import base64
import os
import secrets
import threading
import time
from array import array
from dataclasses import dataclass, field
from datetime import datetime, timezone

from attachments.extract import AttachmentError, Extracted

TTL_SECONDS = int(float(os.getenv("CHAT_ATTACHMENT_TTL_MINUTES", "120")) * 60)
MAX_PER_USER = 10
STORE_MAX_BYTES = int(float(os.getenv("CHAT_ATTACHMENT_STORE_MB", "300")) * 1024 * 1024)


@dataclass(eq=False)
class Attachment:
    id: str
    user_id: str
    filename: str
    kind: str  # "document" or "image"
    media_type: str
    size_bytes: int
    chunks: list[str]  # documents: the text in pieces (context.split), without removed sections
    truncated: bool
    removed_sections: int
    image: bytes
    expires_at: float
    sessions: set = field(default_factory=set)  # conversations (WebSocket sessions) using it
    embeddings: list | None = None  # one array('f') per chunk, computed on the first question that needs them
    lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def chars(self) -> int:
        return sum(len(c) for c in self.chunks)

    def memory(self) -> int:
        size = sum(len(c.encode("utf-8")) for c in self.chunks) + len(self.image)
        return size + sum(len(e) * e.itemsize for e in self.embeddings or [])

    def public(self) -> dict:
        """What the API returns: never the content."""
        return {
            "id": self.id,
            "filename": self.filename,
            "kind": self.kind,
            "media_type": self.media_type,
            "size_bytes": self.size_bytes,
            "chars": self.chars,
            "truncated": self.truncated,
            "removed_sections": self.removed_sections,
            "expires_at": datetime.fromtimestamp(self.expires_at, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }


_items: dict[str, Attachment] = {}
_lock = threading.RLock()


def _now() -> float:
    return time.time()


def sweep() -> None:
    now = _now()
    with _lock:
        for key in [k for k, a in _items.items() if a.expires_at <= now]:
            del _items[key]


def _used_bytes() -> int:
    return sum(a.memory() for a in _items.values())


def add(user_id: str, extracted: Extracted, chunks: list[str], removed_sections: int = 0) -> Attachment:
    sweep()
    attachment = Attachment(
        id=secrets.token_hex(16), user_id=str(user_id), filename=extracted.filename, kind=extracted.kind,
        media_type=extracted.media_type, size_bytes=extracted.size_bytes, chunks=list(chunks),
        truncated=extracted.truncated, removed_sections=removed_sections, image=extracted.image,
        expires_at=_now() + TTL_SECONDS,
    )
    with _lock:
        if sum(1 for a in _items.values() if a.user_id == attachment.user_id) >= MAX_PER_USER:
            raise AttachmentError(f"Tienes {MAX_PER_USER} archivos adjuntos activos. Quita alguno antes de "
                                  "adjuntar otro.", 429, "attachment_limit")
        if _used_bytes() + attachment.memory() > STORE_MAX_BYTES:
            raise AttachmentError("El servidor no puede recibir más archivos en este momento. Intenta de nuevo "
                                  "más tarde.", 503, "attachments_busy")
        _items[attachment.id] = attachment
    return attachment


def get(user_id: str, attachment_id: str) -> Attachment | None:
    """The user's attachment, its expiry pushed back; None if unknown, expired or someone else's."""
    sweep()
    with _lock:
        attachment = _items.get(str(attachment_id))
        if attachment is None or attachment.user_id != str(user_id):
            return None
        attachment.expires_at = _now() + TTL_SECONDS
        return attachment


def get_many(user_id: str, ids) -> tuple[list[Attachment], list[str]]:
    """(found, in the order asked, without repeats; ids not found)."""
    found, missing = [], []
    for attachment_id in dict.fromkeys(str(i) for i in ids):
        attachment = get(user_id, attachment_id)
        (found.append(attachment) if attachment else missing.append(attachment_id))
    return found, missing


def list_for(user_id: str) -> list[Attachment]:
    sweep()
    with _lock:
        return [a for a in _items.values() if a.user_id == str(user_id)]


def delete(user_id: str, attachment_id: str) -> bool:
    with _lock:
        attachment = _items.get(str(attachment_id))
        if attachment is None or attachment.user_id != str(user_id):
            return False
        del _items[attachment.id]
        return True


def claim(attachments, session_id: str) -> None:
    """Marks the attachments as used by a conversation."""
    with _lock:
        for attachment in attachments:
            attachment.sessions.add(session_id)


def release(user_id: str, ids, session_id: str) -> None:
    """The conversation ended: its attachments that no other conversation uses are deleted."""
    with _lock:
        for attachment_id in ids:
            attachment = _items.get(str(attachment_id))
            if attachment is None or attachment.user_id != str(user_id):
                continue
            attachment.sessions.discard(session_id)
            if not attachment.sessions:
                del _items[attachment.id]


def to_record(attachment: Attachment) -> dict:
    """The attachment as data, to keep with its conversation (embeddings are recomputed when needed)."""
    return {"id": attachment.id, "filename": attachment.filename, "kind": attachment.kind,
            "media_type": attachment.media_type, "size_bytes": attachment.size_bytes, "chunks": attachment.chunks,
            "truncated": attachment.truncated, "removed_sections": attachment.removed_sections,
            "image": base64.b64encode(attachment.image).decode()}


def restore(user_id: str, record: dict) -> Attachment:
    """Puts a conversation's attachment back in memory (same id). It was accepted on upload, so only the
    memory limit applies. Raises AttachmentError when the server can't hold it now."""
    sweep()
    with _lock:
        current = _items.get(record["id"])
        if current is not None and current.user_id == str(user_id):
            current.expires_at = _now() + TTL_SECONDS
            return current
        attachment = Attachment(
            id=record["id"], user_id=str(user_id), filename=record["filename"], kind=record["kind"],
            media_type=record["media_type"], size_bytes=record["size_bytes"], chunks=list(record["chunks"]),
            truncated=record["truncated"], removed_sections=record["removed_sections"],
            image=base64.b64decode(record["image"]), expires_at=_now() + TTL_SECONDS,
        )
        if _used_bytes() + attachment.memory() > STORE_MAX_BYTES:
            raise AttachmentError("El servidor no puede recibir más archivos en este momento. Intenta de nuevo "
                                  "más tarde.", 503, "attachments_busy")
        _items[attachment.id] = attachment
        return attachment


def drop(user_id: str, ids, conversation_id: str) -> None:
    """The conversation sleeps or is deleted: its attachments leave memory unless another awake conversation
    uses them (their kept copies are handled by the conversation)."""
    release(user_id, ids, conversation_id)


def set_embeddings(attachment: Attachment, vectors) -> None:
    attachment.embeddings = [array("f", v) for v in vectors]


def clear() -> None:
    """Tests only."""
    with _lock:
        _items.clear()
