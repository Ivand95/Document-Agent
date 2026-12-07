// src/admin/prompt-tools/usePromptTools.ts
import { useCallback, useEffect } from "react";
import { getPromptTool, listPromptToolModels, listPromptTools } from "../../utils/api/promptTools";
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

/** GET /admin/prompt-tools/models: the enabled models for the picker */
export const usePromptToolModels = () => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => listPromptToolModels(token, signal).then(({ data }) => data.models),
    [token],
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
