"""Chat endpoints: stateless POST /chat and the WebSocket conversations (assistant, documents, reports, audio)."""

import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from jose import JWTError
from langchain_core.messages import HumanMessage

from api import attachments as chat_attachments
from api.attachments import AttachmentRefused
from agents.reports import limits as report_limits
from api.deps import get_access, get_current_user_claims
from attachments import store as attachment_store
from attachments.extract import AttachmentError
from conversations import manager as conversations
from conversations import requirements
from capabilities import gateway
from core import llm
from core.security import MAX_MESSAGE_CHARS, decode_token, origin_allowed
from providers import effort
from models.chat_request import ChatRequest
from rbac import service as rbac
from rbac.model import Access

log = logging.getLogger("main")

router = APIRouter()

_app_graph = None
_app_audio_graph = None
_app_reports_graph = None
_app_assistant_graph = None

ASSISTANT = "assistant"
# The agents the assistant combines: a user may use it with `use` on either, and gets the paths they have
ASSISTANT_PATHS = ("documents", "reports")

INTERNAL_ERROR = "Ocurrió un error interno. Código: {cid}"
UNAVAILABLE = "No se pudieron comprobar tus permisos. Intenta de nuevo en unos minutos."
NO_LONGER_ALLOWED = "Ya no tienes acceso a este asistente."
NOT_ALLOWED = "No tienes permiso para usar este asistente."
SESSION_EXPIRED = "Tu sesión expiró. Inicia sesión de nuevo."
# A JSON frame carries the message plus a few small fields
MAX_FRAME_CHARS = MAX_MESSAGE_CHARS * 2 + 512
# How long a freshly opened socket may wait before sending its {"type": "auth"} frame
AUTH_TIMEOUT_SECONDS = 10


def get_app_graph():
    global _app_graph
    if _app_graph is None:
        from agents.documents.graph import app_graph

        _app_graph = app_graph
    return _app_graph


def get_app_audio_graph():
    global _app_audio_graph
    if _app_audio_graph is None:
        from agents.audio.graph import app_audio_graph

        _app_audio_graph = app_audio_graph
    return _app_audio_graph


def get_app_reports_graph():
    global _app_reports_graph
    if _app_reports_graph is None:
        from agents.reports.graph import app_reports_graph

        _app_reports_graph = app_reports_graph
    return _app_reports_graph


def get_app_assistant_graph():
    global _app_assistant_graph
    if _app_assistant_graph is None:
        from agents.assistant.graph import app_assistant_graph

        _app_assistant_graph = app_assistant_graph
    return _app_assistant_graph


async def warm_up_graphs():
    for loader in (get_app_graph, get_app_audio_graph, get_app_reports_graph, get_app_assistant_graph):
        try:
            await asyncio.to_thread(loader)
        except Exception:
            log.exception("Could not preload %s; it will load on first use", loader.__name__)


def assistant_paths(access: Access) -> list[str]:
    return [p for p in ASSISTANT_PATHS if access.can("use", "agent", p)]


def agent_allowed(access: Access, agent_id: str) -> bool:
    if agent_id == ASSISTANT:
        return bool(assistant_paths(access))
    return access.can("use", "agent", agent_id)


def agent_inputs(message: str, claims: dict, access: Access, audio: bool = False, reports: bool = False,
                 documents: bool = True) -> dict:
    """Graph input. Document categories come from RBAC (deny by default: an empty list finds nothing);
    documents=False (an assistant user without the documents agent) searches none."""
    if reports:
        return {"messages": [HumanMessage(content=message)]}
    inputs = {
        "messages": [HumanMessage(content=message)],
        "user_department": claims.get("department") or "",
        "position": claims.get("position") or "",
    }
    if not audio:
        inputs["allowed_categories"] = access.doc_categories() if documents else []
    return inputs


