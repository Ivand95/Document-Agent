// src/admin/code-tools/CodeToolDetail.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import {
  Button,
  CircularProgress,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import {
  rollbackCodeTool,
  type CodeToolVersion,
} from "../../utils/api/codeTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { ResourceActivityTab } from "../audit/ResourceActivityTab";
import { DATA_CLASS_LABELS, isUuid } from "../capabilities/capabilityLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataTable, type Column } from "../components/DataTable";
import { ResourceMatrix } from "../components/permissionMatrix/ResourceMatrix";
import { StatusBadge } from "../components/StatusBadge";
import { formatDateTime } from "../format";
import { testSummary, versionActions } from "./codeReview";
import { STATUS, activeVersionLabel } from "./codeToolLabels";
import { UploadDialog } from "./UploadDialog";
import { useCodeToolVersions } from "./useCodeTools";
import "../components/components.css";
import "./code-tools.css";
import { Restore, Visibility } from "@mui/icons-material";

type DetailTab = "versions" | "access" | "activity";

const LIST = "/admin/code-tools";

const back = (
  <Link to={LIST} className="admin-back-link">
    <ArrowBack fontSize="small" /> Herramientas de código
  </Link>
);

/** /admin/code-tools/:id. Keyed by :id so another tool starts with fresh state. */
export const CodeToolDetail = () => {
  const { id = "" } = useParams();
  return <CodeToolDetailPage key={id} id={id} />;
};

