import { bearer, http } from "../axios";

/** A generated report's bytes (GET /reports/{id}/download). The endpoint needs the Authorization header,
 * which a plain link can't send, and a cross-origin link's `download` attribute is ignored: fetch, then save. */
export const downloadReport = (token: string, url: string) =>
  http.get<Blob>(url, { ...bearer(token), responseType: "blob" });

/** A report kept for the user (app/reports/service.py public) */
export interface SavedReport {
  id: string;
  title: string;
  /** md, csv, xlsx, pdf, html or pptx */
  format: string;
  /** Usually the format; "zip" for a csv report with several tables */
  extension: string;
  size_bytes: number;
  sources: { capability_key: string; operation: string; period: { since: string; until: string } | null }[];
  created_at: string;
  expires_at: string;
  /** GET /reports/{id}/download */
  url: string;
  /** The chat conversation it was generated in; null for older ones */
  conversation_id: string | null;
}

/** The user's reports that have not expired, newest first */
export const listReports = (token: string, signal?: AbortSignal) =>
  http.get<{ reports: SavedReport[]; retention_days: number }>("/reports", { ...bearer(token), signal });

export const deleteReport = (token: string, id: string) =>
  http.delete(`/reports/${encodeURIComponent(id)}`, bearer(token));

/** A report as GET /admin/reports lists it (an admin of the `reports` area) */
export type AdminReport = SavedReport & { user_id: string };

/** A user's reports, for an admin of the `reports` area; download them with GET /reports/{id}/download (audited) */
export const listUserReports = (token: string, userId: string, signal?: AbortSignal) =>
  http.get<{ reports: AdminReport[] }>("/admin/reports", { ...bearer(token), params: { user_id: userId }, signal });