@router.post("/chat")
async def chat_endpoint(
    request: ChatRequest,
    claims: dict = Depends(get_current_user_claims),
    access: Access = Depends(get_access),
):
    """
    Authorized, stateless endpoint (use the WebSocket for conversations).
    Needs `use` on the documents agent; searches only the categories RBAC allows.
    """
    if not access.can("use", "agent", "documents"):
        raise HTTPException(status_code=403, detail=NO_LONGER_ALLOWED)
    department = claims["department"]
    log.info("Chat request from department '%s' (%d chars)", department, len(request.message))

    try:
        attachments = chat_attachments.resolve(access, chat_attachments.valid_ids(request.attachments))
    except AttachmentRefused as e:
        raise HTTPException(status_code=e.status, detail=e.message) from None

    inputs = agent_inputs(request.message, claims, access)
    # The graph has a checkpointer, so every call needs a thread id; a fresh one keeps this stateless.
    # disabled_mcps: MCP servers switched off for this request (agents that use tools leave them out)
    config = {"configurable": {"thread_id": str(uuid.uuid4()), "access": access, "claims": claims,
                               "disabled_mcps": sorted({k for k in request.disabled_mcps if isinstance(k, str)}),
                               **attachment_config(access, attachments)}}

    with llm.usage_context(user_id=access.user_id, agent_key="documents"), effort.effort_context(request.effort):
        result = await get_app_graph().ainvoke(inputs, config=config)

    return {"response": result["answer"], "department_context_used": department}


def attachment_config(access: Access, attachments) -> dict:
    """The graph reads the attachments from the store by these ids (their content never goes in the state)."""
    if not attachments:
        return {}
    return {"attachments": [a.id for a in attachments], "user_id": access.user_id}


# --- WebSocket chat (documents and audio share the same protocol) ---


def parse_frame(data: str) -> dict:
    """JSON frames are dicts; anything else is a plain-text message."""
    try:
        parsed = json.loads(data)
    except json.JSONDecodeError:
        return {"message": data}
    return parsed if isinstance(parsed, dict) else {"message": data}


# The "code" of the WebSocket error frames, so the UI can react without reading the Spanish text
class ErrorCode:
    SESSION_EXPIRED = "session_expired"
    UNAVAILABLE = "unavailable"  # permissions or the conversation store could not be read: try again
    NOT_ALLOWED = "not_allowed"  # the user may no longer use this agent
    INTERNAL = "internal_error"  # the content carries a reference code for support
    MESSAGE_EMPTY = "message_empty"
    MESSAGE_TOO_LONG = "message_too_long"
    INVALID_EFFORT = "invalid_effort"
    TOOL_NOT_AVAILABLE = "tool_not_available"  # mcp_toggle on an MCP server this conversation doesn't offer
    TOOLS_UNAVAILABLE = "tools_unavailable"  # the MCP servers could not be listed
    ATTACHMENTS_NOT_SUPPORTED = "attachments_not_supported"  # audio chat
    REPORT_RATE_LIMITED = "report_rate_limited"  # the reports per hour limit
    # Attachments: AttachmentRefused.code / AttachmentError.code (attachments_invalid, attachments_too_many,
    # attachments_not_allowed, attachment_missing, attachment_invalid, attachment_limit, attachments_busy)


async def send_error(websocket: WebSocket, content: str, code: str | None = None):
    frame = {"type": "error", "content": content}
    if code:
        frame["code"] = code
    await websocket.send_text(json.dumps(frame))


async def socket_access(claims: dict) -> Access | None:
    """The token user's access, or None if they aren't a registered, active user. Raises on database errors."""
    user_id = claims.get("user_id")
    if not user_id:
        return None
    access = await asyncio.to_thread(rbac.access_for, user_id)
    if access is None or not access.active:
        return None
    return access


