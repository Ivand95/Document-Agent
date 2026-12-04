// src/admin/users/UserReportsTab.tsx
import { Button, CircularProgress } from "@mui/material";
import { useCallback, useState } from "react";
import { formatBytes } from "../../chat/attachmentRules";
import { safeFileUrl } from "../../chat/reportRules";
import { formatTag, reportFileName, sourceLines, timeLeftText } from "../../chat/reportsList";
import { listUserReports, type AdminReport } from "../../utils/api/reports";
import { BACKEND_URL } from "../../utils/axios";
import { isReportMissing, reportDownloadError, saveReport } from "../../utils/reportDownload";
import { useAdmin } from "../adminContext";
import { DataTable, type Column } from "../components/DataTable";
import { formatDateTime } from "../format";
import { useApiResource } from "../useApiResource";

/** /admin/users/:id?tab=reports: the person's saved reports, for an admin of the `reports` area.
 * Render it with key={userId}, so the download state starts over for each user. */
export const UserReportsTab = ({ userId, userName }: { userId: string; userName: string }) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => listUserReports(token, userId, signal).then(({ data }) => data.reports),
    [token, userId],
  );
  const reports = useApiResource(`admin-reports:${userId}`, load);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const titleOf = (report: AdminReport) => report.title || "Informe";

  const download = async (report: AdminReport) => {
    // Like the chat: the admin's token only goes to our own backend
    const url = safeFileUrl(report.url, BACKEND_URL);
    if (!url) {
      setError(`«${titleOf(report)}»: el archivo no está disponible.`);
      return;
    }
    setBusy(report.id);
    setError(null);
    try {
      await saveReport(token, { url, filename: reportFileName(report) });
    } catch (e) {
      setError(`«${titleOf(report)}»: ${reportDownloadError(e)}`);
      if (isReportMissing(e)) reports.reload();
    } finally {
      setBusy(null);
    }
  };

  const columns: Column<AdminReport>[] = [
    {
      key: "report",
      header: "Informe",
      render: (report) => (
        <div className="admin-report-name">
          <span>
            <span className="admin-report-tag">{formatTag(report)}</span> {titleOf(report)}
          </span>
          <small className="admin-muted">{formatBytes(report.size_bytes)}</small>
        </div>
      ),
    },
    {
      key: "sources",
      header: "Fuentes",
      render: (report) => {
        const { lines, more } = sourceLines(report.sources);
        return lines.length ? `${lines.join(" · ")}${more ? ` · +${more}` : ""}` : "—";
      },
    },
    { key: "created", header: "Creado", render: (report) => formatDateTime(report.created_at) },
    { key: "expires", header: "Caduca", render: (report) => timeLeftText(report.expires_at) },
    {
      key: "download",
      header: "Acciones",
      render: (report) => (
        <Button
          size="small"
          aria-label={`Descargar «${titleOf(report)}»`}
          aria-busy={busy === report.id}
          disabled={busy !== null}
          onClick={() => void download(report)}
          startIcon={busy === report.id ? <CircularProgress size={14} aria-hidden /> : undefined}
        >
          Descargar
        </Button>
      ),
    },
  ];

  const count = reports.data?.length ?? 0;
  return (
    <section className="admin-card">
      <h2>Informes{reports.data ? ` · ${count} ${count === 1 ? "guardado" : "guardados"}` : ""}</h2>
      <p className="admin-muted">Las descargas quedan registradas en la auditoría.</p>
      <DataTable
        caption={`Informes de ${userName}`}
        columns={columns}
        rows={reports.data}
        rowKey={(report) => report.id}
        error={reports.error}
        onRetry={reports.reload}
        emptyText="Esta persona no tiene informes guardados."
      />
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
};
