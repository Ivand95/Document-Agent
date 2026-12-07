// src/utils/api/agentPrompts.ts
import { bearer, http } from "../axios";

/** app/agents/common/prompts.py AGENTS */
export type PromptAgentKey = "documents" | "reports" | "assistant" | "audio";

export const PROMPT_AGENTS: Record<PromptAgentKey, string> = {
  documents: "Documentos",
  reports: "Informes",
  assistant: "Asistente",
  audio: "Llamadas",
};

export const isPromptAgent = (value: string): value is PromptAgentKey => Object.hasOwn(PROMPT_AGENTS, value);

export type PromptSource = "admin" | "builtin";

export interface StarterPrompt {
  text: string;
  /** Role keys; empty: everyone */
  roles: string[];
}

/** An agent_prompt_versions row: never changes once saved */
export interface AgentPromptVersion {
  id: string;
  agent_key: PromptAgentKey;
  version: number;
  instructions: string;
  /** role key → extra instructions */
  role_addenda: Record<string, string>;
  starter_prompts: StarterPrompt[];
  notes: string | null;
  sha256: string;
  /** builtin: the code's wording */
  source: PromptSource;
  created_by_user: string | null;
  created_by: string;
  created_at: string;
  active: boolean;
}

export interface AgentPromptSummary {
  agent_key: PromptAgentKey;
  name: string;
  versions: number;
  active_version: number | null;
  active_source: PromptSource | null;
  /** Versions newer than the active one */
  newer_versions: number[];
}

export interface AgentPromptVersions {
  agent_key: PromptAgentKey;
  name: string;
  active_version_id: string | null;
  versions: AgentPromptVersion[];
}

export interface AgentPromptCreate {
  instructions: string;
  role_addenda: Record<string, string>;
  starter_prompts: StarterPrompt[];
  notes: string | null;
  activate: boolean;
}

export interface AgentPromptPreview {
  agent_key: PromptAgentKey;
  version: number;
  roles: string[];
  system_prompt: string;
  starter_prompts: string[];
}

/** documents/audio: {answer}; reports: {answer, sources, unverified, file, format, skill};
 * assistant: {mode, content, models, ...report fields} */
export type AgentPromptTryResult = { agent_key: PromptAgentKey; version: number } & Record<string, unknown>;

const BASE = "/admin/agent-prompts";

export const listAgentPrompts = (token: string, signal?: AbortSignal) =>
  http.get<{ agents: AgentPromptSummary[] }>(BASE, { ...bearer(token), signal });

export const getAgentPromptVersions = (token: string, agent: PromptAgentKey, signal?: AbortSignal) =>
  http.get<AgentPromptVersions>(`${BASE}/${agent}`, { ...bearer(token), signal });

/** 422 {detail: {problems: [...]}} lists every reason (apiErrorProblems) */
export const createAgentPromptVersion = (token: string, agent: PromptAgentKey, body: AgentPromptCreate) =>
  http.post<AgentPromptVersion>(`${BASE}/${agent}/versions`, body, bearer(token));

export const previewAgentPromptVersion = (token: string, id: string, roles: string[], signal?: AbortSignal) =>
  http.get<AgentPromptPreview>(`${BASE}/versions/${id}/preview`, {
    ...bearer(token),
    params: { roles },
    paramsSerializer: { indexes: null },
    signal,
  });

export const activateAgentPromptVersion = (token: string, id: string) =>
  http.post<AgentPromptVersion>(`${BASE}/versions/${id}/activate`, {}, bearer(token));

export const tryAgentPromptVersion = (token: string, id: string, message: string) =>
  http.post<AgentPromptTryResult>(`${BASE}/versions/${id}/try`, { message }, bearer(token));