async def mcp_frame(websocket: WebSocket, frame: dict, access: Access, mcps_off: set) -> None:
    """{"type": "mcps"} lists the user's MCP servers and whether each is on in this conversation;
    {"type": "mcp_toggle", "key": "<capability key>", "enabled": false|true} switches one. Both answer
    {"type": "mcps", "mcps": [{"key", "name", "description", "enabled"}]}. Only MCP servers can be
    switched; the choice lasts for this connection (conversation) only."""
    available = await asyncio.to_thread(gateway.session_toggles, access, frozenset(mcps_off))
    if frame.get("type") == "mcp_toggle":
        key, enabled = frame.get("key"), frame.get("enabled")
        if not isinstance(enabled, bool) or key not in {m["key"] for m in available}:
            await send_error(websocket, "Esa herramienta no está disponible en esta conversación.",
                             ErrorCode.TOOL_NOT_AVAILABLE)
            return
        (mcps_off.discard if enabled else mcps_off.add)(key)
        available = [{**m, "enabled": m["key"] not in mcps_off} for m in available]
    await websocket.send_text(json.dumps({"type": "mcps", "mcps": available}))

class SocketRefused(Exception):
    """The connection must be closed with this code and reason (for the log), after telling the user `message`."""

    def __init__(self, code: int, reason: str, message: str = SESSION_EXPIRED,
                 error_code: str = ErrorCode.SESSION_EXPIRED):
        super().__init__(reason)
        self.code, self.reason, self.message, self.error_code = code, reason, message, error_code


async def refuse_socket(websocket: WebSocket, refused: SocketRefused):
    """Sends the user-facing error and closes; a client that already left is not an error."""
    try:
        await send_error(websocket, refused.message, refused.error_code)
        await websocket.close(code=refused.code, reason=refused.reason)
    except (WebSocketDisconnect, RuntimeError):
        pass


