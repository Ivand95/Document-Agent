// src/chat/ConversationFilesPanel.tsx
import Close from "@mui/icons-material/Close";
import ErrorOutline from "@mui/icons-material/ErrorOutline";
import { CircularProgress, IconButton, Tooltip } from "@mui/material";
import type { Attachment } from "../utils/api/attachments";
import { fileWarnings, formatBytes } from "./attachmentRules";
import type { ReportFile } from "./chatTypes";
import { ReportFileLink } from "./ReportFileLink";
import type { PendingFile } from "./useAttachments";

interface ConversationFilesPanelProps {
  id: string;
  /** attachments: the documents agent's files; generated: the reports agent's */
  mode: "attachments" | "generated";
  files: Attachment[];
  pending: PendingFile[];
  max: number;
  /** A failed removal */
  removeError: string | null;
  /** While the agent answers */
  disabled: boolean;
  /** The user may attach (shows the how-to when empty) */
  canAttach: boolean;
  generated: ReportFile[];
  onRemoveFile: (file: Attachment) => void;
  onRemovePending: (key: string) => void;
  onClose: () => void;
}

const Warnings = ({ attachment }: { attachment: Attachment }) => {
  const warnings = fileWarnings(attachment);
  if (!warnings.length) return null;
  const text = warnings.join(" ");
  return (
    <Tooltip title={text}>
      <span className="chat-file-warn" role="img" aria-label={text} tabIndex={0}>
        ⚠
      </span>
    </Tooltip>
  );
};

const icon = (kind: Attachment["kind"]) => (kind === "image" ? "🖼" : "📄");

const PENDING_META: Record<PendingFile["status"], string> = {
  uploading: "Subiendo…",
  ready: "Lista para enviar",
  sent: "Enviando…",
  error: "",
};

/** «Archivos de la conversación»: the docked column or the popover's content */
export const ConversationFilesPanel = ({
  id,
  mode,
  files,
  pending,
  max,
  removeError,
  disabled,
  canAttach,
  generated,
  onRemoveFile,
  onRemovePending,
  onClose,
}: ConversationFilesPanelProps) => {
  const count = files.length + pending.filter((p) => p.status !== "error").length;
  return (
    <aside className="chat-files" id={id} aria-labelledby={`${id}-title`}>
      <div className="chat-files-head">
        <h2 id={`${id}-title`}>Archivos de la conversación</h2>
        <IconButton size="small" aria-label="Ocultar archivos de la conversación" onClick={onClose} sx={{ color: "var(--chat-text-muted)" }}>
          <Close fontSize="small" />
        </IconButton>
      </div>

      {mode === "attachments" ? (
        <>
          <section className="chat-files-section">
            <h3>
              Adjuntos <span className="chat-files-count">{count}/{max}</span>
            </h3>
            {files.length > 0 ? (
              <ul className="chat-files-list">
                {files.map((file) => (
                  <li key={file.id} className="chat-file">
                    <span aria-hidden>{icon(file.kind)}</span>
                    <div className="chat-file-main">
                      <span className="chat-file-name" title={file.filename}>
                        {file.filename}
                      </span>
                      <span className="chat-file-meta">{formatBytes(file.size_bytes)}</span>
                    </div>
                    <Warnings attachment={file} />
                    <IconButton
                      size="small"
                      aria-label={`Quitar «${file.filename}» de la conversación`}
                      disabled={disabled}
                      onClick={() => onRemoveFile(file)}
                      sx={{ color: "var(--chat-text-muted)" }}
                    >
                      <Close fontSize="small" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            ) : (
              canAttach &&
              pending.length === 0 && (
                <p className="chat-files-empty">
                  Adjunta archivos con ➕, arrastrándolos o pegándolos. Se quedan en la conversación para las siguientes preguntas.
                </p>
              )
            )}
            {removeError && (
              <p className="chat-files-error" role="alert">
                {removeError}
              </p>
            )}
          </section>

          {pending.length > 0 && (
            <section className="chat-files-section">
              <h3>Se añadirán al enviar</h3>
              <ul className="chat-files-list">
                {pending.map((p) => (
                  <li key={p.key} className={`chat-file chat-file--pending${p.status === "error" ? " chat-file--error" : ""}`}>
                    {p.status === "uploading" ? (
                      <span className="chat-file-spinner">
                        <CircularProgress size={16} thickness={5} aria-label="Subiendo" sx={{ color: "var(--chat-text)" }} />
                      </span>
                    ) : p.status === "error" ? (
                      <ErrorOutline fontSize="small" aria-hidden />
                    ) : (
                      <span aria-hidden>{icon(p.kind)}</span>
                    )}
                    <div className="chat-file-main">
                      <span className="chat-file-name" title={p.name}>
                        {p.name}
                      </span>
                      {p.status === "error" ? (
                        <span className="chat-file-meta chat-file-meta--error" role="alert">
                          {p.error}
                        </span>
                      ) : (
                        <span className="chat-file-meta">{PENDING_META[p.status]}</span>
                      )}
                    </div>
                    {p.attachment && <Warnings attachment={p.attachment} />}
                    <IconButton
                      size="small"
                      aria-label={p.status === "uploading" ? `Cancelar la subida de «${p.name}»` : `Quitar «${p.name}»`}
                      disabled={disabled || p.status === "sent"}
                      onClick={() => onRemovePending(p.key)}
                      sx={{ color: "var(--chat-text-muted)" }}
                    >
                      <Close fontSize="small" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        <section className="chat-files-section">
          <h3>Generados</h3>
          {generated.length > 0 ? (
            <ul className="chat-files-list">
              {generated.map((file) => (
                <li key={file.file_id} className="chat-file">
                  <ReportFileLink file={file} compact />
                </li>
              ))}
            </ul>
          ) : (
            <p className="chat-files-empty">Los archivos que genere el agente aparecerán aquí.</p>
          )}
        </section>
      )}
    </aside>
  );
};
