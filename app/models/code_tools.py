from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Review(BaseModel):
    note: str | None = Field(None, max_length=2000)


class Rollback(BaseModel):
    version: int = Field(ge=1)


class LLMMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]  # the system message is the app's
    content: str = Field(max_length=50_000)


class CodeToolLLMRequest(BaseModel):
    """What ctx.llm sends (through the tool-runner)."""
    model_config = ConfigDict(extra="forbid")

    messages: list[LLMMessage] = Field(min_length=1, max_length=50)
    json_schema: dict | None = None
    max_tokens: int | None = Field(None, ge=16, le=16_000)
