import { Button } from "@mui/material";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { syncNative, updateCapability, type CapabilityRow } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { visibleAreas } from "../areas";
import { DataTable, type Column } from "../components/DataTable";
import { Toggle } from "../components/Toggle";
import { DATA_CLASS_LABELS, KIND_FILTERS, KIND_LABELS, RISK_LABELS, capabilityLink, parseKindFilter, syncSummary } from "./capabilityLabels";
import { RegisterCapabilityDialog } from "./RegisterCapabilityDialog";
import { useCapabilityCatalog, useCapabilityList } from "./useCapabilities";
import "./capabilities.css";

/** Spec §6.1 */
export const CapabilitiesList = () => {
  const { token, permissions } = useAdmin();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = parseKindFilter(searchParams.get("kind"));
  const list = useCapabilityList(filter === "all" ? null : filter);
  const catalog = useCapabilityCatalog();
  const openAreas = visibleAreas(permissions.admin_areas).map((area) => area.id);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncReport, setSyncReport] = useState<string | null>(null);
  const [dialog, setDialog] = useState({ open: false, key: 0 });

  const toggle = async (row: CapabilityRow, enabled: boolean) => {
    setError(null);
    try {
      const { data } = await updateCapability(token, row.id, { enabled });
      list.setData((rows) => rows.map((r) => (r.id === row.id ? { ...r, ...data } : r)));
      return true;
    } catch (e) {
      setError(`${row.name}: ${apiErrorMessage(e)}`);
      return false;
    }
  };

  const sync = async () => {
    setSyncing(true);
    setError(null);
    setSyncReport(null);
    try {
      const { data } = await syncNative(token);
      setSyncReport(`Sincronización: ${syncSummary(data)}`);
      list.reload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setSyncing(false);
    }
  };

  const columns: Column<CapabilityRow>[] = [
    {
      key: "name",
      header: "Nombre",
      render: (row) => {
        const link = capabilityLink(row, openAreas);
        return (
          <div className="admin-cap-name">
            {link ? (
              <Link to={link} className="admin-link">
                {row.name}
              </Link>
            ) : (
              <span>{row.name}</span>
            )}
            <code>{row.key}</code>
          </div>
        );
      },
    },
    { key: "kind", header: "Tipo", render: (row) => KIND_LABELS[row.kind] },
    { key: "risk", header: "Riesgo", render: (row) => RISK_LABELS[row.risk] },
    { key: "data", header: "Clase de datos", render: (row) => DATA_CLASS_LABELS[row.data_class] },
    {
      key: "ops",
      header: "Operaciones",
      render: (row) => `${row.operations_enabled} / ${row.operations_total}`,
    },
    {
      key: "enabled",
      header: "Activa",
      className: "admin-col-actions",
      render: (row) => (
        <Toggle checked={row.enabled} label={`Activar ${row.name}`} onChange={(next) => toggle(row, next)} />
      ),
    },
  ];

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Capacidades</h2>
        <div className="admin-row-actions">
          <Button size="small" onClick={() => void sync()} disabled={syncing}>
            {syncing ? "Sincronizando…" : "Sincronizar nativas"}
          </Button>
          <Button variant="contained" size="small" onClick={() => setDialog((d) => ({ open: true, key: d.key + 1 }))}>
            + Registrar MCP / CLI
          </Button>
        </div>
      </div>
      <p className="admin-muted">
        Herramientas que pueden usar los asistentes. Quién puede usar cada una se decide en su pestaña «Quién la puede
        usar» o en Roles y permisos.
      </p>
      {catalog.data && !catalog.data.secrets_configured && (
        <p className="admin-msg admin-msg--warn">Falta CAPABILITY_SECRET_KEY: no se pueden guardar secretos.</p>
      )}
      <div className="admin-cap-filters" role="group" aria-label="Filtrar por tipo">
        {KIND_FILTERS.map((option) => (
          <Button
            key={option.id}
            size="small"
            variant={filter === option.id ? "contained" : "outlined"}
            aria-pressed={filter === option.id}
            onClick={() => setSearchParams(option.id === "all" ? {} : { kind: option.id }, { replace: true })}
          >
            {option.label}
          </Button>
        ))}
      </div>
      {syncReport && <p className="admin-msg admin-msg--ok">{syncReport}</p>}
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <DataTable
        caption="Capacidades"
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.id}
        error={list.error}
        onRetry={list.reload}
        emptyText="No hay capacidades de este tipo."
      />
      <RegisterCapabilityDialog
        key={dialog.key}
        open={dialog.open}
        onCancel={() => setDialog((d) => ({ ...d, open: false }))}
        onCreated={(capability) => navigate(`/admin/capabilities/${capability.id}`)}
      />
    </section>
  );
};
