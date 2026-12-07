import type { MyPermissions } from "../utils/axios";

/** The chat's agents (chat/agents.tsx). To move Llamadas into the assistant later: drop "audio" here and
 * add its permission to the assistant's condition. */
export type ChatAgentKey = "assistant" | "audio";

/** What the chat offers with an agent, from the user's permissions (the server checks every call again) */
export interface AgentFeatures {
  /** ➕ attach, paste and drop files (feature chat_attachments) */
  attachments: boolean;
  /** MCP switches in ➕ */
  tools: boolean;
  /** Skills submenu in ➕ */
  skills: boolean;
  /** The «Tus informes» panel */
  reports: boolean;
}

const NONE: AgentFeatures = { attachments: false, tools: false, skills: false, reports: false };

const assistantAllowed = (p: MyPermissions) => p.agents.includes("documents") || p.agents.includes("reports");

/** The agents the user may pick, in the selector's order. Before permissions load (or with none allowed):
 * the assistant, and the server refuses with its own message if it must. */
export const visibleAgents = (permissions: MyPermissions | null): ChatAgentKey[] => {
  if (!permissions) return ["assistant"];
  const out: ChatAgentKey[] = [];
  if (assistantAllowed(permissions)) out.push("assistant");
  if (permissions.agents.includes("audio")) out.push("audio");
  return out.length ? out : ["assistant"];
};

export const agentFeatures = (agent: ChatAgentKey, permissions: MyPermissions | null): AgentFeatures => {
  if (!permissions || agent !== "assistant") return NONE;
  const reports = permissions.agents.includes("reports");
  return {
    attachments: !!permissions.features?.includes("chat_attachments"),
    tools: reports,
    skills: reports,
    reports,
  };
};
