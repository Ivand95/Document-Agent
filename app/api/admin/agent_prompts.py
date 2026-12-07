"""Admin API for the agents' prompts (WP14): versions, preview, try, activate, roll back.

Everything needs `admin` on the `agent_prompts` admin area (the admin role; super_admin has every area).
Only each agent's instructions, its role addenda and its starter prompts are edited; the rest of the
system prompt (safety rules, the JSON fields the code reads) is fixed in code (agents/common/prompts.py).
A version never changes once saved: save a new one, preview it, try it with a question, activate it.
Rolling back is activating an earlier version.
"""
import asyncio
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from agents.common import prompts
from agents.reports import limits as report_limits
from api import chat
from api.deps import get_access, require
from core import llm
from core.security import MAX_MESSAGE_CHARS
from rbac import audit
from rbac.model import Access

router = APIRouter(prefix="/admin/agent-prompts")

require_prompts_admin = require("admin", "admin_area", "agent_prompts")

AgentKey = Literal["documents", "reports", "assistant", "audio"]
GRAPHS = {"documents": chat.get_app_graph, "audio": chat.get_app_audio_graph,
          "reports": chat.get_app_reports_graph, "assistant": chat.get_app_assistant_graph}


class VersionCreate(BaseModel):
    instructions: str = Field(max_length=prompts.MAX_INSTRUCTIONS + 1000)
    role_addenda: dict[str, str] = Field(default_factory=dict)
    starter_prompts: list = Field(default_factory=list)
    notes: str | None = None
    activate: bool = False


class TryRequest(BaseModel):
    message: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)


def by(claims: dict) -> str:
    return claims.get("sub") or claims.get("user_id") or "?"


def version_or_404(version_id) -> dict:
    version = prompts.get_version(version_id)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada.")
    return version


def _public(row: dict, active_id: str | None) -> dict:
    return {**row, "id": str(row["id"]), "active": str(row["id"]) == active_id}


def _active_id(agent: str) -> str | None:
    row = prompts.active_row(agent)
    return str(row["version_id"]) if row else None


@router.get("")
def list_agents(_claims: dict = Depends(require_prompts_admin)):
    """Each agent with its active version and how many versions it has."""
    agents = []
    for key, name in prompts.AGENTS.items():
        versions, active_id = prompts.list_versions(key), _active_id(key)
        active = next((v for v in versions if str(v["id"]) == active_id), None)
        agents.append({"agent_key": key, "name": name, "versions": len(versions),
                       "active_version": active["version"] if active else None,
                       "active_source": active.get("source") if active else None,
                       "newer_versions": [v["version"] for v in versions
                                          if active and v["version"] > active["version"]]})
    return {"agents": agents}


@router.get("/{agent}")
def agent_versions(agent: AgentKey, _claims: dict = Depends(require_prompts_admin)):
    active_id = _active_id(agent)
    return {"agent_key": agent, "name": prompts.AGENTS[agent], "active_version_id": active_id,
            "versions": [_public(v, active_id) for v in prompts.list_versions(agent)]}


@router.post("/{agent}/versions", status_code=201)
def create_version(agent: AgentKey, request: VersionCreate, claims: dict = Depends(require_prompts_admin)):
    """A new version (inactive unless activate=true). 422 lists every problem."""
    try:
        row = prompts.create_version(agent, request.instructions, request.role_addenda, request.starter_prompts,
                                     request.notes, claims.get("user_id"), by(claims))
    except prompts.PromptError as e:
        raise HTTPException(status_code=422, detail={"problems": e.problems}) from None
    audit.record(claims, "agent_prompt.create", "agent", agent,
                 details={"version": row["version"], "sha256": row["sha256"],
                          "roles": sorted(row["role_addenda"]), "starters": len(row["starter_prompts"])})
    if request.activate:
        _activate(row, claims)
    return _public(row, _active_id(agent))


@router.get("/versions/{version_id}/preview")
def preview(version_id: uuid.UUID, roles: list[str] = Query(default=[]),
            _claims: dict = Depends(require_prompts_admin)):
    """The whole system prompt this version makes for a user with these roles (placeholders where each
    run puts its data), and the starter prompts those roles see."""
    prompt = prompts.from_row(version_or_404(version_id))
    return {"agent_key": prompt.agent_key, "version": prompt.version, "roles": sorted(set(roles)),
            "system_prompt": prompts.preview(prompt, roles), "starter_prompts": prompt.starters(roles)}


def _activate(version: dict, claims: dict) -> None:
    previous = prompts.activate(version, by(claims))
    previous_version = None
    if previous:
        row = prompts.get_version(previous["version_id"])
        previous_version = row["version"] if row else None
    audit.record(claims, "agent_prompt.activate", "agent", version["agent_key"],
                 details={"version": version["version"], "previous_version": previous_version})


@router.post("/versions/{version_id}/activate")
def activate(version_id: uuid.UUID, claims: dict = Depends(require_prompts_admin)):
    """Makes this version the agent's active one (an earlier version: a rollback). Running conversations
    pick it up within CAPABILITY_CACHE_SECONDS."""
    version = version_or_404(version_id)
    _activate(version, claims)
    return _public(version, str(version["id"]))


@router.post("/versions/{version_id}/try")
async def try_version(version_id: uuid.UUID, request: TryRequest, claims: dict = Depends(require_prompts_admin),
                      access: Access = Depends(get_access)):
    """Answers one question with this version (active or not), as the admin: with their own permissions,
    models, data and limits, without saving a conversation. The admin must be allowed to use the agent.
    The question isn't logged or audited, only that the version was tried."""
    version = version_or_404(version_id)
    agent = version["agent_key"]
    if not chat.agent_allowed(access, agent):
        raise HTTPException(status_code=403, detail="Para probarlo necesitas poder usar este asistente.")
    if claims.get("department") is None or claims.get("position") is None:
        raise HTTPException(status_code=403, detail="Tu sesión no tiene departamento o cargo.")
    prompt = prompts.from_row(version)
    run = {"thread_id": str(uuid.uuid4()), "prompt_version": prompt, "prompt_roles": access.role_keys}
    paths = []
    if agent != "audio":
        run.update({"access": access, "claims": claims})
    if agent == "reports":
        limits = report_limits.for_user(access)
        if not report_limits.take_request(access.user_id, limits["reports_per_hour"]):
            raise HTTPException(status_code=429, detail=chat.RATE_LIMITED.format(n=limits["reports_per_hour"]))
        run["max_tool_calls"] = limits["max_tool_calls"]
    elif agent == "assistant":
        paths = chat.assistant_paths(access)
        run["paths"] = paths
        if "reports" in paths:
            limits = report_limits.for_user(access)
            run.update({"max_tool_calls": limits["max_tool_calls"], "report_quota": chat.report_quota(access, limits)})
    inputs = chat.agent_inputs(request.message, claims, access, audio=agent == "audio", reports=agent == "reports",
                               documents=agent != "assistant" or "documents" in paths)
    graph = await asyncio.to_thread(GRAPHS[agent])
    with llm.usage_context(user_id=access.user_id, agent_key=agent):
        result = await graph.ainvoke(inputs, config={"configurable": run})
    audit.record(claims, "agent_prompt.try", "agent", agent, details={"version": version["version"]})
    if agent == "reports":
        answer = {"answer": result["report"]["answer"], **chat.report_answer(result["report"])}
    elif agent == "assistant":
        answer = chat.assistant_answer(result)
    else:
        answer = {"answer": result.get("answer")}
    return {"agent_key": agent, "version": version["version"], **answer}
