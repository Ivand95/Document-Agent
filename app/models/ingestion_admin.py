from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class FolderSetting(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    enabled: bool = False
    department: Optional[str] = Field(None, max_length=20)  # department code (COM, HR...) or None


class FoldersRequest(BaseModel):
    folders: List[FolderSetting] = Field(..., max_length=2000)


class RunRequest(BaseModel):
    kind: Literal["docs", "audio"]
    paths: Optional[List[str]] = Field(None, max_length=5)  # None: the next batch of pending files


class ResetRequest(BaseModel):
    kind: Literal["docs", "audio"]
    paths: List[str] = Field(..., min_length=1, max_length=200)
