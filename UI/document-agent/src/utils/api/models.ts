// src/utils/api/models.ts
import { bearer, http } from "../axios";
import type { Connection, DataClass } from "./capabilities";

export interface Provider {
  id: string;
  /** "openai" | "openrouter" */
  key: string;
  name: string;
  base_url: string;
  enabled: boolean;
  connection_id: string | null;
  /** OpenAI: always true (its key comes from the environment) */
  has_key: boolean;
  /** OpenRouter: OPENROUTER_ENABLED on the server. OpenAI: always true */
  runtime_enabled: boolean;
  /** The connection holding the (write-only) key and the last check */
  connection: Connection | null;
  updated_at: string | null;
  updated_by: string | null;
}

/** OpenRouter's provider preferences (app/providers/registry.py ROUTING_FIELDS) */
export type Routing = Record<string, unknown>;

export interface LlmModel {
  id: string;
  /** Provider key */
  provider: string;
  provider_id: string;
  /** "<provider>:<model_id>": what permissions, usage and the audit log use */
  ref: string;
  model_id: string;
  name: string;
  enabled: boolean;
  /** false: the provider no longer lists it; it can't be enabled */
  available: boolean;
  supports_tools: boolean;
  supports_json_schema: boolean;
  /** Reads images (chat attachments) */
  supports_vision: boolean;
  context_length: number | null;
  max_data_class: DataClass;
  routing: Routing;
  /** USD per million tokens */
  price_in: number | null;
  price_out: number | null;
  discovered_at: string | null;
  created_at: string;
  created_by: string;
  updated_at: string | null;
  updated_by: string | null;
}

export interface ModelCreate {
  provider: "openai";
  model_id: string;
  name: string;
  price_in: number | null;
  price_out: number | null;
  supports_tools: boolean;
  supports_json_schema: boolean;
  supports_vision: boolean;
  context_length: number | null;
}

/** The backend ignores null fields (exclude_none): a price can't be cleared, only changed. */
export type ModelPatch = Partial<
  Pick<
    LlmModel,
    "enabled" | "max_data_class" | "routing" | "name" | "price_in" | "price_out" | "supports_tools" | "supports_json_schema" | "supports_vision"
  >
>;

export interface ModelDiscoverReport {
  found: number;
  added: number;
  unavailable: number;
}

export type UsageGroup = "model" | "user_id" | "agent_key" | "capability_key" | "provider";

export type UsageRow = { [K in UsageGroup]?: string | null } & {
  calls: number;
  errors: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  /** Calls without a known price: not in cost_usd */
  unpriced_calls: number;
  /** Only with group_by=user_id; both null when the user no longer exists */
  name?: string | null;
  email?: string | null;
};

export interface UsageReport {
  month: string;
  group_by: UsageGroup;
  rows: UsageRow[];
}

export interface ModelsQuery {
  provider: string | null;
  enabled: boolean | null;
  q: string;
  limit: number;
  offset: number;
}

/** The backend's max length for the `q` filter */
export const MAX_QUERY = 100;

const BASE = "/admin/models";
const providerPath = (key: string) => `${BASE}/providers/${encodeURIComponent(key)}`;

export const listProviders = (token: string, signal?: AbortSignal) =>
  http.get<{ providers: Provider[]; secrets_configured: boolean }>(`${BASE}/providers`, { ...bearer(token), signal });

/** Answers with the provider's table row only (no has_key / connection / runtime_enabled). */
export const updateProvider = (token: string, key: string, enabled: boolean) =>
  http.patch<Pick<Provider, "enabled" | "updated_at" | "updated_by">>(providerPath(key), { enabled }, bearer(token));

export const setProviderKey = (token: string, key: string, apiKey: string) =>
  http.put<Connection | null>(`${providerPath(key)}/key`, { api_key: apiKey }, bearer(token));

export const clearProviderKey = (token: string, key: string) => http.delete(`${providerPath(key)}/key`, bearer(token));

export const checkProvider = (token: string, key: string) =>
  http.post<Connection | null>(`${providerPath(key)}/check`, {}, bearer(token));

export const discoverModels = (token: string, key: string) =>
  http.post<ModelDiscoverReport>(`${providerPath(key)}/discover`, {}, bearer(token));

export const modelsParams = (query: ModelsQuery): Record<string, string | number | boolean> => {
  const params: Record<string, string | number | boolean> = { limit: query.limit, offset: query.offset };
  if (query.provider) params.provider = query.provider;
  if (query.enabled !== null) params.enabled = query.enabled;
  const q = query.q.trim().slice(0, MAX_QUERY);
  if (q) params.q = q;
  return params;
};

export const listModels = (token: string, query: ModelsQuery, signal?: AbortSignal) =>
  http.get<{ total: number; models: LlmModel[] }>(BASE, { ...bearer(token), params: modelsParams(query), signal });

export const getModel = (token: string, id: string, signal?: AbortSignal) =>
  http.get<LlmModel>(`${BASE}/${id}`, { ...bearer(token), signal });

export const createModel = (token: string, body: ModelCreate) => http.post<LlmModel>(BASE, body, bearer(token));

export const updateModel = (token: string, id: string, body: ModelPatch) =>
  http.patch<LlmModel>(`${BASE}/${id}`, body, bearer(token));

export const deleteModel = (token: string, id: string) => http.delete(`${BASE}/${id}`, bearer(token));

export const getUsage = (token: string, month: string, groupBy: UsageGroup, signal?: AbortSignal) =>
  http.get<UsageReport>(`${BASE}/usage`, { ...bearer(token), params: { month, group_by: groupBy }, signal });
