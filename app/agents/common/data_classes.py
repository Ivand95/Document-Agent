"""Data classes of what the chat agents send to a model besides tool outputs (those carry their own).

- Document chunks: DOC_DATA_CLASS (default `internal`), or the class DOC_CATEGORY_DATA_CLASSES gives
  their category, e.g. {"rrhh": "sensitive"}.
- Chat attachments: ATTACHMENT_DATA_CLASS (default `sensitive`: they are the user's files and can hold
  anything, including member data).
- Retrieval (embedding the search query, the query rewrite and the rerank on the core OpenAI models) may
  carry conversation data up to RETRIEVAL_MAX_DATA_CLASS (default `sensitive`, the provider that already
  embedded every document). Above it, the search uses the user's own question, not one rewritten from
  the conversation.
A value that isn't a known class counts as `sensitive` (fail closed).
"""
import json
import logging
import os

from capabilities.catalog import DATA_CLASSES, data_class_rank

log = logging.getLogger("agent")

LOWEST = DATA_CLASSES[0]
HIGHEST = DATA_CLASSES[-1]


def _class(value, name: str, default: str) -> str:
    value = (value or default).strip().lower()
    if value not in DATA_CLASSES:
        log.warning("%s has an unknown data class; using %s", name, HIGHEST)
        return HIGHEST
    return value


def higher(*classes) -> str:
    known = [c for c in classes if c]
    if not known:
        return LOWEST
    return max(known, key=lambda c: data_class_rank(c) if c in DATA_CLASSES else len(DATA_CLASSES))


def _category_classes() -> dict:
    raw = os.getenv("DOC_CATEGORY_DATA_CLASSES") or ""
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        log.warning("DOC_CATEGORY_DATA_CLASSES is not valid JSON; every category counts as %s", HIGHEST)
        return {"*": HIGHEST}
    if not isinstance(parsed, dict):
        return {"*": HIGHEST}
    return {str(k): _class(str(v), "DOC_CATEGORY_DATA_CLASSES", HIGHEST) for k, v in parsed.items()}


def document_class(category: str | None) -> str:
    classes = _category_classes()
    if "*" in classes:
        return classes["*"]
    if category and category in classes:
        return classes[category]
    return _class(os.getenv("DOC_DATA_CLASS"), "DOC_DATA_CLASS", "internal")


def chunks_class(docs) -> str:
    """The most restricted class of the chunks sent to the model (LOWEST when there are none)."""
    return higher(*(document_class((d.metadata or {}).get("category")) for d in docs or ()))


def attachments_class(attachments) -> str:
    if not attachments:
        return LOWEST
    return _class(os.getenv("ATTACHMENT_DATA_CLASS"), "ATTACHMENT_DATA_CLASS", HIGHEST)


def retrieval_allows(data_class: str) -> bool:
    limit = _class(os.getenv("RETRIEVAL_MAX_DATA_CLASS"), "RETRIEVAL_MAX_DATA_CLASS", HIGHEST)
    rank = data_class_rank(data_class) if data_class in DATA_CLASSES else len(DATA_CLASSES)
    return rank <= data_class_rank(limit)
