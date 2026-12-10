from typing import Literal

from pydantic import BaseModel, Field

from core.security import MAX_MESSAGE_CHARS


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)
    # MCP servers (capability keys) the user switched off for this request; see GET /me/mcps
    disabled_mcps: list[str] = Field(default_factory=list, max_length=100)
    # Files from POST /chat/attachments used for this question (this endpoint keeps no conversation)
    attachments: list[str] = Field(default_factory=list, max_length=5)
    # Reasoning effort for this request (providers/effort.py): a level, "auto", or null for the lowest level
    # each model allows
    effort: Literal["none", "minimal", "low", "medium", "high", "xhigh", "auto"] | None = None
