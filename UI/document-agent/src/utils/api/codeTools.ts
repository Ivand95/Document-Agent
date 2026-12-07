// src/utils/api/codeTools.ts
import { bearer, http } from "../axios";
import type { Capability, DataClass } from "./capabilities";

export type VersionStatus = "pending" | "failed" | "validated" | "approved" | "rejected";

/** Set by approval or rollback */
export interface CodeToolConfig {
  active_version?: number;
  active_version_id?: string;
}

export interface CodeTool extends Omit<Capability, "config"> {
  config: CodeToolConfig;
}

export interface CodeToolRow extends CodeTool {
  /** How many versions were uploaded */
  versions: number;
  /** Version numbers that passed their tests and wait for a review */
  awaiting_review: number[];
}

export interface ManifestTest {
  name: string;
  args?: Record<string, unknown>;
  expect?: unknown;
  expect_error?: boolean;
  llm_responses?: unknown[];
}

/** app/capabilities/code_tools/package.py Manifest (dumped without None fields) */
export interface CodeToolManifest {
  key: string;
  name: string;
  description: string;
  data_class: DataClass;
  input_schema: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  timeout_seconds: number;
  memory_mb: number;
  llm?: { model: string; max_calls: number; max_tokens: number };
  allowed_hosts?: string[];
  tests: ManifestTest[];
}

/** A test's result: never its inputs or outputs */
export interface TestResultRow {
  name: string;
  ok: boolean;
  problem: string | null;
  duration_ms: number;
}

export interface VersionReport {
  /** Static checks for the reviewer: "handler.py:12: importa os" */
  warnings?: string[];
  /** Absent until the tests ran (a pending version) */
  tests?: TestResultRow[];
  /** Risky imports or calls (os, subprocess, eval...): only a super admin can approve it */
  super_admin_required?: boolean;
  /** Automatic retests of a pending version (the runner was down) */
  retry?: { attempts: number; last_at: string };
}

export interface CodeToolVersion {
  id: string;
  capability_id: string;
  version: number;
  manifest: CodeToolManifest;
  sha256: string;
  status: VersionStatus;
  report: VersionReport;
  uploaded_by_user: string | null;
  uploaded_by: string;
  uploaded_at: string;
  reviewed_by_user: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  /** Reviewed by its own uploader, a super admin (testing environments only) */
  self_approved?: boolean;
  /** Only from GET /versions/{id}: file name → text */
  files?: Record<string, string>;
  /** Upload / retest: the runner didn't answer (the version stays pending) */
  runner_error?: string;
}

const BASE = "/admin/code-tools";

export const listCodeTools = (token: string, signal?: AbortSignal) =>
  http.get<{ tools: CodeToolRow[] }>(BASE, { ...bearer(token), signal });

/** The zip itself as the body. Stores a new version and runs its tests before answering. */
export const uploadCodeTool = (token: string, file: Blob) =>
  http.post<CodeToolVersion>(`${BASE}/upload`, file, {
    headers: { ...bearer(token).headers, "Content-Type": "application/zip" },
  });

export const getCodeToolVersions = (token: string, id: string, signal?: AbortSignal) =>
  http.get<{ tool: CodeTool; versions: CodeToolVersion[] }>(`${BASE}/${id}/versions`, { ...bearer(token), signal });

/** With its files, for the review */
export const getCodeToolVersion = (token: string, versionId: string, signal?: AbortSignal) =>
  http.get<CodeToolVersion>(`${BASE}/versions/${versionId}`, { ...bearer(token), signal });

/** Only for a pending version (runner was down) */
export const retestVersion = (token: string, versionId: string) =>
  http.post<CodeToolVersion>(`${BASE}/versions/${versionId}/test`, {}, bearer(token));

/** Answers the capability, with this version as the active one */
export const approveVersion = (token: string, versionId: string, note: string | null) =>
  http.post<CodeTool>(`${BASE}/versions/${versionId}/approve`, { note }, bearer(token));

export const rejectVersion = (token: string, versionId: string, note: string | null) =>
  http.post<CodeToolVersion>(`${BASE}/versions/${versionId}/reject`, { note }, bearer(token));

export const rollbackCodeTool = (token: string, id: string, version: number) =>
  http.post<CodeTool>(`${BASE}/${id}/rollback`, { version }, bearer(token));
