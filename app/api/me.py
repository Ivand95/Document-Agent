"""The signed-in user's own information."""
import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from agents.common import prompts as agent_prompts
from api import chat
from api.deps import get_access
from capabilities import gateway
from capabilities.code_tools import service as code_tools
from capabilities.skills import runtime as skills
from providers import agent_models
from rbac.model import Access

log = logging.getLogger("main")

router = APIRouter(prefix="/me")


@router.get("/mcps")
def my_mcps(access: Access = Depends(get_access)):
    """The MCP servers this user can use, for the chat's on/off switches (all on at the start of a
    conversation). Switch them off per conversation: WebSocket frame {"type": "mcp_toggle"}, or
    `disabled_mcps` in POST /chat."""
    return {"mcps": gateway.session_toggles(access)}


@router.get("/permissions")
def my_permissions(access: Access = Depends(get_access)):
    """Roles, agents, admin areas, document categories and capabilities this user may use. The UI uses it
    to decide which screens to show; every API call checks again on its own. `self_approval`: this user may
    approve or reject their own code tool uploads (a super_admin while ALLOW_SUPER_ADMIN_SELF_APPROVAL is
    on, for testing; recorded as self_approved)."""
    summary = access.summary()
    summary["self_approval"] = bool(access.is_super_admin and code_tools.self_approval_enabled())
    try:
        summary["capabilities"] = gateway.allowed_capabilities(access)
    except Exception:  # the registry is unreadable: show nothing rather than fail the whole page
        log.exception("Could not read the capability registry for /me/permissions")
        summary["capabilities"] = []
    return summary


def _skills_model(access: Access, model: str | None) -> str | None:
    """The model the skills are filtered for: the one asked for (it must be one the user may pick for the
    reports agent), else the model the reports agent uses for this user now, else None (no model filter:
    a user without the reports agent)."""
    if model is not None:
        try:
            model = agent_models.normalize(model)
        except ValueError:
            raise HTTPException(status_code=422, detail="Modelo no válido.")
        if "reports" not in _my_agents(access) or \
                model not in {m["model"] for m in agent_models.available(access, "reports")}:
            raise HTTPException(status_code=422, detail="No puedes usar ese modelo.")
        return model
    if "reports" not in _my_agents(access):
        return None
    try:
        return agent_models.resolve(access, "reports", "internal").model
    except agent_models.NoModel:
        return None


@router.get("/skills")
def my_skills(
    model: str | None = Query(None, min_length=3, max_length=200),
    disabled_mcps: list[str] = Query(default_factory=list, max_length=50),
    access: Access = Depends(get_access),
):
    """The skills this user can use now (enabled, granted, every capability they need usable by this
    user): name, description and output formats, for the UI. Filtered as the agent filters them:
    `disabled_mcps` (repeat the parameter) are the MCP servers switched off in the conversation, and a skill
    that needs one is left out; `model` is the model the conversation answers with (one of GET /me/models'
    reports models; default: the user's current reports model), and a skill whose tools that model may not
    read is left out. The answer names the model used for the filter (null: none)."""
    reader = _skills_model(access, model)
    session_off = frozenset(k for k in disabled_mcps if k)
    return {"model": reader, "disabled_mcps": sorted(session_off),
            "skills": [{"key": s.key, "name": s.name, "description": s.description, "version": s.version,
                        "output_formats": list(s.output_formats)}
                       for s in skills.available(access, reader, session_off)]}


@router.get("/starter-prompts")
def my_starter_prompts(access: Access = Depends(get_access)):
    """The suggested questions to show as buttons, per agent this user may use (WP14): the active prompt
    version's starter prompts for everyone plus those for the user's roles."""
    roles = access.role_keys
    out = {}
    for agent in agent_prompts.AGENTS:
        if chat.agent_allowed(access, agent):
            out[agent] = agent_prompts.starters_for(agent, roles)
    return {"starter_prompts": out}


AgentKey = Literal["documents", "reports"]


class ModelChoice(BaseModel):
    model: str = Field(min_length=3, max_length=200)


def _my_agents(access: Access) -> list[str]:
    return [a for a in agent_models.AGENTS if access.can("use", "agent", a)]


def _agent_or_403(access: Access, agent: str) -> None:
    if agent not in _my_agents(access):
        raise HTTPException(status_code=403, detail="No tienes permiso para usar este asistente.")


@router.get("/models")
def my_models(access: Access = Depends(get_access)):
    """Per agent the user may use (documents, reports; the assistant uses both): their own choice, the model
    they get now for internal data and why (source: user | department | role | env), the environment
    default, and the models they may pick (with the most restricted data each may read, and the reasoning
    efforts a conversation may pick on each: `efforts`, lowest first, "auto" last when allowed; the effort
    itself is chosen per conversation, see the chat API). A conversation
    whose data a model may not read moves on to the next candidate for that answer."""
    return {"agents": agent_models.my_models(access, _my_agents(access)), "order": list(agent_models.SOURCES)}


@router.put("/models/{agent}")
def choose_model(agent: AgentKey, request: ModelChoice, access: Access = Depends(get_access)):
    """Sets the user's own default model for the agent, among the ones GET /me/models lists."""
    _agent_or_403(access, agent)
    try:
        model = agent_models.set_preference(access, agent, request.model)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return {"agent": agent, "model": model}


@router.delete("/models/{agent}", status_code=204)
def clear_model(agent: AgentKey, access: Access = Depends(get_access)):
    """Back to the admin default (or the environment's)."""
    _agent_or_403(access, agent)
    agent_models.clear_preference(access, agent)
    return Response(status_code=204)
