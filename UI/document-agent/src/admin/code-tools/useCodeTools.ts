// src/admin/code-tools/useCodeTools.ts
import { useCallback } from "react";
import { getCodeToolVersion, getCodeToolVersions, listCodeTools } from "../../utils/api/codeTools";
import { useAdmin } from "../adminContext";
import { useApiResource } from "../useApiResource";

export const useCodeToolList = () => {
  const { token } = useAdmin();
  const load = useCallback((signal: AbortSignal) => listCodeTools(token, signal).then(({ data }) => data.tools), [token]);
  return useApiResource("code-tools", load);
};

/** The tool and its versions (without files). id null: nothing to load. */
export const useCodeToolVersions = (id: string | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getCodeToolVersions(token, id ?? "", signal).then(({ data }) => data),
    [token, id],
  );
  return useApiResource(id === null ? null : `code-tool:${id}`, load);
};

/** One version with its files. versionId null: nothing to load. */
export const useCodeToolVersion = (versionId: string | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getCodeToolVersion(token, versionId ?? "", signal).then(({ data }) => data),
    [token, versionId],
  );
  return useApiResource(versionId === null ? null : `code-tool-version:${versionId}`, load);
};
