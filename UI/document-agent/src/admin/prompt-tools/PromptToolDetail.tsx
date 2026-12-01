// src/admin/prompt-tools/PromptToolDetail.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import { Button, CircularProgress, Tab, Tabs, Tooltip } from "@mui/material";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { deletePromptTool, updatePromptTool, type PromptTool } from "../../utils/api/promptTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { ResourceActivityTab } from "../audit/ResourceActivityTab";
import { DATA_CLASS_LABELS, isUuid } from "../capabilities/capabilityLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ResourceMatrix } from "../components/permissionMatrix/ResourceMatrix";
import { StatusBadge } from "../components/StatusBadge";
import { PromptToolEditor } from "./PromptToolEditor";
import { formFromTool, isDirty, type PromptToolForm } from "./promptToolForm";
import { enableBlocker, testBadge } from "./promptToolLabels";
import { LEAVE_MESSAGE, usePromptTool, useUnsavedChanges } from "./usePromptTools";
import "../components/components.css";
import "./prompt-tools.css";

type DetailTab = "editor" | "access" | "activity";

const LIST = "/admin/prompt-tools";

/** /admin/prompt-tools/:id. Keyed by :id so another tool starts with fresh state. */
export const PromptToolDetail = () => {
  const { id = "" } = useParams();
  return <PromptToolDetailPage key={id} id={id} />;
};

const BackLink = ({ dirty }: { dirty: boolean }) => (
  <Link
    to={LIST}
    className="admin-back-link"
    onClick={(e) => {
      if (dirty && !window.confirm(LEAVE_MESSAGE)) e.preventDefault();
    }}
  >
    <ArrowBack fontSize="small" /> Herramientas
  </Link>
);

const PromptToolDetailPage = ({ id }: { id: string }) => {
  const valid = isUuid(id);
  const detail = usePromptTool(valid ? id : null);
  const tool = detail.data;

  if (!valid) {
    return (
      <section className="admin-card">
        <BackLink dirty={false} />
        <p className="admin-msg admin-msg--error">La herramienta no existe.</p>
      </section>
    );
  }
  if (!tool) {
    return (
      <section className="admin-card">
        <BackLink dirty={false} />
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
  return <LoadedTool tool={tool} setTool={detail.setData} reload={detail.reload} loadError={detail.error} />;
};

interface LoadedToolProps {
  tool: PromptTool;
  setTool: (tool: PromptTool) => void;
  reload: () => void;
  loadError: string | null;
}

const LoadedTool = ({ tool, setTool, reload, loadError }: LoadedToolProps) => {
  const navigate = useNavigate();
  const { token, permissions } = useAdmin();
  const open = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const canRbac = open.includes("rbac");
  const canAudit = open.includes("audit");
  // Lives here (not in the editor) so switching tabs keeps unsaved changes
  const [form, setForm] = useState<PromptToolForm>(() => formFromTool(tool));
  const [searchParams, setSearchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dirty = isDirty(tool, form);
  useUnsavedChanges(dirty);

  const available: DetailTab[] = ["editor", ...(canRbac ? (["access"] as const) : []), ...(canAudit ? (["activity"] as const) : [])];
  const requested = searchParams.get("tab") as DetailTab | null;
  const tab: DetailTab = requested && available.includes(requested) ? requested : "editor";
  const badge = testBadge(tool);
  const blocker = enableBlocker(tool, dirty);

  const setEnabled = async (enabled: boolean) => {
    setError(null);
    setSwitching(true);
    try {
      const { data } = await updatePromptTool(token, tool.id, { enabled });
      setTool(data);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setSwitching(false);
    }
  };

  const remove = async () => {
    setError(null);
    setDeleting(true);
    try {
      await deletePromptTool(token, tool.id);
      navigate(LIST, { replace: true });
    } catch (e) {
      setError(apiErrorMessage(e));
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const switchButton = (
    <Button
      variant={tool.enabled ? "outlined" : "contained"}
      size="small"
      disabled={switching || blocker !== null}
      onClick={() => void setEnabled(!tool.enabled)}
    >
      {switching ? "Enviando…" : tool.enabled ? "Desactivar" : "Activar"}
    </Button>
  );

  return (
    <>
      <section className="admin-card">
        <BackLink dirty={dirty} />
        <div className="admin-detail-head">
          <div className="admin-pt-head">
            <h2>{tool.name}</h2>
            <code>{tool.key}</code>
            <StatusBadge tone="muted">v{tool.version}</StatusBadge>
            <StatusBadge tone={tool.enabled ? "ok" : "muted"}>{tool.enabled ? "Activa" : "Inactiva"}</StatusBadge>
            <StatusBadge tone={badge.tone}>{badge.text}</StatusBadge>
            <StatusBadge tone="muted">Datos: {DATA_CLASS_LABELS[tool.data_class]}</StatusBadge>
          </div>
          <div className="admin-row-actions">
            {blocker ? (
              <Tooltip title={blocker}>
                <span>{switchButton}</span>
              </Tooltip>
            ) : (
              switchButton
            )}
          </div>
        </div>
        {blocker && <p className="admin-field-hint">{blocker}</p>}
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
        {loadError && (
          <p className="admin-msg admin-msg--error" role="alert">
            {loadError}{" "}
            <Button size="small" onClick={reload}>
              Reintentar
            </Button>
          </p>
        )}
        <Tabs
          value={tab}
          onChange={(_, value: DetailTab) => setSearchParams(value === "editor" ? {} : { tab: value }, { replace: true })}
          aria-label="Secciones de la herramienta"
          className="admin-tabs"
          variant="scrollable"
          allowScrollButtonsMobile
        >
          <Tab value="editor" label="Editor" />
          {canRbac && <Tab value="access" label="Quién la puede usar" />}
          {canAudit && <Tab value="activity" label="Actividad" />}
        </Tabs>
      </section>
      {tab === "editor" && (
        <>
          <PromptToolEditor
            tool={tool}
            form={form}
            setForm={setForm}
            onSaved={(saved) => {
              setTool(saved);
              setForm(formFromTool(saved));
            }}
            onTested={reload}
          />
          <section className="admin-card">
            <div className="admin-card-head">
              <p className="admin-muted">Eliminar la herramienta borra también sus permisos.</p>
              <Button size="small" color="error" onClick={() => setConfirmDelete(true)}>
                Eliminar herramienta
              </Button>
            </div>
          </section>
        </>
      )}
      {tab === "access" && (
        <section className="admin-card">
          <h2>Quién la puede usar</h2>
          <p className="admin-muted">Quien la use también necesita permiso de uso sobre su modelo ({tool.config.model}).</p>
          <ResourceMatrix key={tool.key} resource={{ type: "capability", id: tool.key, action: "use", label: tool.name }} />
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
      <ConfirmDialog
        open={confirmDelete}
        title="¿Eliminar herramienta?"
        message={`Se eliminará «${tool.name}». Se borrarán también sus permisos.`}
        confirmLabel="Eliminar"
        destructive
        busy={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void remove()}
      />
    </>
  );
};
