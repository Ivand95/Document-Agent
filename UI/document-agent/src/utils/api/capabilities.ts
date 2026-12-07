import { bearer, http } from "../axios";

export type CapabilityKind = "tool" | "skill" | "cli" | "mcp" | "prompt_tool" | "code_tool" | "sql";
export type Risk = "read" | "write" | "financial";
export type DataClass = "public" | "internal" | "sensitive";
export type AuthType = "none" | "token" | "oauth" | "dsn";
export type ConnectionStatus = "unchecked" | "ok" | "error" | "disabled";

export interface Capability {
  id: string;
  /** Used by permissions and the audit log; never changes */
  key: string;
  kind: CapabilityKind;
  name: string;
  description: string;
  enabled: boolean;
  risk: Risk;
  data_class: DataClass;
  config: Record<string, unknown>;
  version: number;
  created_at: string;
  created_by: string;
  updated_at: string | null;
  updated_by: string | null;
}

export interface CapabilityRow extends Capability {
  operations_enabled: number;
  operations_total: number;
}

export interface OperationLimits {
  timeout_seconds?: number;
  max_output_chars?: number;
  max_rows?: number;
}

export interface SqlParam {
  name: string;
  type: string;
  max_length?: number | null;
}

/** capability_operations.sql (app/capabilities/sql/service.py) */
export type SqlDefinition =
  | { type: "list_tables" | "describe_table" | "run_query" }
  | { type: "query"; text: string; params: Record<string, string>; tables: string[] }
  | { type: "procedure"; schema: string; name: string; params: SqlParam[]; signature: string }
  | {
      type: "function";
      schema: string;
      name: string;
      params: SqlParam[];
      signature: string;
      volatility: string;
      returns_set: boolean;
    };

export interface SqlDiscoverReport {
  added: string[];
  changed: string[];
  disabled: string[];
  skipped: { procedure: string; reason: string }[];
  /** PostgreSQL functions marked volatile */
  volatile?: string[];
}

export interface Operation {
  capability_id: string;
  operation: string;
  description: string;
  enabled: boolean;
  /** Only read-only operations are ever executed by the gateway */
  read_only: boolean;
  arg_schema: Record<string, unknown>;
  limits: OperationLimits;
  /** SQL capabilities: what the operation runs */
  sql?: SqlDefinition | null;
}

export interface Connection {
  id: string;
  capability_id: string | null;
  name: string;
  auth_type: AuthType;
  config: Record<string, unknown>;
  scopes: string[];
  /** When the (write-only) secret was last saved; null: no secret */
  secret_updated_at: string | null;
  has_secret: boolean;
  status: ConnectionStatus;
  status_detail: string | null;
  last_check_at: string | null;
  created_at: string;
  created_by: string;
  updated_at: string | null;
  updated_by: string | null;
}

export interface CapabilityDetail extends Capability {
  operations: Operation[];
  connections: Connection[];
  /** Native tools only: whether the code still has it */
  in_code?: boolean;
}

export interface CapabilityCatalog {
  kinds: CapabilityKind[];
  creatable_kinds: CapabilityKind[];
  risks: Risk[];
  data_classes: DataClass[];
  auth_types: AuthType[];
  secrets_configured: boolean;
}

/** GET /admin/capabilities/guards (app/capabilities/guards.py list_guards) */
export interface CapabilityGuard {
  id: string;
  label: string;
  /** false: a guard shipped with the app whose module failed to load; naming it refuses every call */
  loaded: boolean;
  /** Discovery may mark the tools it recognises as read-only */
  classifies_tools: boolean;
}

export interface SyncReport {
  added: string[];
  updated: string[];
  /** Registered native tools no longer in the code */
  missing: string[];
}

export interface DiscoverReport {
  found: number;
  added: string[];
  changed: string[];
  disabled: string[];
  missing: string[];
  skipped: { tool: string; reason: string }[];
  /** What the server says about each tool: shown to the admin, never trusted */
  hints: Record<string, { read_only_hint?: boolean; destructive_hint?: boolean }>;
}

export interface CapabilityCreate {
  key: string;
  kind: "mcp" | "cli" | "sql";
  name: string;
  description: string;
  risk: Risk;
  data_class: DataClass;
  config: Record<string, unknown>;
}

