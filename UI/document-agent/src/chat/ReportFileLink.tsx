// src/chat/ReportFileLink.tsx
import { CircularProgress } from "@mui/material";
import { isAxiosError } from "axios";
import { useState } from "react";
import { downloadReport } from "../utils/api/reports";
import { apiErrorMessage } from "../utils/apiError";
import { BACKEND_URL } from "../utils/axios";
import { useChatToken } from "./chatAuth";
import type { ReportFile } from "./chatTypes";
import { filenameFromDisposition, safeFileUrl } from "./reportRules";
import { saveBlob } from "./saveBlob";

const downloadError = (e: unknown): string => {
  if (isAxiosError(e)) {
    // The error body is a Blob (responseType blob): map the statuses the endpoint uses
    if (e.response?.status === 404) return "El informe ya no está disponible: caducó o se borró.";
    if (e.response?.status === 503) return "Los archivos de informes no están disponibles ahora.";
  }
  return apiErrorMessage(e);
};

/** A generated report's download: fetched with the user's token (the endpoint needs it) and saved as a file.
 * Only for URLs on our own backend. compact: for the files panel. */
export const ReportFileLink = ({
  file,
  compact = false,
  label,
  onMissing,
}: {
  file: ReportFile;
  compact?: boolean;
  /** The button's accessible name; default «Descargar <filename>» */
  label?: string;
  /** The file is gone (404: expired or deleted elsewhere) */
  onMissing?: () => void;
}) => {
  const token = useChatToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = safeFileUrl(file.url, BACKEND_URL);
  if (!url) {
    return (
      <span className="msg-report-file msg-report-file--off">
        {file.filename} · {compact ? "No disponible" : "El archivo no está disponible"}
      </span>
    );
  }

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await downloadReport(token, url);
      // Content-Disposition is only readable if the API exposes it (CORS); else the answer's name
      const header = response.headers["content-disposition"] as string | undefined;
      saveBlob(response.data, filenameFromDisposition(header) ?? file.filename);
    } catch (e) {
      setError(downloadError(e));
      if (isAxiosError(e) && e.response?.status === 404) onMissing?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="msg-report-download">
      <button
        type="button"
        className="msg-report-file"
        onClick={() => void download()}
        disabled={busy}
        aria-label={label ?? `Descargar ${file.filename}`}
      >
        {busy ? <CircularProgress size={14} sx={{ color: "currentColor" }} aria-hidden /> : "⬇"}{" "}
        {compact ? file.filename : `Descargar ${file.filename}`}
      </button>
      {error && (
        <span className="msg-report-file-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
};
