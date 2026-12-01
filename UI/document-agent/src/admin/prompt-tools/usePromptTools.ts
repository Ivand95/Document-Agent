// src/admin/prompt-tools/usePromptTools.ts
import { useCallback, useEffect } from "react";
import { listModels } from "../../utils/api/models";
import {
  getPromptTool,
  isMissingEndpoint,
  listPromptToolModels,
  listPromptTools,
  toPromptToolModel,
  type PromptToolModel,
} from "../../utils/api/promptTools";
import { useAdmin } from "../adminContext";
import { useApiResource } from "../useApiResource";

export const usePromptToolList = () => {
  const { token } = useAdmin();
  const load = useCallback((signal: AbortSignal) => listPromptTools(token, signal).then(({ data }) => data.tools), [token]);
  return useApiResource("prompt-tools", load);
};

/** id null: nothing to load (the "new" page) */
export const usePromptTool = (id: string | null) => {
  const { token } = useAdmin();
  const load = useCallback((signal: AbortSignal) => getPromptTool(token, id ?? "", signal).then(({ data }) => data), [token, id]);
  return useApiResource(id, load);
};

/** "list": a picker; "text": a free "provider:model" field the backend checks on save */
export type ModelOptions = { kind: "list"; models: PromptToolModel[] } | { kind: "text" };

/** Spec §2.1: GET /admin/prompt-tools/models; until it exists, /admin/models for admins with the models
 * area; otherwise free text. */
export const usePromptToolModels = () => {
  const { token, permissions } = useAdmin();
  const canModels = permissions.admin_areas.includes("models");
  const load = useCallback(
    async (signal: AbortSignal): Promise<ModelOptions> => {
      try {
        const { data } = await listPromptToolModels(token, signal);
        return { kind: "list", models: data.models };
      } catch (e) {
        if (!isMissingEndpoint(e)) throw e;
      }
      if (!canModels) return { kind: "text" };
      const { data } = await listModels(token, { provider: null, enabled: true, q: "", limit: 500, offset: 0 }, signal);
      return { kind: "list", models: data.models.map(toPromptToolModel) };
    },
    [token, canModels],
  );
  return useApiResource("prompt-tool-models", load);
};

/** The browser's "leave site?" prompt while there are unsaved changes (BrowserRouter has no useBlocker) */
export const useUnsavedChanges = (dirty: boolean) => {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
};

export const LEAVE_MESSAGE = "Hay cambios sin guardar. ¿Salir igualmente?";
