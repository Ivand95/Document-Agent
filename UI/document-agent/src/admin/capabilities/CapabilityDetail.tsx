import ArrowBack from "@mui/icons-material/ArrowBack";
import { Button, CircularProgress, Tab, Tabs } from "@mui/material";
import { useCallback, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { deleteCapability, listCapabilities, updateCapability } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { ResourceActivityTab } from "../audit/ResourceActivityTab";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ResourceMatrix } from "../components/permissionMatrix/ResourceMatrix";
import { StatusBadge } from "../components/StatusBadge";
import { Toggle } from "../components/Toggle";
import { useApiResource } from "../useApiResource";
import { DATA_CLASS_LABELS, KIND_LABELS, RISK_LABELS, isUuid } from "./capabilityLabels";
import { ConnectionsTab } from "./ConnectionsTab";
import { GeneralTab } from "./GeneralTab";
import { OperationsTab } from "./OperationsTab";
import { useCapabilityCatalog, useCapabilityDetail } from "./useCapabilities";
import "../components/components.css";
import "./capabilities.css";

type DetailTab = "operations" | "general" | "connections" | "access" | "activity";

/** /admin/capabilities/:id (spec §6.3). :id may also be a key (audit links): it redirects to the id.
 * Keyed by :id so moving to another capability starts with fresh state (dialogs, errors, tabs' state). */
export const CapabilityDetail = () => {
  const { id = "" } = useParams();
  return <CapabilityDetailPage key={id} id={id} />;
};

const CapabilityDetailPage = ({ id }: { id: string }) => {
  const location = useLocation();
  const byId = isUuid(id);
  const { token, permissions } = useAdmin();
  const navigate = useNavigate();
  const open = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const canRbac = open.includes("rbac");
  const canAudit = open.includes("audit");
  const detail = useCapabilityDetail(byId ? id : null);
  const catalog = useCapabilityCatalog();
  const loadByKey = useCallback(
    (signal: AbortSignal) =>
      listCapabilities(token, null, signal).then(({ data }) => ({
        match: data.capabilities.find((c) => c.key === id) ?? null,
      })),
    [token, id],
  );
  const byKey = useApiResource(byId ? null : `key:${id}`, loadByKey);
  const [searchParams, setSearchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const back = (
    <Link to="/admin/capabilities" className="admin-back-link">
      <ArrowBack fontSize="small" /> Capacidades
    </Link>
  );

  if (!byId) {
    if (byKey.data?.match) return <Navigate to={`/admin/capabilities/${byKey.data.match.id}${location.search}`} replace />;
    return (
      <section className="admin-card">
        {back}
        {byKey.error ? (
          <p className="admin-msg admin-msg--error">{byKey.error}</p>
        ) : byKey.data ? (
          <p className="admin-msg admin-msg--error">Capacidad no encontrada.</p>
        ) : (
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        )}
      </section>
    );
  }

  const capability = detail.data;
  if (!capability) {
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

  const available: DetailTab[] = [
    "operations",
    "general",
    "connections",
    ...(canRbac ? (["access"] as const) : []),
    ...(canAudit ? (["activity"] as const) : []),
  ];
  const requested = searchParams.get("tab") as DetailTab | null;
  const tab: DetailTab = requested && available.includes(requested) ? requested : "operations";
  const deletable = !(capability.kind === "tool" && capability.in_code);

  const toggle = async (enabled: boolean) => {
    setError(null);
    try {
      const { data } = await updateCapability(token, capability.id, { enabled });
      detail.setData((current) => ({ ...current, ...data }));
      return true;
    } catch (e) {
      setError(apiErrorMessage(e));
      return false;
    }
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await deleteCapability(token, capability.id);
      navigate("/admin/capabilities", { replace: true });
    } catch (e) {
      setError(apiErrorMessage(e));
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  return (
    <>
      <section className="admin-card">
        {back}
        <div className="admin-detail-head">
          <div>
            <div className="admin-cap-head">
              <h2>{capability.name}</h2>
              <code>{capability.key}</code>
              <StatusBadge tone="muted">{KIND_LABELS[capability.kind]}</StatusBadge>
              <span>{RISK_LABELS[capability.risk]}</span>
              <StatusBadge tone="muted">Datos: {DATA_CLASS_LABELS[capability.data_class]}</StatusBadge>
            </div>
            {capability.description && <p className="admin-muted">{capability.description}</p>}
            {capability.kind === "tool" && capability.in_code === false && (
              <p className="admin-msg admin-msg--warn">Esta herramienta ya no existe en el código: no se puede activar.</p>
            )}
          </div>
          <div className="admin-row-actions">
            <label className="admin-cap-head">
              <Toggle checked={capability.enabled} label={`Activar ${capability.name}`} onChange={toggle} />
              {capability.enabled ? "Activa" : "Desactivada"}
            </label>
            {deletable && (
              <Button size="small" color="error" onClick={() => setConfirmDelete(true)}>
                Eliminar
              </Button>
            )}
          </div>
        </div>
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
        <Tabs
          value={tab}
          onChange={(_, value: DetailTab) => setSearchParams(value === "operations" ? {} : { tab: value }, { replace: true })}
          aria-label="Secciones de la capacidad"
          className="admin-tabs"
          variant="scrollable"
          allowScrollButtonsMobile
        >
          <Tab value="operations" label="Operaciones" />
          <Tab value="general" label="General" />
          <Tab value="connections" label="Conexiones" />
          {canRbac && <Tab value="access" label="Quién la puede usar" />}
          {canAudit && <Tab value="activity" label="Actividad" />}
        </Tabs>
      </section>
      {tab === "operations" && (
        <OperationsTab
          capability={capability}
          onChange={(update) => detail.setData((current) => ({ ...current, operations: update(current.operations) }))}
          onReload={detail.reload}
        />
      )}
      {tab === "general" && (
        <GeneralTab
          key={capability.id}
          capability={capability}
          onSaved={(saved) => detail.setData((current) => ({ ...current, ...saved }))}
        />
      )}
      {tab === "connections" && (
        <ConnectionsTab
          capability={capability}
          secretsConfigured={catalog.data?.secrets_configured ?? null}
          onChange={(update) => detail.setData((current) => ({ ...current, connections: update(current.connections) }))}
          onReload={detail.reload}
        />
      )}
      {tab === "access" && (
        <section className="admin-card">
          <h2>Quién la puede usar</h2>
          <p className="admin-muted">Roles que pueden usar esta capacidad. Además tiene que estar activa.</p>
          <ResourceMatrix
            key={capability.key}
            resource={{ type: "capability", id: capability.key, action: "use", label: capability.name }}
          />
        </section>
      )}
      {tab === "activity" && (
        <ResourceActivityTab
          key={capability.key}
          resourceType="capability"
          resourceId={capability.key}
          emptyText="No hay actividad registrada sobre esta capacidad."
        />
      )}
      <ConfirmDialog
        open={confirmDelete}
        title="¿Eliminar capacidad?"
        message={`Se eliminará «${capability.name}» junto con sus operaciones, sus conexiones (y sus secretos) y todos los permisos sobre ella.`}
        confirmLabel="Eliminar"
        destructive
        busy={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void remove()}
      />
    </>
  );
};
