import { bearer, http } from "../axios";

export interface FolderSetting {
  name: string;
  enabled: boolean;
  department: string | null;
  found: boolean;
}

export interface IngestionWindow {
  start: string;
  end: string;
  tz: string;
  open_now: boolean;
}

export interface IngestionConfig {
  audio_root: string;
  configured: boolean;
  folders: FolderSetting[];
  departments: { code: string; label: string }[];
  window: IngestionWindow;
}

export interface TargetReport {
  remote: number;
  indexed: number;
  pending: number;
  orphans: number;
  missing?: number;
  status_skipped?: string;
  folders?: Record<string, { remote: number; indexed: number; pending: number; orphans: number }>;
}

export type IngestionKind = "docs" | "audio";

export interface PendingFolder {
  folder: string;
  pending: number;
  blocked: number;
}

export interface PendingFile {
  path: string;
  name: string;
  folder: string;
  remote_modified: string | null;
  failures: number;
  last_error: string | null;
  blocked: boolean;
}

export interface IngestionReport {
  report: {
    generated_at: string;
    error?: string;
    docs?: TargetReport;
    audio?: TargetReport;
  } | null;
  status: { running: boolean; mode: string; started_at: string } | null;
  last_run: {
    mode: string;
    started_at: string;
    finished_at: string;
    results: {
      batches?: number;
      indexed?: number;
      failed_batches?: number;
      failed_files?: unknown;
      stopped?: "repeated_failures" | "window_closed" | null;
      setup_error?: string | null;
    };
  } | null;
  run_request: { mode: "batch" | "now"; kind?: IngestionKind; paths?: string[] | null } | null;
  report_requested: boolean;
  window: IngestionWindow;
}

export const getIngestionConfig = (token: string) =>
  http.get<IngestionConfig>("/admin/ingestion/config", bearer(token));

export const saveIngestionFolders = (
  token: string,
  folders: Pick<FolderSetting, "name" | "enabled" | "department">[],
) =>
  http.post<{ saved: number; relabeled: string[] }>(
    "/admin/ingestion/folders",
    { folders },
    bearer(token),
  );

export const getIngestionReport = (token: string) =>
  http.get<IngestionReport>("/admin/ingestion/report", bearer(token));

export const refreshIngestionReport = (token: string) =>
  http.post("/admin/ingestion/report/refresh", null, bearer(token));

export const PENDING_PAGE_SIZES = [5, 10, 25, 50, 100];
export const PENDING_PAGE_SIZE = 5;

export const getPendingFolders = (token: string, kind: IngestionKind) =>
  http.get<{ folders: PendingFolder[] }>("/admin/ingestion/pending/folders", {
    ...bearer(token),
    params: { kind },
  });

export const getPendingFiles = (
  token: string,
  kind: IngestionKind,
  offset: number,
  q: string,
  limit: number = PENDING_PAGE_SIZE,
) =>
  http.get<{ total: number; items: PendingFile[] }>("/admin/ingestion/pending/files", {
    ...bearer(token),
    params: { kind, offset, limit, q },
  });

export const resetPendingFailures = (token: string, kind: IngestionKind, paths: string[]) =>
  http.post<{ reset: number }>("/admin/ingestion/pending/reset", { kind, paths }, bearer(token));

/** paths omitted: the server loads the next 5 pending files. */
export const requestIngestionRun = (token: string, kind: IngestionKind, paths?: string[]) =>
  http.post<{ queued: number; skipped: number }>(
    "/admin/ingestion/run",
    paths ? { kind, paths } : { kind },
    bearer(token),
  );
