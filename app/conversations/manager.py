"""Conversations in memory (awake), and their life: open, reconnect, save, sleep, wake, delete.

- A conversation gets its id when its socket opens and is saved (service.py) after its first answer, then
  after every answer. Until then it counts for nothing and leaves memory when its socket closes.
- Awake: its state is in the agent's checkpointer under its id, and its attachments in the attachment store.
  With no question for CHAT_CONVERSATION_SLEEP_MINUTES it sleeps: both leave memory (they are saved). The
  next question or reconnect wakes it from the database and the bucket.
- One socket per conversation: reconnecting from another window closes the old socket.
- Deleted by the user, or CHAT_CONVERSATION_DELETE_HOURS after its last use (sweep), with its attachments.
- Per process: with several API workers each keeps its own awake conversations; saved state is shared
  through the database, but two workers could hold the same conversation awake at once.
"""
import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field

from langchain_core.messages import AIMessage, HumanMessage

from attachments import store as attachment_store
from conversations import files, requirements, service
from providers import effort

log = logging.getLogger("main")

# The node each agent's graph ends on: restored state is written as if that node had just run
LAST_NODE = {"documents": "generate", "audio": "generate", "reports": "answer", "assistant": "finish"}
# Agent values kept besides the messages
EXTRA_KEYS = {"reports": ("history_data_class",), "documents": ("history_data_class",),
              "assistant": ("history_data_class",)}
MAX_SAVED_MESSAGES = 60
MAX_HISTORY_SENT = 40
SWEEP_SECONDS = 60
TAKEN_OVER = "Esta conversación se abrió en otra ventana."
DELETED = "Esta conversación se eliminó."
LIMIT = ("Ya tienes {n} conversaciones con este asistente, el máximo. Elimina una para empezar otra "
         "(o vuelve a una de ellas).")
NOT_FOUND = "Esa conversación ya no existe."
UNAVAILABLE = "No se pudieron guardar ni cargar conversaciones en este momento. Intenta de nuevo más tarde."


class ConversationRefused(Exception):
    def __init__(self, code: str, message: str, conversations: list | None = None):
        super().__init__(message)
        self.code, self.message, self.conversations = code, message, conversations


@dataclass(eq=False)
class Live:
    id: str
    user_id: str
    agent: str
    graph: object
    saved: bool = False
    title: str = ""
    requirements: dict = field(default_factory=dict)
    attachments: list = field(default_factory=list)  # public metadata of the conversation's attachments
    mcps_off: set = field(default_factory=set)
    effort: str | None = None  # the reasoning effort chosen for this conversation (providers/effort.py)
    last_active: float = field(default_factory=time.monotonic)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    socket: object = None

    @property
    def attachment_ids(self) -> list[str]:
        return [a["id"] for a in self.attachments]

    def config(self) -> dict:
        return {"configurable": {"thread_id": self.id}}


_live: dict[str, Live] = {}


def awake(conversation_id: str) -> Live | None:
    return _live.get(str(conversation_id))


def _valid_id(value) -> str | None:
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, TypeError):
        return None


# --- State ---------------------------------------------------------------------------------------------------


def _to_dict(message) -> dict:
    """{"role": "user", "content"} or {"role": "assistant", "content", "web_sources": [...]} (the web
    sources the answer cited, [] when none)."""
    if isinstance(message, HumanMessage):
        return {"role": "user", "content": message.content}
    sources = (message.additional_kwargs or {}).get("web_sources")
    return {"role": "assistant", "content": message.content,
            "web_sources": list(sources) if isinstance(sources, list) else []}


def _to_dicts(messages) -> list[dict]:
    return [_to_dict(m) for m in messages if isinstance(m, (HumanMessage, AIMessage))][-MAX_SAVED_MESSAGES:]


def _to_message(item: dict):
    if item["role"] == "user":
        return HumanMessage(content=item["content"])
    sources = item.get("web_sources")
    if isinstance(sources, list) and sources:
        return AIMessage(content=item["content"], additional_kwargs={"web_sources": sources})
    return AIMessage(content=item["content"])


def _to_messages(items) -> list:
    return [_to_message(i) for i in items]


async def _values(live: Live) -> dict:
    """The conversation's state in its agent's checkpointer ({} for a graph without one)."""
    if getattr(live.graph, "checkpointer", None) is None or not hasattr(live.graph, "aget_state"):
        return {}
    snapshot = await live.graph.aget_state(live.config())
    return snapshot.values or {}


async def history(live: Live) -> list[dict]:
    """The conversation's questions and answers, for the client after a (re)connect."""
    return _to_dicts((await _values(live)).get("messages") or [])[-MAX_HISTORY_SENT:]


