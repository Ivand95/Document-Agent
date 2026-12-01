// src/utils/api/promptTools.ts
import { isAxiosError } from "axios";
import { bearer, http } from "../axios";
import type { Capability, DataClass } from "./capabilities";
import type { LlmModel } from "./models";

export type JsonSchema = Record<string, unknown>;

/** app/capabilities/prompt_tools.py PromptToolConfig */
export interface PromptToolConfig {
  /** "provider:model", from the allowlist */
  model: string;
  /** Jinja2 (sandboxed); inputs by name: {{ text }} */
  template: string;
  /** Absent: the tool answers with text */
  output_schema?: JsonSchema;
  max_input_chars: number;
  max_tokens: number;
  timeout_seconds: number;
}

/** The last test run: never the input or the output */
export interface LastTest {
  version: number;
  ok: boolean;
  at: string;
  by: string;
  error?: string;
}

export interface PromptTool extends Omit<Capability, "config"> {
  config: PromptToolConfig;
  last_test: LastTest | null;
  /** The arg_schema of its `run` operation */
  input_schema: JsonSchema | null;
  operation_enabled: boolean | null;
  /** The provider can enforce output_schema exactly */
  strict_output: boolean;
}

export interface PromptToolCreate {
  key: string;
  name: string;
  description: string;
  data_class: DataClass;
  config: PromptToolConfig;
  input_schema: JsonSchema;
}

/** Only the fields sent change; output_schema null removes it */
export type PromptToolConfigPatch = Partial<Omit<PromptToolConfig, "output_schema">> & {
  output_schema?: JsonSchema | null;
};

export interface PromptToolPatch {
  name?: string;
  description?: string;
  enabled?: boolean;
  data_class?: DataClass;
  config?: PromptToolConfigPatch;
  input_schema?: JsonSchema;
}

export interface TestRequest {
  args: Record<string, unknown>;
  /** The most restricted kind of data in the sample, stated by the admin */
  data_class: DataClass;
}

export interface TestError {
  code: string;
  /** For the admin (Spanish) */
  message: string;
  /** Technical */
  detail: string;
}

export interface TestResult {
  ok: boolean;
  version: number;
  output: unknown;
  error: TestError | null;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number | null;
  duration_ms: number;
}

/** What the editor's model picker needs (GET /admin/prompt-tools/models, requested from the backend) */
export interface PromptToolModel {
  ref: string;
  name: string;
  provider: string;
  max_data_class: DataClass;
  supports_json_schema: boolean;
}

const BASE = "/admin/prompt-tools";

export const listPromptTools = (token: string, signal?: AbortSignal) =>
  http.get<{ tools: PromptTool[] }>(BASE, { ...bearer(token), signal });

export const listPromptToolModels = (token: string, signal?: AbortSignal) =>
  http.get<{ models: PromptToolModel[] }>(`${BASE}/models`, { ...bearer(token), signal });

export const getPromptTool = (token: string, id: string, signal?: AbortSignal) =>
  http.get<PromptTool>(`${BASE}/${id}`, { ...bearer(token), signal });

export const createPromptTool = (token: string, body: PromptToolCreate) =>
  http.post<PromptTool>(BASE, body, bearer(token));

export const updatePromptTool = (token: string, id: string, body: PromptToolPatch) =>
  http.patch<PromptTool>(`${BASE}/${id}`, body, bearer(token));

/** 200 also when the run fails (ok=false) */
export const testPromptTool = (token: string, id: string, body: TestRequest) =>
  http.post<TestResult>(`${BASE}/${id}/test`, body, bearer(token));

export const deletePromptTool = (token: string, id: string) => http.delete(`${BASE}/${id}`, bearer(token));

/** /models doesn't exist yet: it falls into /{capability_id} (422, not a UUID), or 404 once routes change */
export const isMissingEndpoint = (error: unknown) =>
  isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 422);

export const toPromptToolModel = (model: LlmModel): PromptToolModel => ({
  ref: model.ref,
  name: model.name || model.model_id,
  provider: model.provider,
  max_data_class: model.max_data_class,
  supports_json_schema: model.supports_json_schema,
});
