// src/chat/ReportsPanel.tsx
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import { Button, CircularProgress, IconButton } from "@mui/material";
import type { SavedReport } from "../utils/api/reports";
import { formatBytes } from "./attachmentRules";
import { formatWhen } from "./conversationChoice";
import { ReportFileLink } from "./ReportFileLink";
import { expiryText, formatTag, sourceLines, splitReports, toReportFile } from "./reportsList";
import type { ReportsList } from "./useReports";

interface ReportsPanelProps {
  list: ReportsList | null;
  error: string | null;
  /** The open conversation (null: a new one without an id yet) */
  conversationId: string | null;
  onRetry: () => void;
  onDelete: (report: SavedReport) => void;
  /** A download found the report gone: reload */
  onMissing: () => void;
}

const ReportCard = ({
  report,
  onDelete,
  onMissing,
}: {
  report: SavedReport;
  onDelete: (report: SavedReport) => void;
  onMissing: () => void;
}) => {
  const expiry = expiryText(report.expires_at);
  const { lines, more } = sourceLines(report.sources);
  const title = report.title || "Informe";
  return (
    <li className="chat-report">
      <div className="chat-report-head">
        <span className="chat-report-tag">{formatTag(report)}</span>
        <span className="chat-report-title" title={title}>
          {title}
        </span>
      </div>
      <span className="chat-report-meta">
        {formatWhen(report.created_at)} · {formatBytes(report.size_bytes)}
        {expiry && <span className="chat-report-expiry"> · {expiry}</span>}
      </span>
      {lines.length > 0 && (
        <span className="chat-report-meta">
          {lines.join(" · ")}
          {more > 0 && ` · +${more}`}
        </span>
      )}
      <div className="chat-report-actions">
        <ReportFileLink file={toReportFile(report)} compact onMissing={onMissing} />
        <IconButton
          size="small"
          aria-label={`Borrar «${title}»`}
          onClick={() => onDelete(report)}
          sx={{ color: "var(--chat-text-muted)" }}
        >
          <DeleteOutline fontSize="small" />
        </IconButton>
      </div>
    </li>
  );
};

/** «Tus informes»: the reports agent's files panel content */
export const ReportsPanel = ({ list, error, conversationId, onRetry, onDelete, onMissing }: ReportsPanelProps) => {
  if (error) {
    return (
      <p className="chat-files-error" role="alert">
        {error}{" "}
        <Button size="small" onClick={onRetry}>
          Reintentar
        </Button>
      </p>
    );
  }
  if (!list) {
    return (
      <div className="chat-sidebar-loading">
        <CircularProgress size={20} sx={{ color: "var(--chat-text)" }} aria-label="Cargando informes" />
      </div>
    );
  }
  const { here, others } = splitReports(list.reports, conversationId);
  return (
    <>
      <p className="chat-reports-note">Se guardan {list.retentionDays} días</p>
      {list.reports.length === 0 && (
        <p className="chat-files-empty">Aún no tienes informes. Pide uno «en Excel», «en PDF» o «como presentación».</p>
      )}
      {here.length > 0 && (
        <section className="chat-files-section">
          <h3>En esta conversación</h3>
          <ul className="chat-reports">
            {here.map((r) => (
              <ReportCard key={r.id} report={r} onDelete={onDelete} onMissing={onMissing} />
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && (
        <section className="chat-files-section">
          <h3>Todos tus informes</h3>
          <ul className="chat-reports">
            {others.map((r) => (
              <ReportCard key={r.id} report={r} onDelete={onDelete} onMissing={onMissing} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
};