async def receive_auth_frame(websocket: WebSocket) -> dict:
    """The first frame, which must be {"type": "auth", "token": "<jwt>"} (optionally with "conversation_id")
    and arrive in time."""
    try:
        data = await asyncio.wait_for(websocket.receive_text(), timeout=AUTH_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        raise SocketRefused(1008, "Authentication timeout")
    except KeyError:  # a binary frame has no text
        raise SocketRefused(1008, "Could not validate credentials")
    if len(data) > MAX_FRAME_CHARS:
        raise SocketRefused(1008, "Could not validate credentials")
    frame = parse_frame(data)
    token = frame.get("token")
    if frame.get("type") != "auth" or not isinstance(token, str) or not token:
        raise SocketRefused(1008, "Could not validate credentials")
    return frame


async def authorize_socket(token: str, agent_id: str) -> tuple[dict, Access]:
    """Connect-time checks: a valid token with department and position, of an active user who may use the agent."""
    try:
        claims = decode_token(token)
    except JWTError:
        raise SocketRefused(1008, "Could not validate credentials")
    if claims.get("department") is None or claims.get("position") is None:
        raise SocketRefused(1008, "Token missing department or position scope")

    # RBAC: the user must be active and allowed to use this agent (calls: managers and audio_user by default)
    try:
        access = await socket_access(claims)
    except Exception:
        log.exception("Could not load permissions (WebSocket connect)")
        raise SocketRefused(1011, "Could not check permissions", UNAVAILABLE, ErrorCode.UNAVAILABLE)
    if access is None:
        raise SocketRefused(1008, "Could not validate credentials")
    if not agent_allowed(access, agent_id):
        raise SocketRefused(1008, f"Not authorized for {agent_id} conversations", NOT_ALLOWED,
                            ErrorCode.NOT_ALLOWED)
    return claims, access


RATE_LIMITED = "Alcanzaste el máximo de {n} informes por hora. Intenta de nuevo más tarde."


def report_answer(report: dict) -> dict:
    """The report agent's extra answer fields: sources (tool, operation and period of each output used),
    figures it could not check, and the generated file (WP11; null until then)."""
    return {"sources": report.get("sources") or [], "unverified": report.get("unverified") or [],
            "file": report.get("file"), "format": report.get("format"), "skill": report.get("skill")}


def ready_frame(live, history: list, warnings: list) -> dict:
    return {"type": "ready", "conversation_id": live.id, "history": history, "warnings": warnings,
            "attachments": live.attachments, "effort": live.effort}


def effort_choice(frame: dict, current: str | None) -> str | None:
    """The conversation's effort after this frame: its "effort" when it has one (null clears the choice),
    else the current one. Raises ValueError."""
    return effort.validate_choice(frame["effort"]) if "effort" in frame else current


def used_by_answer(agent_id: str, result: dict, live) -> dict:
    """What this answer used, for the conversation's reconnect checks."""
    attachments = bool(live.attachments)
    if agent_id == ASSISTANT:
        used = (result.get("result") or {}).get("used") or {}
        return requirements.used(agent_id, models=used.get("models") or (), capabilities=used.get("capabilities") or (),
                                 data_class=result.get("history_data_class"), attachments=attachments)
    if agent_id == "reports":
        report = result.get("report") or {}
        return requirements.used(agent_id, model=report.get("model"), capabilities=report.get("capabilities") or (),
                                 data_class=result.get("history_data_class"), attachments=attachments)
    if agent_id == "documents":
        answer = result.get("answer") if isinstance(result.get("answer"), dict) else {}
        return requirements.used(agent_id, model=answer.get("model"), data_class=result.get("history_data_class"),
                                 attachments=attachments)
    return requirements.used(agent_id, attachments=attachments)


def report_quota(access: Access, limits: dict):
    """For the assistant: counts one report when the router picks the reports path."""
    def take() -> str | None:
        if report_limits.take_request(access.user_id, limits["reports_per_hour"]):
            return None
        return RATE_LIMITED.format(n=limits["reports_per_hour"])
    return take


def assistant_answer(result: dict) -> dict:
    """The assistant's answer fields: mode (documents | reports | chat), content as the agent of that path
    gives it (documents: the answer object with its references; reports and chat: Markdown text), the
    report fields on report turns, and the models it used."""
    out = result.get("result") or {}
    mode = out.get("mode") or "chat"
    fields = {"mode": mode, "content": out.get("content") or "", "models": (out.get("used") or {}).get("models") or []}
    if mode == "reports":
        fields.update(report_answer(out.get("report") or {}))
    if out.get("code"):  # a refusal the UI can recognise, e.g. report_rate_limited
        fields["code"] = out["code"]
    return fields


def model_notice(agent_id: str, result: dict) -> dict | None:
    """The answer's notice that the user's chosen model was not used (agent_models.model_notice), or None."""
    if agent_id == ASSISTANT:
        out = result.get("result") or {}
        if out.get("mode") == "reports":
            return (out.get("report") or {}).get("model_notice")
        content = out.get("content")
        return content.get("model_notice") if isinstance(content, dict) else None
    if agent_id == "reports":
        return (result.get("report") or {}).get("model_notice")
    answer = result.get("answer")
    return answer.get("model_notice") if isinstance(answer, dict) else None


async def chat_socket(websocket: WebSocket, get_graph, agent_id: str):
    """
    Client connects to: ws://host/ws/chat/assistant (or /ws/chat, /ws/chat/audio, /ws/chat/reports), with no
    token in the URL (URLs end up in access logs). Its first frame must be {"type": "auth", "token": "<jwt>"}, sent within
    AUTH_TIMEOUT_SECONDS. Add "conversation_id" to go back to a saved conversation (GET /chat/conversations
    lists them); without it a new conversation starts. The server answers
    {"type": "ready", "conversation_id", "history": [{"role", "content"}], "warnings": [...], "attachments": [...]}
    (assistant entries of the history also carry "web_sources": the web sources that answer cited, [] if none),
    or sends {"type": "error", "content", "code"?} and closes the socket (1008, or 1011 when permissions
    can't be loaded). Codes: conversation_limit (with "conversations": the user's saved ones; delete one with
    DELETE /chat/conversations/{id}), conversation_not_found, conversation_unavailable (the user no longer
    has a model, tool or feature the conversation used), conversations_unavailable. A conversation open in
    another socket is moved to the new one: the old one gets code conversation_taken_over and is closed (4001).
    The token is checked again before every message (expiry, revocation, permissions).
    A client renews it without reconnecting by sending another {"type": "auth", "token": "<new token>"}.
    MCP servers can be switched off for this conversation with {"type": "mcp_toggle"} (see mcp_frame).
    Reasoning effort, per conversation (providers/effort.py): {"type": "effort", "effort": "<level>" | "auto"
    | null} sets it (answer {"type": "effort", "effort"}), and so does an "effort" field in a message frame.
    null (the default) is the lowest level each model allows; GET /me/models lists each model's levels.
    The ready frame carries the conversation's choice ("effort"), kept with it.
    Every chat but audio: a message frame may name files uploaded to POST /chat/attachments,
    {"message": "...", "attachments": ["<id>"]}; they stay in the conversation (kept with it until it is
    deleted), and every answer lists them ("attachments").
    Every answer carries the conversation_id. See conversations/ for how long conversations are kept.
    Every chat but audio: the answer's "model_notice" is null, or {"model", "preferred", "reason":
    "data_class" | "unavailable", "data_class", "message"} when the user's chosen model could not be used
    (the note is no longer in the answer text).
    Error frames during the conversation carry a "code" too (ErrorCode, and the attachment codes).
    Reports chat: while it works the server sends {"type": "progress", "stage": "...", "content": "..."}
    frames, and the answer adds sources, unverified, file, format and skill (see report_answer).
    Assistant chat (/ws/chat/assistant: documents and reports in one conversation, for users with either
    agent): the answer adds mode and models (see assistant_answer); report turns send progress frames and
    the report fields too.
    """
    if not origin_allowed(websocket.headers.get("origin")):
        await websocket.close(code=1008, reason="Origin not allowed")
        return

    audio, reports, assistant = agent_id == "audio", agent_id == "reports", agent_id == ASSISTANT
    await websocket.accept()
    try:
        first = await receive_auth_frame(websocket)
        token = first["token"]
        claims, access = await authorize_socket(token, agent_id)
    except SocketRefused as refused:
        await refuse_socket(websocket, refused)
        return
    except WebSocketDisconnect:
        return
    department, position = claims["department"], claims["position"]

    try:
        graph = await asyncio.to_thread(get_graph)
        live, warnings = await conversations.open_conversation(access, agent_id, graph, first.get("conversation_id"),
                                                               websocket)
        history = await conversations.history(live)
    except conversations.ConversationRefused as refused:
        frame = {"type": "error", "code": refused.code, "content": refused.message}
        if refused.conversations is not None:
            frame["conversations"] = refused.conversations
        try:
            await websocket.send_text(json.dumps(frame))
            await websocket.close(code=1008, reason=refused.code)
        except (WebSocketDisconnect, RuntimeError):
            pass
        return
    except Exception:
        log.exception("Could not open a conversation")
        await refuse_socket(websocket, SocketRefused(1011, "Could not open the conversation", UNAVAILABLE,
                                                               ErrorCode.UNAVAILABLE))
        return
    try:
        await websocket.send_text(json.dumps(ready_frame(live, history, warnings)))
    except (WebSocketDisconnect, RuntimeError):
        await conversations.socket_closed(live, websocket)
        return  # the client left during the handshake

    log.info("WS accepted for department '%s' (conversation %s, agent %s)", department, live.id, agent_id)

    try:
        while True:
            data = await websocket.receive_text()
            cid = uuid.uuid4().hex[:8]  # lets a user report an error without exposing details

            if len(data) > MAX_FRAME_CHARS:
                await send_error(websocket, f"El mensaje es demasiado largo (máximo {MAX_MESSAGE_CHARS} caracteres).",
                                 ErrorCode.MESSAGE_TOO_LONG)
                continue

            frame = parse_frame(data)

            # Expired or revoked tokens end the conversation
            try:
                claims = decode_token(token)
            except JWTError:
                if frame.get("type") != "auth":
                    await send_error(websocket, SESSION_EXPIRED, ErrorCode.SESSION_EXPIRED)
                    await websocket.close(code=1008)
                    return

            if frame.get("type") == "auth":
                try:
                    renewed = decode_token(str(frame.get("token", "")))
                except JWTError:
                    await send_error(websocket, SESSION_EXPIRED, ErrorCode.SESSION_EXPIRED)
                    await websocket.close(code=1008)
                    return
                same_user = renewed.get("sub") == claims.get("sub") and renewed.get("user_id") == claims.get("user_id")
                if not same_user or renewed.get("department") is None or renewed.get("position") is None:
                    await websocket.close(code=1008, reason="Could not validate credentials")
                    return
                token, claims = frame["token"], renewed
                department, position = renewed["department"], renewed["position"]
                continue

            if live.socket is not websocket:
                return  # the conversation moved to another socket (it was told so and closed)

            if frame.get("type") == "effort":
                try:
                    live.effort = effort_choice(frame, live.effort)
                except ValueError as e:
                    await send_error(websocket, str(e), ErrorCode.INVALID_EFFORT)
                    continue
                await websocket.send_text(json.dumps({"type": "effort", "effort": live.effort}))
                continue

            if frame.get("type") in ("mcps", "mcp_toggle"):
                try:
                    access = await socket_access(claims)
                    if access is None:
                        await websocket.close(code=1008, reason="Could not validate credentials")
                        return
                    await mcp_frame(websocket, frame, access, live.mcps_off)
                except Exception:
                    log.exception("[%s] could not list the MCP servers", cid)
                    await send_error(websocket, UNAVAILABLE, ErrorCode.TOOLS_UNAVAILABLE)
                continue

            user_message = frame.get("message")
            if not isinstance(user_message, str) or not user_message.strip():
                await send_error(websocket, "Mensaje vacío.", ErrorCode.MESSAGE_EMPTY)
                continue
            if len(user_message) > MAX_MESSAGE_CHARS:
                await send_error(websocket, f"El mensaje es demasiado largo (máximo {MAX_MESSAGE_CHARS} caracteres).",
                                 ErrorCode.MESSAGE_TOO_LONG)
                continue
            try:
                chosen_effort = effort_choice(frame, live.effort)
            except ValueError as e:
                await send_error(websocket, str(e), ErrorCode.INVALID_EFFORT)
                continue

            # Permissions are checked again for every question (cached for RBAC_CACHE_SECONDS), so a
            # disabled user or a revoked agent stops working without waiting for the token to expire
            try:
                access = await socket_access(claims)
            except Exception:
                log.exception("[%s] could not load permissions", cid)
                await send_error(websocket, UNAVAILABLE, ErrorCode.UNAVAILABLE)
                continue
            if access is None or not agent_allowed(access, agent_id):
                await send_error(websocket, NO_LONGER_ALLOWED, ErrorCode.NOT_ALLOWED)
                await websocket.close(code=1008)
                return

            # A conversation that slept while the socket stayed open comes back from the database
            try:
                live = await conversations.ensure_awake(live)
            except conversations.ConversationRefused as refused:
                await send_error(websocket, refused.message, refused.code)
                await websocket.close(code=1008)
                return
            except Exception:
                log.exception("[%s] could not wake conversation %s", cid, live.id)
                await send_error(websocket, conversations.UNAVAILABLE, ErrorCode.UNAVAILABLE)
                continue

            async with live.lock:
                live.effort = chosen_effort
                attachments = []
                if not audio:
                    try:
                        await conversations.load_attachments(live)
                        attachments = chat_attachments.resolve(
                            access, chat_attachments.valid_ids(frame.get("attachments")), live.attachment_ids)
                        attachment_store.claim(attachments, live.id)
                        await conversations.keep_attachments(live, attachments)
                    except (AttachmentRefused, AttachmentError) as e:
                        await send_error(websocket, e.message, e.code)
                        continue
                    except Exception:
                        log.exception("[%s] could not load or keep the conversation's attachments", cid)
                        await send_error(websocket, conversations.UNAVAILABLE, ErrorCode.UNAVAILABLE)
                        continue
                elif frame.get("attachments"):
                    await send_error(websocket, "Esta conversación no admite archivos adjuntos.",
                                     ErrorCode.ATTACHMENTS_NOT_SUPPORTED)
                    continue

                async def progress(stage: str, content: str):
                    await websocket.send_text(json.dumps({"type": "progress", "stage": stage, "content": content}))

                # The agents on the model gateway need the user's access (models, tools, data classes)
                run = {} if audio else {"access": access, "claims": claims}
                paths = assistant_paths(access) if assistant else []
                if reports:
                    limits = report_limits.for_user(access)
                    if not report_limits.take_request(access.user_id, limits["reports_per_hour"]):
                        await send_error(websocket, RATE_LIMITED.format(n=limits["reports_per_hour"]),
                                         ErrorCode.REPORT_RATE_LIMITED)
                        continue
                    run.update({"max_tool_calls": limits["max_tool_calls"], "progress": progress})
                elif assistant:
                    run.update({"paths": paths, "progress": progress})
                    if "reports" in paths:
                        limits = report_limits.for_user(access)
                        run.update({"max_tool_calls": limits["max_tool_calls"],
                                    "report_quota": report_quota(access, limits)})

                # The question itself is not logged: it can contain member data
                log.info("[%s] question from department '%s' (%d chars, %d attachments)", cid, department,
                         len(user_message), len(attachments))

                inputs = agent_inputs(user_message, claims, access, audio, reports,
                                      documents=not assistant or "documents" in paths)
                # Agents that use tools read disabled_mcps and leave those servers out (gateway session_off)
                config = {"configurable": {"thread_id": live.id, "conversation_id": live.id,
                                           "disabled_mcps": sorted(live.mcps_off),
                                           **attachment_config(access, attachments), **run}}

                try:
                    with llm.usage_context(user_id=access.user_id, agent_key=agent_id), \
                            effort.effort_context(live.effort):
                        result = await graph.ainvoke(inputs, config=config)
                except Exception:
                    log.exception("[%s] agent failed", cid)
                    await send_error(websocket, INTERNAL_ERROR.format(cid=cid), ErrorCode.INTERNAL)
                    continue

                try:
                    await conversations.save(live, user_message, used_by_answer(agent_id, result, live))
                except Exception:  # the answer is still sent; the conversation is saved again after the next one
                    log.exception("[%s] could not save conversation %s", cid, live.id)

            if reports:
                result = {"answer": result["report"]["answer"], "report": result["report"]}
            elif assistant:
                result = {**result, "answer": (result.get("result") or {}).get("content") or ""}
            answer = {
                "type": "answer",
                "conversation_id": live.id,
                "content": result.get("answer", "No answer could be generated."),
                "department_context": department,
                "position_context": position,
                "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
            }
            if reports:
                answer.update(report_answer(result["report"]))
            elif assistant:
                answer.update(assistant_answer(result))
            if not audio:
                # The user's chosen model could not be used for this answer (null otherwise); the UI shows
                # its message next to «Modelo: …»
                answer["model_notice"] = model_notice(agent_id, result)
                # The files this conversation still has (one that was removed is no longer listed)
                answer["attachments"] = [a.public() for a in attachments]
            await websocket.send_text(json.dumps(answer))

    except WebSocketDisconnect:
        log.info("Client from department '%s' disconnected (conversation %s)", department, live.id)
    except Exception:
        log.exception("Unexpected WebSocket error (conversation %s)", live.id)
        try:
            await send_error(websocket, INTERNAL_ERROR.format(cid=live.id[:8]), ErrorCode.INTERNAL)
        except RuntimeError:
            pass  # the client is already gone
        finally:
            await websocket.close(code=1011)
    finally:
        await conversations.socket_closed(live, websocket)


@router.websocket("/ws/chat")
async def websocket_chat(websocket: WebSocket):
    await chat_socket(websocket, get_app_graph, "documents")


@router.websocket("/ws/chat/audio")
async def websocket_chat_audio(websocket: WebSocket):
    await chat_socket(websocket, get_app_audio_graph, "audio")


@router.websocket("/ws/chat/reports")
async def websocket_chat_reports(websocket: WebSocket):
    """The report agent (WP12): needs `use` on the agent `reports`."""
    await chat_socket(websocket, get_app_reports_graph, "reports")


@router.websocket("/ws/chat/assistant")
async def websocket_chat_assistant(websocket: WebSocket):
    """The assistant (documents and reports in one conversation): needs `use` on either agent, and offers
    the paths the user has."""
    await chat_socket(websocket, get_app_assistant_graph, ASSISTANT)
