"""Files attached to the documents chat (see attachments/).

POST /chat/attachments?filename=<name>   body: the file's bytes (any Content-Type; the type comes from the
                                         name's extension and the content). 201 with the attachment.
GET /chat/attachments                    the user's live attachments.
DELETE /chat/attachments/{id}            removes one (204); a conversation using it stops seeing it.

Then a message names them: {"message": "...", "attachments": ["<id>", ...]} in a WebSocket frame or in the
body of POST /chat. Needs `use` on the documents agent and on the feature `chat_attachments`.
"""
import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from api.deps import get_access
from attachments import context, extract, store
from attachments.extract import AttachmentError
from rbac.model import Access

log = logging.getLogger("attachments")

router = APIRouter(prefix="/chat/attachments")

FEATURE = "chat_attachments"
NOT_ALLOWED = "No tienes permiso para adjuntar archivos."


def can_attach(access: Access) -> bool:
    return access.can("use", "agent", "documents") and access.can("use", "feature", FEATURE)


def require_attach(access: Access = Depends(get_access)) -> Access:
    if not can_attach(access):
        raise HTTPException(status_code=403, detail=NOT_ALLOWED)
    return access


async def read_body(request: Request) -> bytes:
    """The body, refused with 413 as soon as it passes the limit (never read whole first)."""
    too_big = HTTPException(status_code=413, detail=f"El archivo supera el máximo de "
                                                    f"{extract.MAX_BYTES // (1024 * 1024)} MB.")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > extract.MAX_BYTES:
        raise too_big
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > extract.MAX_BYTES:
            raise too_big
    return bytes(data)


def _prepare(user_id: str, filename: str, data: bytes) -> store.Attachment:
    extracted = extract.extract(filename, data)
    chunks, removed = context.prepare(extracted.text) if extracted.kind == "document" else ([], 0)
    if extracted.kind == "document" and not chunks:
        raise AttachmentError("El archivo no tiene contenido que se pueda usar.", 422)
    return store.add(user_id, extracted, chunks, removed)


@router.post("", status_code=201)
async def upload_attachment(
    request: Request,
    filename: str = Query(..., min_length=1, max_length=255),
    access: Access = Depends(require_attach),
):
    data = await read_body(request)
    try:
        attachment = await asyncio.to_thread(_prepare, access.user_id, filename, data)
    except AttachmentError as e:
        raise HTTPException(status_code=e.status, detail=e.message) from None
    # Never the file name or content: it can carry member data
    log.info("Attachment %s from user %s: %s, %d bytes, %d chars", attachment.id[:8], access.user_id,
             attachment.kind, attachment.size_bytes, attachment.chars)
    return attachment.public()


@router.get("")
def list_attachments(access: Access = Depends(require_attach)):
    return {"attachments": [a.public() for a in store.list_for(access.user_id)],
            "limits": {"max_bytes": extract.MAX_BYTES, "max_image_bytes": extract.MAX_IMAGE_BYTES,
                       "max_per_user": store.MAX_PER_USER, "max_per_conversation": MAX_PER_CONVERSATION,
                       "max_images_per_conversation": MAX_IMAGES_PER_CONVERSATION,
                       "extensions": sorted(extract.SUPPORTED)}}


@router.delete("/{attachment_id}", status_code=204)
def delete_attachment(attachment_id: str, access: Access = Depends(get_access)):
    # No feature check: a user whose permission was removed can still delete what they uploaded.
    # It also leaves the conversations that used it (and their kept copies).
    from conversations import manager as conversations

    in_memory = store.delete(access.user_id, attachment_id)
    if not conversations.remove_attachment(access.user_id, attachment_id) and not in_memory:
        raise HTTPException(status_code=404, detail="Archivo no encontrado.")
    return Response(status_code=204)


# --- Used by the chat endpoints ------------------------------------------------------------------------------

MAX_PER_CONVERSATION = 5
MAX_IMAGES_PER_CONVERSATION = 3
MISSING = "Un archivo adjunto ya no está disponible (expiró o se quitó). Vuelve a adjuntarlo."
TOO_MANY = (f"Una conversación admite como máximo {MAX_PER_CONVERSATION} archivos adjuntos, "
            f"de ellos {MAX_IMAGES_PER_CONVERSATION} imágenes.")


class AttachmentRefused(Exception):
    """`message` for the user, `status` the HTTP status, `code` for the chat's error frames:
    attachments_invalid | attachments_too_many | attachments_not_allowed | attachment_missing."""

    def __init__(self, message: str, status: int, code: str = "attachments_invalid"):
        super().__init__(message)
        self.message, self.status, self.code = message, status, code


def valid_ids(value) -> list[str]:
    """The ids of a request or frame: a list of short strings, else AttachmentRefused."""
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(i, str) and 0 < len(i) <= 64 for i in value):
        raise AttachmentRefused("La lista de archivos adjuntos no es válida.", 400)
    if len(value) > MAX_PER_CONVERSATION:
        raise AttachmentRefused(TOO_MANY, 400, "attachments_too_many")
    return list(dict.fromkeys(value))


def resolve(access: Access, new_ids: list[str], current: list[str] = ()) -> list[store.Attachment]:
    """The attachments a question uses: those the conversation already had (`current`; ones that expired or
    were removed drop out) plus `new_ids` (each must exist and be the user's). Raises AttachmentRefused."""
    if not new_ids and not current:
        return []
    if not can_attach(access):
        if new_ids:
            raise AttachmentRefused(NOT_ALLOWED, 403, "attachments_not_allowed")
        return []
    kept, _ = store.get_many(access.user_id, [i for i in current if i not in new_ids])
    added, missing = store.get_many(access.user_id, new_ids)
    if missing:
        raise AttachmentRefused(MISSING, 404, "attachment_missing")
    attachments = kept + added
    if len(attachments) > MAX_PER_CONVERSATION or \
            sum(a.kind == "image" for a in attachments) > MAX_IMAGES_PER_CONVERSATION:
        raise AttachmentRefused(TOO_MANY, 400, "attachments_too_many")
    return attachments
