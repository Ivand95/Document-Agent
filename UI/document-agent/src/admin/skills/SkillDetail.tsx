// src/admin/skills/SkillDetail.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import { Button, CircularProgress, Tab, Tabs, Tooltip } from "@mui/material";
import { useCallback, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { activateSkillVersion, listSkills, type SkillVersion } from "../../utils/api/skills";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { ResourceActivityTab } from "../audit/ResourceActivityTab";
import { isUuid } from "../capabilities/capabilityLabels";
import { shortSha } from "../code-tools/codeToolLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { formatDateTime } from "../format";
import { useApiResource } from "../useApiResource";
import { activeVersionText, isBuiltin } from "./skillLabels";
import { SkillUploadDialog } from "./SkillUploadDialog";
import { useSkill } from "./useSkills";
import "../components/components.css";
import "../code-tools/code-tools.css";
import "./skills.css";

type DetailTab = "versions" | "activity";

const ACTIVATE_MESSAGE = "Su nombre, descripción y clase de datos pasan a ser los del skill. La clase de datos nunca baja.";

/** /admin/skills/:id. :id may also be the skill's key (audit links): it redirects to the id.
 * Keyed by :id so another skill starts with fresh state. */
export const SkillDetail = () => {
  const { id = "" } = useParams();
  return <SkillDetailPage key={id} id={id} />;
};

const SkillDetailPage = ({ id }: { id: string }) => {
  const location = useLocation();
  const byId = isUuid(id);
  const { token, permissions } = useAdmin();
  const open = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const canAudit = open.includes("audit");
  const canCapabilities = open.includes("capabilities");
  const detail = useSkill(byId ? id : null);
  const loadByKey = useCallback(
    (signal: AbortSignal) =>
      listSkills(token, signal).then(({ data }) => ({ match: data.skills.find((s) => s.key === id) ?? null })),
    [token, id],
  );
  const byKey = useApiResource(byId ? null : `skill-key:${id}`, loadByKey);
  const [searchParams, setSearchParams] = useSearchParams();
  // The version stays set while the dialog closes, so its title doesn't flicker
  const [toActivate, setToActivate] = useState<SkillVersion | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState({ open: false, key: 0 });

  const back = (
    <Link to="/admin/skills" className="admin-back-link">
      <ArrowBack fontSize="small" /> Skills
    </Link>
  );

  if (!byId) {
    if (byKey.data?.match) return <Navigate to={`/admin/skills/${byKey.data.match.id}${location.search}`} replace />;
    return (
      <section className="admin-card">
        {back}
        {byKey.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {byKey.error}{" "}
            <Button size="small" onClick={byKey.reload}>
              Reintentar
            </Button>
          </p>
        ) : byKey.data ? (
          <p className="admin-msg admin-msg--error">El skill no existe.</p>
        ) : (
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        )}
      </section>
    );
  }

  const data = detail.data;
  if (!data) {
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

  const { skill } = data;
  const versions = [...data.versions].sort((a, b) => b.version - a.version);
  const active = skill.config?.active_version;
  const builtin = isBuiltin(skill);
  const tab: DetailTab = searchParams.get("tab") === "activity" && canAudit ? "activity" : "versions";

  const askActivate = (row: SkillVersion) => {
    setToActivate(row);
    setConfirmOpen(true);
  };

  const activate = async () => {
    if (!toActivate) return;
    const target = toActivate;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { data: capability } = await activateSkillVersion(token, target.id);
      detail.setData((prev) => ({ ...prev, skill: capability }));
      setNotice(`v${target.version} es ahora la versión activa.`);
      detail.reload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  };

  const columns: Column<SkillVersion>[] = [
    {
      key: "version",
      header: "Versión",
      render: (row) => (
        <span className="admin-ct-head">
          v{row.version}
          {row.version === active && <StatusBadge tone="ok">Activa</StatusBadge>}
        </span>
      ),
    },
    { key: "source", header: "Origen", render: (row) => (row.source === "builtin" ? "Incluida" : "Subida") },
    { key: "uploaded", header: "Subida", render: (row) => `${row.uploaded_by} · ${formatDateTime(row.uploaded_at)}` },
    {
      key: "warnings",
      header: "Avisos",
      render: (row) => (row.report.warnings?.length ? row.report.warnings.length : "—"),
    },
    {
      key: "sha",
      header: "sha256",
      render: (row) => (
        <Tooltip title={row.sha256}>
          <code tabIndex={0}>{shortSha(row.sha256)}</code>
        </Tooltip>
      ),
    },
    {
      key: "actions",
      header: "Acciones",
      className: "admin-col-actions",
      render: (row) => (
        <span className="admin-row-actions">
          <Button size="small" component={Link} to={`/admin/skills/${skill.id}/versions/${row.id}`}>
            Revisar
          </Button>
          {row.version !== active && (
            <Button size="small" disabled={busy} onClick={() => askActivate(row)}>
              Activar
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
            <h2>{skill.name}</h2>
            <code>{skill.key}</code>
            <StatusBadge tone={typeof active === "number" ? "ok" : "muted"}>
              {typeof active === "number" ? `${activeVersionText(skill)} activa` : "Sin versión activa"}
            </StatusBadge>
            <StatusBadge tone={skill.enabled ? "ok" : "muted"}>{skill.enabled ? "Habilitado" : "Deshabilitado"}</StatusBadge>
            {builtin && <StatusBadge tone="muted">Incluido en la app</StatusBadge>}
          </div>
          <div className="admin-row-actions">
            {canCapabilities && (
              <Button size="small" component={Link} to={`/admin/capabilities/${skill.id}`}>
                Gestionar en Capacidades
              </Button>
            )}
            {!builtin && (
              <Button size="small" variant="contained" onClick={() => setDialog((d) => ({ open: true, key: d.key + 1 }))}>
                Subir nueva versión
              </Button>
            )}
          </div>
        </div>
        <p className="admin-muted">{skill.description}</p>
        {builtin && <p className="admin-field-hint">Los skills incluidos en la app se actualizan con la aplicación.</p>}
        {notice && (
          <p className="admin-msg admin-msg--ok" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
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
          onChange={(_, value: DetailTab) => setSearchParams(value === "versions" ? {} : { tab: value }, { replace: true })}
          aria-label="Secciones del skill"
          className="admin-tabs"
        >
          <Tab value="versions" label="Versiones" />
          {canAudit && <Tab value="activity" label="Actividad" />}
        </Tabs>
      </section>
      {tab === "versions" && (
        <section className="admin-card">
          <DataTable
            columns={columns}
            rows={versions}
            rowKey={(row) => row.id}
            emptyText="Este skill no tiene versiones."
            caption={`Versiones de ${skill.name}`}
          />
        </section>
      )}
      {tab === "activity" && (
        <ResourceActivityTab
          key={skill.key}
          resourceType="capability"
          resourceId={skill.key}
          emptyText="No hay actividad registrada sobre este skill."
        />
      )}
      <ConfirmDialog
        open={confirmOpen}
        title={`¿Activar v${toActivate?.version ?? ""}?`}
        message={ACTIVATE_MESSAGE}
        confirmLabel="Activar"
        busy={busy}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void activate()}
      />
      {!builtin && (
        <SkillUploadDialog
          key={dialog.key}
          open={dialog.open}
          onClose={(uploaded) => {
            setDialog((d) => ({ ...d, open: false }));
            if (uploaded) detail.reload();
          }}
        />
      )}
    </>
  );
};