const CodeToolDetailPage = ({ id }: { id: string }) => {
  const valid = isUuid(id);
  const detail = useCodeToolVersions(valid ? id : null);
  const { token, permissions } = useAdmin();
  const open = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const [searchParams, setSearchParams] = useSearchParams();
  const [dialog, setDialog] = useState({ open: false, key: 0 });
  const [rollback, setRollback] = useState<CodeToolVersion | null>(null);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!valid) {
    return (
      <section className="admin-card">
        {back}
        <p className="admin-msg admin-msg--error">La herramienta no existe.</p>
      </section>
    );
  }
  if (!detail.data) {
    return (
      <section className="admin-card">
        {back}
        {detail.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {detail.error}{" "}
            <Button size="small" onClick={detail.reload}>
              Reintentar
            </Button>
          </p>
        ) : (
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        )}
      </section>
    );
  }

  const { tool, versions } = detail.data;
  const active = tool.config?.active_version;
  const available: DetailTab[] = [
    "versions",
    ...(open.includes("rbac") ? (["access"] as const) : []),
    ...(open.includes("audit") ? (["activity"] as const) : []),
  ];
  const requested = searchParams.get("tab") as DetailTab | null;
  const tab: DetailTab =
    requested && available.includes(requested) ? requested : "versions";
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);

  const doRollback = async () => {
    if (!rollback) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { data } = await rollbackCodeTool(token, tool.id, rollback.version);
      detail.setData((prev) => ({ ...prev, tool: data }));
      setNotice(`v${rollback.version} es ahora la versión activa.`);
      detail.reload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
      setRollbackOpen(false);
    }
  };

  const columns: Column<CodeToolVersion>[] = [
    {
      key: "version",
      header: "Versión",
      render: (row) => <Typography variant="body2">v{row.version}</Typography>,
    },
    {
      key: "status",
      header: "Estado",
      render: (row) => (
        <span className="admin-ct-head">
          {row.version === active && (
            <StatusBadge tone="ok">Activa</StatusBadge>
          )}
          <StatusBadge tone={STATUS[row.status].tone}>
            {STATUS[row.status].label}
          </StatusBadge>
        </span>
      ),
    },
    {
      key: "uploaded",
      header: "Subida",
      render: (row) =>
        `${row.uploaded_by} · ${formatDateTime(row.uploaded_at)}`,
    },
    {
      key: "reviewed",
      header: "Revisada",
      render: (row) =>
        row.reviewed_by ? (
          <Tooltip
            title={row.review_note ?? ""}
            disableHoverListener={!row.review_note}
          >
            <span tabIndex={row.review_note ? 0 : undefined}>
              {row.reviewed_by} · {formatDateTime(row.reviewed_at)}
              {row.self_approved ? " (autorrevisión)" : ""}
              {row.review_note ? " 💬" : ""}
            </span>
          </Tooltip>
        ) : (
          "—"
        ),
    },
    {
      key: "tests",
      header: "Pruebas",
      render: (row) => {
        const summary = testSummary(row.report);
        return summary ? `${summary.passed}/${summary.total}` : "—";
      },
    },
    {
      key: "actions",
      header: "",
      className: "admin-col-actions",
      render: (row) => (
        <span className="admin-row-actions">
          <Link
            to={`/admin/code-tools/${tool.id}/versions/${row.id}`}
            className="admin-link"
          >
            <Tooltip title="Ver detalles de la versión" disableInteractive>
              <Visibility />
            </Tooltip>
          </Link>
          {versionActions(row, active).rollback && (
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                setRollback(row);
                setRollbackOpen(true);
              }}
            >
              <Tooltip title="Volver a esta versión" disableInteractive>
                <Restore />
              </Tooltip>
            </Button>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <section className="admin-card">
        {back}
        <div className="admin-detail-head">
          <div className="admin-ct-head">
            <h2>{tool.name}</h2>
            <code>{tool.key}</code>
            <StatusBadge tone={active ? "ok" : "muted"}>
              {active
                ? `Activa ${activeVersionLabel(tool)}`
                : activeVersionLabel(tool)}
            </StatusBadge>
            <StatusBadge tone={tool.enabled ? "ok" : "muted"}>
              {tool.enabled ? "Activa" : "Inactiva"}
            </StatusBadge>
            <StatusBadge tone="muted">
              Datos: {DATA_CLASS_LABELS[tool.data_class]}
            </StatusBadge>
          </div>
          <div className="admin-row-actions">
            <Button
              variant="contained"
              size="small"
              onClick={() => setDialog((d) => ({ open: true, key: d.key + 1 }))}
            >
              Subir nueva versión
            </Button>
          </div>
        </div>
        <p className="admin-field-hint">
          {open.includes("capabilities") ? (
            <Link to={`/admin/capabilities/${tool.id}`} className="admin-link">
              Activar en Capacidades
            </Link>
          ) : (
            "La activa un administrador de Capacidades."
          )}
        </p>
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="admin-msg admin-msg--ok" role="status">
            {notice}
          </p>
        )}
        {detail.error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {detail.error}{" "}
            <Button size="small" onClick={detail.reload}>
              Reintentar
            </Button>
          </p>
        )}
        <Tabs
          value={tab}
          onChange={(_, value: DetailTab) =>
            setSearchParams(value === "versions" ? {} : { tab: value }, {
              replace: true,
            })
          }
          aria-label="Secciones de la herramienta"
          className="admin-tabs"
          variant="scrollable"
          allowScrollButtonsMobile
        >
          <Tab value="versions" label="Versiones" />
          {available.includes("access") && (
            <Tab value="access" label="Quién la puede usar" />
          )}
          {available.includes("activity") && (
            <Tab value="activity" label="Actividad" />
          )}
        </Tabs>
      </section>
      {tab === "versions" && (
        <section className="admin-card">
          <DataTable
            columns={columns}
            rows={newestFirst}
            rowKey={(row) => row.id}
            emptyText="Esta herramienta no tiene versiones."
            caption="Versiones"
          />
        </section>
      )}
      {tab === "access" && (
        <section className="admin-card">
          <h2>Quién la puede usar</h2>
          <p className="admin-muted">
            Si usa un modelo (ctx.llm), quien la use también necesita permiso de
            uso sobre ese modelo.
          </p>
          <ResourceMatrix
            key={tool.key}
            resource={{
              type: "capability",
              id: tool.key,
              action: "use",
              label: tool.name,
            }}
          />
        </section>
      )}
      {tab === "activity" && (
        <ResourceActivityTab
          key={tool.key}
          resourceType="capability"
          resourceId={tool.key}
          emptyText="No hay actividad registrada sobre esta herramienta."
        />
      )}
      <UploadDialog
        key={dialog.key}
        open={dialog.open}
        currentToolId={tool.id}
        onClose={(uploaded) => {
          setDialog((d) => ({ ...d, open: false }));
          if (uploaded) detail.reload();
        }}
      />
      <ConfirmDialog
        open={rollbackOpen}
        title={`¿Volver a v${rollback?.version ?? ""}?`}
        message="Pasará a ser la versión activa. Ya fue aprobada por otro administrador."
        confirmLabel="Volver a esta versión"
        busy={busy}
        onCancel={() => setRollbackOpen(false)}
        onConfirm={() => void doRollback()}
      />
    </>
  );
};
