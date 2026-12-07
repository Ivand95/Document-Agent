import { useCallback, useEffect, useState } from "react";
import { chooseModel, clearModel, getMyModels, type ModelAgent, type MyModelsView } from "../utils/api/myModels";
import { apiErrorMessage } from "../utils/apiError";

/** GET /me/models while enabled (the assistant), with choose/clear. Data tagged with its token. */
export const useMyModels = (token: string, enabled: boolean) => {
  const [data, setData] = useState<{ token: string; view: MyModelsView } | null>(null);
  const [failedToken, setFailedToken] = useState<string | null>(null);
  const [saving, setSaving] = useState<ModelAgent | null>(null);
  const [saveError, setSaveError] = useState<{ agent: ModelAgent; message: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled || !token) return;
    const controller = new AbortController();
    getMyModels(token, controller.signal)
      .then(({ data: view }) => {
        setData({ token, view });
        setFailedToken(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailedToken(token);
      });
    return () => controller.abort();
  }, [token, enabled, reloadKey]);

  const save = useCallback(
    async (agent: ModelAgent, call: () => Promise<unknown>) => {
      setSaving(agent);
      setSaveError(null);
      try {
        await call();
        reload();
      } catch (e) {
        setSaveError({ agent, message: apiErrorMessage(e) });
      } finally {
        setSaving(null);
      }
    },
    [reload],
  );

  const choose = useCallback((agent: ModelAgent, model: string) => void save(agent, () => chooseModel(token, agent, model)), [token, save]);
  const clear = useCallback((agent: ModelAgent) => void save(agent, () => clearModel(token, agent)), [token, save]);

  return {
    view: enabled && data?.token === token ? data.view : null,
    error: enabled && failedToken === token,
    saving,
    saveError,
    choose,
    clear,
    reload,
  };
};
