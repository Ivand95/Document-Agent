// src/admin/agent-prompts/useAgentPrompts.ts
import { useCallback } from "react";
import { getAgentPromptVersions, listAgentPrompts, type PromptAgentKey } from "../../utils/api/agentPrompts";
import { listRoles } from "../../utils/api/rbac";
import { useAdmin } from "../adminContext";
import { useApiResource } from "../useApiResource";

export const useAgentPromptList = () => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => listAgentPrompts(token, signal).then(({ data }) => data.agents),
    [token],
  );
  return useApiResource("agent-prompts", load);
};

export const useAgentPromptVersions = (agent: PromptAgentKey) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getAgentPromptVersions(token, agent, signal).then(({ data }) => data),
    [token, agent],
  );
  return useApiResource(agent, load);
};

/** The roles to pick from: only with the rbac area (GET /admin/rbac/roles); otherwise keys are typed */
export const useRoleOptions = () => {
  const { token, permissions } = useAdmin();
  const available = permissions.admin_areas.includes("rbac");
  const load = useCallback(
    (signal: AbortSignal) =>
      listRoles(token, signal).then(({ data }) =>
        [...data.roles].sort((a, b) => (a.name || a.key).localeCompare(b.name || b.key, "es")),
      ),
    [token],
  );
  const roles = useApiResource(available ? "roles" : null, load);
  return { available, ...roles };
};

export type RoleOptions = ReturnType<typeof useRoleOptions>;
