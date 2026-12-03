// src/admin/models/modelsSearch.ts
import type { ModelsQuery } from "../../utils/api/models";

export const PAGE_SIZE = 50;

export type EnabledFilter = "all" | "enabled" | "disabled";

/** Spec §4, in this order (default: all) */
export const ENABLED_FILTERS: { id: EnabledFilter; label: string }[] = [
  { id: "enabled", label: "Habilitados" },
  { id: "disabled", label: "Deshabilitados" },
  { id: "all", label: "Todos" },
];

export interface ModelsSearch {
  provider: string | null;
  enabled: EnabledFilter;
  q: string;
  /** 1-based */
  page: number;
}

export const parseModelsSearch = (params: URLSearchParams): ModelsSearch => {
  const page = Number(params.get("page"));
  return {
    provider: params.get("provider") || null,
    enabled: ENABLED_FILTERS.find((f) => f.id === params.get("enabled"))?.id ?? "all",
    q: params.get("q") ?? "",
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
};

export const toSearchParams = (search: ModelsSearch): Record<string, string> => {
  const params: Record<string, string> = {};
  if (search.provider) params.provider = search.provider;
  if (search.enabled !== "all") params.enabled = search.enabled;
  if (search.q.trim()) params.q = search.q.trim();
  if (search.page > 1) params.page = String(search.page);
  return params;
};

export const toModelsQuery = (search: ModelsSearch): ModelsQuery => ({
  provider: search.provider,
  enabled: search.enabled === "all" ? null : search.enabled === "enabled",
  q: search.q,
  limit: PAGE_SIZE,
  offset: (search.page - 1) * PAGE_SIZE,
});