def _forget(live: Live) -> None:
    """Drops it from memory (its state and attachments stay saved, if it was saved)."""
    _live.pop(live.id, None)
    checkpointer = getattr(live.graph, "checkpointer", None)
    if checkpointer is not None:
        try:
            checkpointer.delete_thread(live.id)
        except Exception:
            log.exception("Could not drop the state of conversation %s", live.id)
    attachment_store.drop(live.user_id, live.attachment_ids, live.id)


def _saved_effort(value) -> str | None:
    """A saved choice that is no longer a level falls back to no choice (the lowest)."""
    try:
        return effort.validate_choice(value)
    except ValueError:
        return None


async def _wake(row: dict, graph) -> Live:
    state = await asyncio.to_thread(service.state_of, row)
    live = Live(id=row["id"], user_id=str(row["user_id"]), agent=row["agent_key"], graph=graph, saved=True,
                title=service.title(row), requirements=row.get("requirements") or {},
                attachments=state.get("attachments") or [], mcps_off=set(state.get("mcps_off") or []),
                effort=_saved_effort(state.get("effort")))
    values = {"messages": _to_messages(state.get("messages") or []), **(state.get("extra") or {})}
    if getattr(graph, "checkpointer", None) is not None:
        await graph.aupdate_state(live.config(), values, as_node=LAST_NODE[live.agent])
    _live[live.id] = live
    return live


# --- Opening -----------------------------------------------------------------------------------------------


async def _take_over(live: Live, socket) -> None:
    old, live.socket = live.socket, socket
    if old is None or old is socket:
        return
    try:
        await old.send_text(json.dumps({"type": "error", "code": "conversation_taken_over", "content": TAKEN_OVER}))
        await old.close(code=4001, reason="Conversation opened elsewhere")
    except Exception:  # it was already closing
        pass


async def open_conversation(access, agent: str, graph, conversation_id, socket) -> tuple[Live, list[str]]:
    """A new conversation (conversation_id None) or the user's saved one, awake and bound to `socket`.
    Returns (conversation, warnings). Raises ConversationRefused."""
    if conversation_id is None:
        if service.enabled():
            try:
                saved = await asyncio.to_thread(service.list_for, access.user_id, agent)
            except Exception:
                log.exception("Could not count the user's conversations")
                raise ConversationRefused("conversations_unavailable", UNAVAILABLE) from None
            if len(saved) >= service.max_per_agent():
                raise ConversationRefused(
                    "conversation_limit", LIMIT.format(n=service.max_per_agent()),
                    [service.public(r, r["id"] in _live) for r in saved])
        live = Live(id=str(uuid.uuid4()), user_id=str(access.user_id), agent=agent, graph=graph, socket=socket)
        _live[live.id] = live
        return live, []

    conversation_id = _valid_id(conversation_id)
    live = _live.get(conversation_id) if conversation_id else None
    if live is not None and (live.user_id != str(access.user_id) or live.agent != agent):
        live = None
        conversation_id = None
    row = None
    if live is None:
        if not conversation_id or not service.enabled():
            raise ConversationRefused("conversation_not_found", NOT_FOUND)
        try:
            row = await asyncio.to_thread(service.get, conversation_id, access.user_id)
        except Exception:
            log.exception("Could not read conversation %s", conversation_id)
            raise ConversationRefused("conversations_unavailable", UNAVAILABLE) from None
        if row is None or row["agent_key"] != agent:
            raise ConversationRefused("conversation_not_found", NOT_FOUND)
    reqs = live.requirements if live else row.get("requirements") or {}
    problems, warnings, current = requirements.check(access, agent, reqs)
    if problems:
        raise ConversationRefused("conversation_unavailable", " ".join(problems))
    if live is None:
        try:
            live = await _wake(row, graph)
        except Exception:
            log.exception("Could not wake conversation %s", conversation_id)
            raise ConversationRefused("conversations_unavailable", UNAVAILABLE) from None
    live.requirements = current
    live.last_active = time.monotonic()
    await _take_over(live, socket)
    if live.saved:
        try:
            await asyncio.to_thread(service.touch, live.id, live.user_id, requirements=current)
        except Exception:
            log.exception("Could not record the reconnect to conversation %s", live.id)
    return live, warnings


async def ensure_awake(live: Live) -> Live:
    """Wakes the conversation again if it fell asleep while its socket stayed open."""
    if _live.get(live.id) is live:
        live.last_active = time.monotonic()
        return live
    if not live.saved:  # never saved: nothing to wake from, it starts again empty
        _live[live.id] = live
        return live
    row = await asyncio.to_thread(service.get, live.id, live.user_id)
    if row is None:
        raise ConversationRefused("conversation_not_found", NOT_FOUND)
    woken = await _wake(row, live.graph)
    woken.socket = live.socket
    return woken


