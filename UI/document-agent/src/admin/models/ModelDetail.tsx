// src/admin/models/ModelDetail.tsx
import ArrowBack from "@mui/icons-material/ArrowBack";
import { Button, CircularProgress, Tab, Tabs } from "@mui/material";
import { useCallback, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { MAX_QUERY, deleteModel, listModels, updateModel } from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { ResourceActivityTab } from "../audit/ResourceActivityTab";
import { isUuid } from "../capabilities/capabilityLabels";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ResourceMatrix } from "../components/permissionMatrix/ResourceMatrix";
import { StatusBadge } from "../components/StatusBadge";
import { Toggle } from "../components/Toggle";
import { useApiResource } from "../useApiResource";
import { ModelGeneralTab } from "./ModelGeneralTab";
import { DATA_CLASS_LABELS, providerLabel, splitRef } from "./modelLabels";
import { useModelDetail } from "./useModels";
import "../components/components.css";
import "./models.css";

type DetailTab = "general" | "access" | "activity";

/** /admin/models/:id (spec §5). :id may also be a ref (audit and usage links): it redirects to the id.
 * Keyed by :id so moving to another model starts with fresh state. */
export const ModelDetail = () => {
  const { id = "" } = useParams();
  return <ModelDetailPage key={id} id={id} />;
};

const ModelDetailPage = ({ id }: { id: string }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const byId = isUuid(id);
  const { token, permissions } = useAdmin();
  const open = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const canRbac = open.includes("rbac");
  const canAudit = open.includes("audit");
  const detail = useModelDetail(byId ? id : null);
  const loadByRef = useCallback(
    (signal: AbortSignal) => {
      const parts = splitRef(id);
      if (!parts) return Promise.resolve({ match: null });
      // The backend caps q at MAX_QUERY characters (model ids go up to 150): search a prefix, match the exact ref
      return listModels(
        token,
        { provider: parts.provider, enabled: null, q: parts.modelId.slice(0, MAX_QUERY), limit: 500, offset: 0 },
        signal,
      ).then(({ data }) => ({ match: data.models.find((m) => m.ref === id) ?? null }));
    },
    [token, id],
  );
  const byRef = useApiResource(byId ? null : `ref:${id}`, loadByRef);
  const [searchParams, setSearchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const back = (
    <Link to="/admin/models" className="admin-back-link">
      <ArrowBack fontSize="small" /> Modelos
    </Link>
  );

  if (!byId) {
    if (byRef.data?.match) return <Navigate to={`/admin/models/${byRef.data.match.id}${location.search}`} replace />;
    return (
      <section className="admin-card">
        {back}
        {byRef.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {byRef.error}{" "}
            <Button size="small" onClick={byRef.reload}>
              Reintentar
            </Button>
          </p>
        ) : byRef.data ? (
          <p className="admin-msg admin-msg--error">Modelo no encontrado: puede haberse eliminado o no estar en la lista permitida.</p>
        ) : (
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        )}
      </section>
    );
  }

  const model = detail.data;
  if (!model) {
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
    "general",
    ...(canRbac ? (["access"] as const) : []),
    ...(canAudit ? (["activity"] as const) : []),
  ];
  const requested = searchParams.get("tab") as DetailTab | null;
  const tab: DetailTab = requested && available.includes(requested) ? requested : "general";
  const label = model.name || model.model_id;

  const toggle = async (enabled: boolean) => {
    setError(null);
    try {
      const { data } = await updateModel(token, model.id, { enabled });
      // null: the row was deleted meanwhile
      if (data) detail.setData(data);
      else {
        setError("El modelo ya no existe.");
        return false;
      }
      return true;
    } catch (e) {
      setError(apiErrorMessage(e));
      return false;
    }
  };

  const remove = async () => {
    setError(null);
    setDeleting(true);
    try {
      await deleteModel(token, model.id);
      navigate("/admin/models", { replace: true });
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
          <div className="admin-model-head">
            <h2>{label}</h2>
            <code>{model.ref}</code>
            <StatusBadge tone="muted">{providerLabel(model.provider)}</StatusBadge>
            <StatusBadge tone="muted">Datos: {DATA_CLASS_LABELS[model.max_data_class]}</StatusBadge>
            {!model.available && <StatusBadge tone="warn">Ya no disponible</StatusBadge>}
          </div>
          <div className="admin-row-actions">
            <label className="admin-model-head">
              <Toggle
                checked={model.enabled}
                disabled={!model.available && !model.enabled}
                label={`Habilitar ${label}`}
                onChange={toggle}
              />
              {model.enabled ? "Habilitado" : "Deshabilitado"}
            </label>
            <Button size="small" color="error" onClick={() => setConfirmDelete(true)}>
              Eliminar
            </Button>
          </div>
        </div>
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
        <Tabs
          value={tab}
          onChange={(_, value: DetailTab) => setSearchParams(value === "general" ? {} : { tab: value }, { replace: true })}
          aria-label="Secciones del modelo"
          className="admin-tabs"
          variant="scrollable"
          allowScrollButtonsMobile
        >
          <Tab value="general" label="General" />
          {canRbac && <Tab value="access" label="Quién lo puede usar" />}
          {canAudit && <Tab value="activity" label="Actividad" />}
        </Tabs>
      </section>
      {tab === "general" && <ModelGeneralTab key={model.id} model={model} onSaved={(saved) => detail.setData(saved)} />}
      {tab === "access" && (
        <section className="admin-card">
          <h2>Quién lo puede usar</h2>
          <p className="admin-muted">
            Roles que pueden usar este modelo y su presupuesto mensual. Además tiene que estar habilitado y su proveedor
            activo.
          </p>
          <ResourceMatrix key={model.ref} resource={{ type: "model", id: model.ref, action: "use", label }} />
        </section>
      )}
      {tab === "activity" && (
        <ResourceActivityTab
          key={model.ref}
          resourceType="model"
          resourceId={model.ref}
          emptyText="No hay actividad registrada sobre este modelo."
        />
      )}
      <ConfirmDialog
        open={confirmDelete}
        title="¿Eliminar modelo?"
        message={
          `Se eliminará «${label}». También borra los permisos sobre este modelo.` +
          (model.provider === "openai" ? "" : " Volverá deshabilitado en el próximo descubrimiento.")
        }
        confirmLabel="Eliminar"
        destructive
        busy={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void remove()}
      />
    </>
  );
};
