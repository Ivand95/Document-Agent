"""The signed-in user's saved chat conversations (see conversations/): list and delete.

Reconnecting is done on the chat WebSocket ({"type": "auth", "token", "conversation_id"}).
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Response

from api.deps import get_access
from conversations import manager, service
from rbac.model import Access

router = APIRouter(prefix="/chat/conversations")


@router.get("")
def list_conversations(agent: str | None = Query(None, pattern="^(documents|audio|reports|assistant)$"),
                       access: Access = Depends(get_access)):
    """The user's conversations (newest first): title, dates (delete_at: when it is deleted if not used),
    number of messages and attachments, and whether it is awake. Never the content."""
    rows = service.list_for(access.user_id, agent) if service.enabled() else []
    return {"conversations": [service.public(r, manager.awake(r["id"]) is not None) for r in rows],
            "limit_per_agent": service.max_per_agent(), "saved": service.enabled()}


@router.delete("/{conversation_id}", status_code=204)
async def delete_conversation(conversation_id: str, access: Access = Depends(get_access)):
    """Deletes the conversation and its attachments; an open socket on it is closed (code 4002)."""
    if not await manager.delete(access.user_id, conversation_id):
        raise HTTPException(status_code=404, detail="Conversación no encontrada.")
    return Response(status_code=204)
