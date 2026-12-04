"""Admin API for the default model of each agent per role or department (providers/agent_models.py).

Needs `admin` on the `models` admin area (the admin role and super admins). A default never grants a model:
users still need `use` on it (permission matrix), and a model that can't read a conversation's data class is
skipped for that conversation. Without a default, an agent uses its model in the environment
(DOCUMENTS_AGENT_MODEL, REPORTS_AGENT_MODEL). Changes are audited.
"""
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator

from api.deps import require
from providers import agent_models
from rbac import audit
from rbac import service as rbac_service

router = APIRouter(prefix="/admin/agent-models")

require_models_admin = require("admin", "admin_area", "models")

AgentKey = Literal["documents", "reports"]


class DefaultRequest(BaseModel):
    agent: AgentKey
    model: str = Field(min_length=3, max_length=200)
    role_id: uuid.UUID | None = None
    department: str | None = Field(None, min_length=1, max_length=agent_models.MAX_DEPARTMENT_CHARS)

    @model_validator(mode="after")
    def one_scope(self):
        if (self.role_id is None) == (self.department is None):
            raise ValueError("Indica un rol (role_id) o un departamento (department), no ambos.")
        return self


def by(claims: dict) -> str:
    return claims.get("sub") or claims.get("user_id") or "?"


def _public(row: dict, roles: dict) -> dict:
    role = roles.get(str(row.get("role_id"))) if row.get("role_id") else None
    return {"id": row["id"], "agent": row["agent_key"], "model": row["model"],
            "role": {"id": role["id"], "key": role["key"], "name": role["name"]} if role else None,
            "department": row.get("department"), "created_at": row.get("created_at"),
            "created_by": row.get("created_by"), "updated_at": row.get("updated_at"), "updated_by": row.get("updated_by")}


def _roles() -> dict:
    return {str(r["id"]): r for r in rbac_service.list_roles()}


@router.get("")
def list_defaults(agent: AgentKey | None = Query(None), _claims: dict = Depends(require_models_admin)):
    """The defaults set, and each agent's environment default (used when none applies)."""
    roles = _roles()
    return {"defaults": [_public(r, roles) for r in agent_models.list_defaults(agent)],
            "agents": {key: {"name": spec.name, "environment_default": agent_models.env_default(key)}
                       for key, spec in agent_models.AGENTS.items()},
            "order": ["user", "department", "role", "env"]}


@router.put("")
def set_default(request: DefaultRequest, claims: dict = Depends(require_models_admin)):
    """Creates or replaces the default of the agent for the role or the department."""
    role_id = str(request.role_id) if request.role_id else None
    if role_id and rbac_service.get_role(role_id) is None:
        raise HTTPException(status_code=404, detail="Rol no encontrado.")
    try:
        row = agent_models.set_default(request.agent, request.model, by(claims), role_id=role_id,
                                       department=request.department)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    audit.record(claims, "agent_model.default_set", "agent", request.agent,
                 details={"model": row["model"], "role_id": role_id, "department": row.get("department")})
    return _public(row, _roles())


@router.delete("/{default_id}", status_code=204)
def delete_default(default_id: uuid.UUID, claims: dict = Depends(require_models_admin)):
    row = agent_models.get_default(str(default_id))
    if row is None:
        raise HTTPException(status_code=404, detail="No encontrado.")
    agent_models.delete_default(str(default_id))
    audit.record(claims, "agent_model.default_delete", "agent", row["agent_key"],
                 details={"model": row["model"], "role_id": row.get("role_id"), "department": row.get("department")})
    return Response(status_code=204)
