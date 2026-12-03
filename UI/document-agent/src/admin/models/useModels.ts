// src/admin/models/useModels.ts
import { useCallback } from "react";
import { getModel, getUsage, listModels, listProviders, type ModelsQuery, type UsageGroup } from "../../utils/api/models";
import { useAdmin } from "../adminContext";
import { useApiResource } from "../useApiResource";
import { findModelByRef, resolveRefs } from "./modelRefs";

export const useProviders = () => {
  const { token } = useAdmin();
  const load = useCallback((signal: AbortSignal) => listProviders(token, signal).then(({ data }) => data), [token]);
  return useApiResource("llm-providers", load);
};

export const useModelList = (query: ModelsQuery) => {
  const { token } = useAdmin();
  const { provider, enabled, q, limit, offset } = query;
  const load = useCallback(
    (signal: AbortSignal) =>
      listModels(token, { provider, enabled, q, limit, offset }, signal).then(({ data }) => data),
    [token, provider, enabled, q, limit, offset],
  );
  return useApiResource(`models:${provider ?? ""}:${String(enabled)}:${q}:${limit}:${offset}`, load);
};

/** id null: nothing to load yet (e.g. while a ref is being resolved). */
export const useModelDetail = (id: string | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getModel(token, id ?? "", signal).then(({ data }) => data),
    [token, id],
  );
  return useApiResource(id, load);
};

/** The model id of each ref (null: not in the allowlist). No refs: nothing to load. */
export const useModelRefs = (refs: string[]) => {
  const { token } = useAdmin();
  const key = [...new Set(refs)].sort().join("\n");
  const load = useCallback(
    (signal: AbortSignal) => resolveRefs(key.split("\n"), (ref) => findModelByRef(token, ref, signal)),
    [token, key],
  );
  return useApiResource(key ? `model-refs:${key}` : null, load);
};

export const useUsage = (month: string, groupBy: UsageGroup) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getUsage(token, month, groupBy, signal).then(({ data }) => data),
    [token, month, groupBy],
  );
  return useApiResource(`usage:${month}:${groupBy}`, load);
};
