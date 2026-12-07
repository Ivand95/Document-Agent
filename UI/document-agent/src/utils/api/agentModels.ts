// src/utils/api/agentModels.ts
import { bearer, http } from "../axios";

/** app/providers/agent_models.py AGENTS */
export type AgentKey = "documents" | "reports";

export interface AgentModelDefault {
  id: string;
  agent: AgentKey;
  /** "provider:model_id" */
  model: string;
  /** Set for a role default (null for a department one) */
  role: { id: string; key: string; name: string } | null;
  /** Set for a department default (null for a role one) */
  department: string | null;
  created_at: string;
  created_by: string;
  updated_at: string | null;
  updated_by: string | null;
}

export interface AgentInfo {
  name: string;
  /** The agent's model in the environment: used when no default applies */
  environment_default: string;
}

export interface AgentModelsView {
  defaults: AgentModelDefault[];
  agents: Record<AgentKey, AgentInfo>;
  /** Resolution order: ["user", "department", "role", "env"] */
  order: string[];
}

/** Exactly one scope: a role or a department. Saving an existing scope replaces its model. */
export type AgentDefaultBody = { agent: AgentKey; model: string } & ({ role_id: string } | { department: string });

const BASE = "/admin/agent-models";

export const listAgentDefaults = (token: string, signal?: AbortSignal) =>
  http.get<AgentModelsView>(BASE, { ...bearer(token), signal });

export const setAgentDefault = (token: string, body: AgentDefaultBody) =>
  http.put<AgentModelDefault>(BASE, body, bearer(token));

export const deleteAgentDefault = (token: string, id: string) => http.delete(`${BASE}/${id}`, bearer(token));
