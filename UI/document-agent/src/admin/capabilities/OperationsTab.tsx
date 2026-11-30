import { Button } from "@mui/material";
import { useState } from "react";
import {
  deleteOperation,
  discoverOperations,
  updateOperation,
  type CapabilityDetail,
  type DiscoverReport,
  type Operation,
} from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { Toggle } from "../components/Toggle";
import { discoverSummary, editableOperationFields, hintText } from "./capabilityLabels";
import { OperationDialog } from "./OperationDialog";
import { limitsSummary } from "./operationForm";

interface OperationsTabProps {
  capability: CapabilityDetail;
  /** Applies a change to the latest operations (functional, so concurrent saves don't overwrite each other) */
  onChange: (update: (current: Operation[]) => Operation[]) => void;
  /** Reloads the capability (after a discovery) */
  onReload: () => void;
}

export const OperationsTab = ({ capability, onChange, onReload }: OperationsTabProps) => {
  const { token } = useAdmin();
  const editable = editableOperationFields(capability.kind);
  const [editing, setEditing] = useState<{ operation: Operation | null } | null>(null);
  const [removing, setRemoving] = useState<Operation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DiscoverReport | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const operations = capability.operations;

  const replace = (saved: Operation) =>
    onChange((current) =>
      current.some((o) => o.operation === saved.operation)
        ? current.map((o) => (o.operation === saved.operation ? saved : o))
        : [...current, saved],
    );

  const toggle = async (operation: Operation, enabled: boolean) => {
    setError(null);
    try {
      const { data } = await updateOperation(token, capability.id, operation.operation, { enabled });
      replace(data);
      return true;
    } catch (e) {
      setError(`${operation.operation}: ${apiErrorMessage(e)}`);
      return false;
    }
  };

  const discover = async () => {
    setDiscovering(true);
    setError(null);
    try {
      const { data } = await discoverOperations(token, capability.id);
      setReport(data);
      onReload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setDiscovering(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setError(null);
    try {
      const target = removing.operation;
      await deleteOperation(token, capability.id, target);
      onChange((current) => current.filter((o) => o.operation !== target));
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  };

  const columns: Column<Operation>[] = [
    {
      key: "name",
      header: "Operación",
      render: (o) => {
        const hint = report?.hints[o.operation] ? hintText(report.hints[o.operation]) : "";
        return (
          <div className="admin-cap-name">
            <code>{o.operation}</code>
            {o.description && <small>{o.description}</small>}
            {hint && <small>Aviso del servidor: {hint}</small>}
          </div>
        );
      },
    },
    {
      key: "ro",
      header: "Solo lectura",
      render: (o) => (o.read_only ? "Sí" : <StatusBadge tone="warn">No se ejecutará</StatusBadge>),
    },
    { key: "limits", header: "Límites", render: (o) => limitsSummary(o.limits) },
    {
      key: "enabled",
      header: "Habilitada",
      render: (o) => <Toggle checked={o.enabled} label={`Habilitar ${o.operation}`} onChange={(next) => toggle(o, next)} />,
    },
    {
      key: "actions",
      header: "",
      className: "admin-col-actions",
      render: (o) => (
        <div className="admin-row-actions">
          <Button size="small" onClick={() => setEditing({ operation: o })}>
            Editar
          </Button>
          {capability.kind === "cli" && (
            <Button size="small" color="error" onClick={() => setRemoving(o)}>
              Eliminar
            </Button>
          )}
        </div>
      ),
    },
  ];

  const emptyText =
    capability.kind === "mcp"
      ? "Las operaciones aparecerán cuando se descubran en el servidor MCP."
      : capability.kind === "cli"
        ? "Todavía no hay operaciones: añádelas con «+ Operación»."
        : "Esta capacidad no tiene operaciones.";

  return (
    <section className="admin-card">
      <div className="admin-card-head">
        <h2>Operaciones</h2>
        <div className="admin-row-actions">
          {capability.kind === "mcp" && (
            <Button size="small" variant="contained" onClick={() => void discover()} disabled={discovering}>
              {discovering ? "Descubriendo…" : "Descubrir operaciones"}
            </Button>
          )}
          {capability.kind === "cli" && (
            <Button size="small" variant="contained" onClick={() => setEditing({ operation: null })}>
              + Operación
            </Button>
          )}
        </div>
      </div>
      <p className="admin-muted">
        Lista blanca: el asistente solo puede llamar a las operaciones habilitadas y de solo lectura.
        {editable.has("read_only") ? "" : " En las nativas solo se cambian «habilitada» y los límites."}
      </p>
      {report && (
        <div className="admin-cap-report admin-msg admin-msg--ok" role="status">
          {discoverSummary(report)}
        </div>
      )}
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <DataTable
        caption="Operaciones"
        columns={columns}
        rows={operations}
        rowKey={(o) => o.operation}
        emptyText={emptyText}
      />
      {editing && (
        <OperationDialog
          key={editing.operation?.operation ?? "new"}
          capability={capability}
          operation={editing.operation}
          onCancel={() => setEditing(null)}
          onSaved={(saved) => {
            replace(saved);
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title="¿Eliminar operación?"
        message={removing ? `Se eliminará «${removing.operation}». El asistente dejará de poder llamarla.` : ""}
        confirmLabel="Eliminar"
        destructive
        busy={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />
    </section>
  );
};
