// src/chat/ReportFileLink.tsx
import { CircularProgress } from "@mui/material";
import { useState } from "react";
import { BACKEND_URL } from "../utils/axios";
import { isReportMissing, reportDownloadError, saveReport } from "../utils/reportDownload";
import { useChatToken } from "./chatAuth";
import type { ReportFile } from "./chatTypes";
import { safeFileUrl } from "./reportRules";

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
      await saveReport(token, { url, filename: file.filename });
    } catch (e) {
      setError(reportDownloadError(e));
      if (isReportMissing(e)) onMissing?.();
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