export type CapabilityPatch = Partial<
  Pick<Capability, "name" | "description" | "enabled" | "risk" | "data_class" | "config">
>;

export interface OperationCreate {
  operation: string;
  description: string;
  arg_schema: Record<string, unknown>;
  limits: OperationLimits;
  read_only: boolean;
  /** SQL saved query: the SELECT */
  sql?: string;
}

export type OperationPatch = Partial<
  Pick<Operation, "enabled" | "read_only" | "description" | "arg_schema" | "limits">
> & { sql?: string };

export interface ConnectionCreate {
  name: string;
  auth_type: AuthType;
  config: Record<string, unknown>;
  scopes: string[];
}

export type ConnectionPatch = Partial<Pick<Connection, "name" | "config" | "scopes">> & {
  status?: "disabled" | "unchecked";
};

const BASE = "/admin/capabilities";

export const getCapabilityCatalog = (token: string, signal?: AbortSignal) =>
  http.get<CapabilityCatalog>(`${BASE}/catalog`, { ...bearer(token), signal });

export const listGuards = (token: string, signal?: AbortSignal) =>
  http.get<{ guards: CapabilityGuard[] }>(`${BASE}/guards`, { ...bearer(token), signal });

export const syncNative = (token: string) => http.post<SyncReport>(`${BASE}/sync-native`, {}, bearer(token));

export const listCapabilities = (token: string, kind: CapabilityKind | null, signal?: AbortSignal) =>
  http.get<{ capabilities: CapabilityRow[] }>(BASE, { ...bearer(token), params: kind ? { kind } : {}, signal });

export const getCapability = (token: string, id: string, signal?: AbortSignal) =>
  http.get<CapabilityDetail>(`${BASE}/${id}`, { ...bearer(token), signal });

export const createCapability = (token: string, body: CapabilityCreate) =>
  http.post<Capability>(BASE, body, bearer(token));

export const updateCapability = (token: string, id: string, body: CapabilityPatch) =>
  http.patch<Capability>(`${BASE}/${id}`, body, bearer(token));

export const deleteCapability = (token: string, id: string) => http.delete(`${BASE}/${id}`, bearer(token));

export const discoverOperations = (token: string, id: string) =>
  http.post<DiscoverReport | SqlDiscoverReport>(`${BASE}/${id}/discover`, {}, bearer(token));

export const addOperation = (token: string, id: string, body: OperationCreate) =>
  http.post<Operation>(`${BASE}/${id}/operations`, body, bearer(token));

export const updateOperation = (token: string, id: string, operation: string, body: OperationPatch) =>
  http.patch<Operation>(`${BASE}/${id}/operations/${encodeURIComponent(operation)}`, body, bearer(token));

export const deleteOperation = (token: string, id: string, operation: string) =>
  http.delete(`${BASE}/${id}/operations/${encodeURIComponent(operation)}`, bearer(token));

export const createConnection = (token: string, id: string, body: ConnectionCreate) =>
  http.post<Connection>(`${BASE}/${id}/connections`, body, bearer(token));

export const updateConnection = (token: string, connectionId: string, body: ConnectionPatch) =>
  http.patch<Connection>(`${BASE}/connections/${connectionId}`, body, bearer(token));

export const setConnectionSecret = (token: string, connectionId: string, secret: Record<string, string>) =>
  http.put<Connection>(`${BASE}/connections/${connectionId}/secret`, { secret }, bearer(token));

export const clearConnectionSecret = (token: string, connectionId: string) =>
  http.delete<Connection>(`${BASE}/connections/${connectionId}/secret`, bearer(token));

export const deleteConnection = (token: string, connectionId: string) =>
  http.delete(`${BASE}/connections/${connectionId}`, bearer(token));

export const checkConnection = (token: string, connectionId: string) =>
  http.post<Connection>(`${BASE}/connections/${connectionId}/check`, {}, bearer(token));

export const startConnectionOAuth = (
  token: string,
  connectionId: string,
  body: { client_id?: string; client_secret?: string },
) =>
  http.post<{ authorization_url: string | null; connected: boolean }>(
    `${BASE}/connections/${connectionId}/oauth/start`,
    body,
    bearer(token),
  );