async def load_attachments(live: Live) -> None:
    """Puts the conversation's attachments back in memory (after a sleep or a restart). One that can't be
    read is dropped from the conversation. Raises AttachmentError when the server can't hold them now."""
    missing = [a for a in live.attachments if attachment_store.get(live.user_id, a["id"]) is None]
    for meta in missing:
        record = await asyncio.to_thread(files.load, live.user_id, live.id, meta["id"])
        if record is None:
            live.attachments = [a for a in live.attachments if a["id"] != meta["id"]]
            continue
        attachment_store.claim([attachment_store.restore(live.user_id, record)], live.id)


async def keep_attachments(live: Live, attachments) -> None:
    """Saves the attachments newly used by the conversation with it (encrypted, in the bucket)."""
    known = set(live.attachment_ids)
    for attachment in attachments:
        if attachment.id in known:
            continue
        if service.enabled():
            await asyncio.to_thread(files.save, live.user_id, live.id, attachment_store.to_record(attachment))
        meta = attachment.public()
        meta.pop("expires_at", None)
        live.attachments.append(meta)
        known.add(attachment.id)


async def save(live: Live, question: str, used: dict) -> None:
    """After an answer: the conversation's state, what it used, and its attachments' ids."""
    live.last_active = time.monotonic()
    live.requirements = requirements.merge(live.requirements, used)
    if not service.enabled():
        return
    values = await _values(live)
    messages = _to_dicts(values.get("messages") or [])
    if not live.title:
        live.title = service.title_of(question)
    state = {"messages": messages, "extra": {k: values[k] for k in EXTRA_KEYS.get(live.agent, ()) if k in values},
             "attachments": live.attachments, "mcps_off": sorted(live.mcps_off),
             "effort": live.effort}
    await asyncio.to_thread(service.save, live.id, live.user_id, live.agent, live.title, state, live.requirements,
                            live.attachment_ids, len(messages), live.saved)
    live.saved = True


async def socket_closed(live: Live, socket) -> None:
    """The socket ended: a saved conversation stays awake until it sleeps; an unsaved one is forgotten
    (with any attachment files kept for it)."""
    if live.socket is socket:
        live.socket = None
    if live.socket is None and (not live.saved or not service.enabled()) and _live.get(live.id) is live:
        _forget(live)
        if live.attachments and service.enabled():
            await asyncio.to_thread(files.remove, live.user_id, live.id, live.attachment_ids)


# --- Deleting and sleeping ------------------------------------------------------------------------------------


async def delete(user_id, conversation_id) -> bool:
    conversation_id = _valid_id(conversation_id)
    if conversation_id is None:
        return False
    live = _live.get(conversation_id)
    if live is not None and live.user_id != str(user_id):
        live = None
    row = await asyncio.to_thread(service.get, conversation_id, user_id) if service.enabled() else None
    if live is None and row is None:
        return False
    if live is not None:
        socket, live.socket = live.socket, None
        _forget(live)
        if socket is not None:
            try:
                await socket.send_text(json.dumps({"type": "error", "code": "conversation_deleted", "content": DELETED}))
                await socket.close(code=4002, reason="Conversation deleted")
            except Exception:
                pass
        if row is None and live.attachments and service.enabled():
            await asyncio.to_thread(files.remove, live.user_id, live.id, live.attachment_ids)
    if row is not None:
        await asyncio.to_thread(service.delete, row)
    return True


def remove_attachment(user_id, attachment_id: str) -> bool:
    """The user removed an attachment: it leaves every conversation of theirs that has it."""
    found = False
    for live in [c for c in _live.values() if c.user_id == str(user_id) and attachment_id in c.attachment_ids]:
        live.attachments = [a for a in live.attachments if a["id"] != attachment_id]
        found = True
    if service.enabled():
        for row in service.with_attachment(user_id, attachment_id):
            files.remove(user_id, row["id"], [attachment_id])
            remaining = [a for a in row["attachment_ids"] if a != attachment_id]
            service.touch(row["id"], user_id, attachment_ids=remaining)
            found = True
    return found


def sleep_idle(now: float | None = None) -> int:
    """Conversations without a question for the sleep time leave memory. Returns how many."""
    now = time.monotonic() if now is None else now
    idle = [c for c in _live.values()
            if not c.lock.locked() and now - c.last_active >= service.sleep_seconds()
            and (c.saved or c.socket is None)]
    for live in idle:
        _forget(live)
    return len(idle)


async def delete_expired() -> int:
    if not service.enabled():
        return 0
    rows = await asyncio.to_thread(service.expired)
    for row in rows:
        live = _live.get(row["id"])
        if live is not None and live.lock.locked():
            continue  # answering right now: it is not idle
        if live is not None:
            _forget(live)
        await asyncio.to_thread(service.delete, row)
    return len(rows)


async def run_sweeper() -> None:
    """Started with the API: sleeps idle conversations and deletes expired ones, every SWEEP_SECONDS."""
    while True:
        try:
            sleep_idle()
            await delete_expired()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Conversation sweep failed")
        await asyncio.sleep(SWEEP_SECONDS)


def clear() -> None:
    """Tests only."""
    _live.clear()
