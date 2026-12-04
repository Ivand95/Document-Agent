// src/utils/reportDownload.ts
import { isAxiosError } from "axios";
import { downloadReport } from "./api/reports";
import { apiErrorMessage } from "./apiError";

/** The file name of a Content-Disposition header (RFC 5987 filename* first), or null */
export const filenameFromDisposition = (header: string | null | undefined): string | null => {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // A malformed encoding: fall back to the plain name
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/.exec(header);
  const name = (plain?.[1] ?? plain?.[2] ?? "").trim();
  return name || null;
};

/** Saves bytes as a file through a temporary object URL */
export const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to start the download before the URL goes away
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** Downloads a report with the token (the endpoint needs it) and saves it under the server's name
 * (Content-Disposition, exposed by the API's CORS) or, failing that, `filename`. Rejects on errors. */
export const saveReport = async (token: string, file: { url: string; filename: string }) => {
  const response = await downloadReport(token, file.url);
  const header = response.headers["content-disposition"] as string | undefined;
  saveBlob(response.data, filenameFromDisposition(header) ?? file.filename);
};

/** A failed report download as text (the error body is a Blob: map the statuses the endpoint uses) */
export const reportDownloadError = (e: unknown): string => {
  if (isAxiosError(e)) {
    if (e.response?.status === 404) return "El informe ya no está disponible: caducó o se borró.";
    if (e.response?.status === 503) return "Los archivos de informes no están disponibles ahora.";
  }
  return apiErrorMessage(e);
};

/** Whether the download failed because the report is gone */
export const isReportMissing = (e: unknown) => isAxiosError(e) && e.response?.status === 404;
