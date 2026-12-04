// src/chat/ReportFileLink.tsx
import { BACKEND_URL } from "../utils/axios";
import type { ReportFile } from "./chatTypes";
import { safeFileUrl } from "./reportRules";

/** A generated report's download link; only for URLs on our own backend. compact: for the files panel. */
export const ReportFileLink = ({ file, compact = false }: { file: ReportFile; compact?: boolean }) => {
  const url = safeFileUrl(file.url, BACKEND_URL);
  if (!url) {
    return (
      <span className="msg-report-file msg-report-file--off">
        {file.filename} · {compact ? "No disponible" : "El archivo no está disponible"}
      </span>
    );
  }
  return (
    <a className="msg-report-file" href={url} download rel="noopener">
      ⬇ {compact ? file.filename : `Descargar ${file.filename}`}
    </a>
  );
};
