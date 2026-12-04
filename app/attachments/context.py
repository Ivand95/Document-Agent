"""What of a conversation's attachments goes to the model with one question.

- At upload, a document's text is split into pieces of about CHUNK_CHARS (by paragraph). Pieces that carry
  an instruction aimed at the model (prompt_safety's strong patterns) are removed, and the upload says how
  many.
- Per question: when the documents fit in PROMPT_CHARS they go whole. Otherwise the pieces most similar to
  the question are chosen (embeddings, computed once per attachment and kept with it; word overlap if the
  embeddings can't be made), and shown in their original order with "[…]" where text was left out.
- Everything goes as untrusted data inside <adjuntos>; images go as image parts of that same message.
"""
import base64
import logging
import math
import re

from core import prompt_safety

log = logging.getLogger("attachments")

CHUNK_CHARS = 1_500
PROMPT_CHARS = 48_000  # about 12k tokens of attachment text per question
GAP = "[…]"
CONTAINER, ITEM = "adjuntos", "adjunto"


def split(text: str, size: int = CHUNK_CHARS) -> list[str]:
    """Pieces of at most `size` characters, cut at paragraph, then line, then word boundaries."""
    pieces, current = [], ""
    for block in re.split(r"\n\s*\n", text):
        block = block.strip()
        if not block:
            continue
        for part in _fit(block, size):
            if current and len(current) + 2 + len(part) > size:
                pieces.append(current)
                current = part
            else:
                current = f"{current}\n\n{part}" if current else part
    if current:
        pieces.append(current)
    return pieces


def _fit(block: str, size: int) -> list[str]:
    if len(block) <= size:
        return [block]
    out, current = [], ""
    for unit in re.split(r"(?<=\n)|(?<=\s)", block):  # lines and words, keeping their separators
        while len(unit) > size:  # a single "word" longer than a piece (e.g. base64)
            if current:
                out.append(current.strip())
                current = ""
            out.append(unit[:size])
            unit = unit[size:]
        if len(current) + len(unit) > size:
            out.append(current.strip())
            current = ""
        current += unit
    if current.strip():
        out.append(current.strip())
    return [o for o in out if o]


def prepare(text: str) -> tuple[list[str], int]:
    """(pieces, number of sections removed because they carry instructions for the model). Checked by
    section (a paragraph, or a piece of a long one) so only the offending text goes."""
    sections = [s for block in re.split(r"\n\s*\n", text) if block.strip() for s in _fit(block.strip(), CHUNK_CHARS)]
    kept = [s for s in sections if prompt_safety.find_injection(s, strong_only=True) is None]
    removed = len(sections) - len(kept)
    if removed:
        log.warning("Removed %d attachment section(s) with possible injected instructions", removed)
    return split("\n\n".join(kept)), removed


# --- Choosing the pieces -----------------------------------------------------------------------------------

def _embed(texts: list[str]):
    from core.config import global_embedding_service_instance

    return global_embedding_service_instance.get_embeddings(texts)


def _embed_query(text: str):
    from core.config import global_embedding_service_instance

    return global_embedding_service_instance.get_embedding(text)


def _cosine(a, b) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


_WORD = re.compile(r"\w{3,}")


def _overlap_scores(query: str, pieces: list[str]) -> list[float]:
    words = {w.lower() for w in _WORD.findall(query)}
    return [len(words & {w.lower() for w in _WORD.findall(p)}) / (1 + math.log(1 + len(p))) for p in pieces]


def _scores(attachments, query: str) -> dict:
    """{(attachment index, piece index): score}."""
    from attachments import store

    vector = None
    try:
        vector = _embed_query(query)
    except Exception:
        log.exception("Could not embed the question for the attachments")
    scores = {}
    for i, attachment in enumerate(attachments):
        values = None
        if vector is not None:
            with attachment.lock:
                if attachment.embeddings is None:
                    try:
                        vectors = _embed(attachment.chunks)
                        if vectors is not None and len(vectors) == len(attachment.chunks):
                            store.set_embeddings(attachment, vectors)
                    except Exception:
                        log.exception("Could not embed an attachment")
                if attachment.embeddings is not None:
                    values = [_cosine(vector, e) for e in attachment.embeddings]
        if values is None:
            values = _overlap_scores(query, attachment.chunks)
        for j, value in enumerate(values):
            scores[(i, j)] = value
    return scores


def select(documents, query: str, budget: int = PROMPT_CHARS) -> list[list[int]]:
    """For each document, the indexes of its pieces that go to the model (in their original order)."""
    total = sum(d.chars for d in documents)
    if total <= budget:
        return [list(range(len(d.chunks))) for d in documents]
    scores = _scores(documents, query)
    chosen: list[set] = [set() for _ in documents]
    used = 0
    for (i, j), _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0])):
        size = len(documents[i].chunks[j])
        if used + size > budget:
            continue
        chosen[i].add(j)
        used += size
    return [sorted(c) for c in chosen]


def _joined(pieces: list[str], picked: list[int]) -> str:
    out, last = [], -1
    for j in picked:
        if j != last + 1:
            out.append(GAP)
        out.append(pieces[j])
        last = j
    if pieces and last != len(pieces) - 1:
        out.append(GAP)
    return "\n\n".join(out)


IMAGE_NOT_SENT = "(Imagen adjunta: el modelo de esta respuesta no lee imágenes, así que no se envía.)"


def build(attachments, query: str, images_allowed: bool = True, result_ids: dict | None = None) -> tuple[list, list]:
    """(content parts of the data message for the model, the attachments in the order of their ids there).

    The block is <adjuntos><adjunto id="1" archivo="…" tipo="documento|imagen">…</adjunto>…</adjuntos>,
    followed by one image part per image, in the same order as the image entries. images_allowed=False
    (a model that doesn't read images) sends none and says so in their entries. result_ids: attachment id
    -> the result_id the report agent keeps its text under, shown as an attribute so figures can cite it."""
    documents = [a for a in attachments if a.kind == "document"]
    picked = dict(zip((id(d) for d in documents), select(documents, query), strict=True))
    entries, images = [], []
    for attachment in attachments:
        if attachment.kind == "image":
            if not images_allowed:
                entries.append(({"archivo": attachment.filename, "tipo": "imagen"}, IMAGE_NOT_SENT))
                continue
            images.append(attachment)
            entries.append(({"archivo": attachment.filename, "tipo": "imagen",
                             "imagen": len(images)}, "(Imagen adjunta: se envía a continuación.)"))
            continue
        chosen = picked[id(attachment)]
        partial = len(chosen) < len(attachment.chunks) or attachment.truncated
        text = _joined(attachment.chunks, chosen) if chosen else GAP
        entries.append(({"archivo": attachment.filename, "tipo": "documento",
                         "result_id": (result_ids or {}).get(attachment.id),
                         "extracto": "partes relevantes" if partial else None}, text))
    parts = [{"type": "text", "text": prompt_safety.wrap_untrusted(CONTAINER, ITEM, entries)}]
    for image in images:
        url = f"data:{image.media_type};base64,{base64.b64encode(image.image).decode()}"
        parts.append({"type": "image_url", "image_url": {"url": url, "detail": "auto"}})
    return parts, list(attachments)


def from_config(config) -> list:
    """The attachments the API passed for this question (ids in config["configurable"]), still in the store,
    of this user."""
    from attachments import store

    conf = (config or {}).get("configurable") or {}
    ids, user_id = conf.get("attachments") or [], conf.get("user_id")
    if not ids or not user_id:
        return []
    return store.get_many(user_id, ids)[0]
