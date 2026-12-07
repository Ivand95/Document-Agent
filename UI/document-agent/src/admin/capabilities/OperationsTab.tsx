import { Button } from "@mui/material";
import { useState } from "react";
import {
  deleteOperation,
  discoverOperations,
  updateOperation,
  type CapabilityDetail,
  type DiscoverReport,
  type Operation,
  type SqlDiscoverReport,
} from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { Toggle } from "../components/Toggle";
import { discoverSummary, editableOperationFields, hintText } from "./capabilityLabels";
import { OperationDialog } from "./OperationDialog";
import { limitsSummary } from "./operationForm";
import { sqlFormFromConfig } from "./sqlForm";
import {
  SQL_TYPE_LABELS,
  discoverSqlSummary,
  isRoutine,
  isVolatile,
  sortSqlOperations,
  sqlOperationType,
  toggleBlock,
} from "./sqlOperations";
import { SqlQueryDialog } from "./SqlQueryDialog";

interface OperationsTabProps {
  capability: CapabilityDetail;
  /** Applies a change to the latest operations (functional, so concurrent saves don't overwrite each other) */
  onChange: (update: (current: Operation[]) => Operation[]) => void;
  /** Reloads the capability (after a discovery) */
  onReload: () => void;
}

export const OperationsTab = ({ capability, onChange, onReload }: OperationsTabProps) => {
  const { token, permissions } = useAdmin();
  const superAdmin = isSuperAdmin(permissions.roles);
  const sql = capability.kind === "sql";
  const dialect = sql ? sqlFormFromConfig(capability.config ?? {}).dialect : "mssql";
  const editable = editableOperationFields(capability.kind);
  const [editing, setEditing] = useState<{ operation: Operation | null } | null>(null);
  const [removing, setRemoving] = useState<Operation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DiscoverReport | null>(null);
  const [sqlReport, setSqlReport] = useState<SqlDiscoverReport | null>(null);
  const [confirming, setConfirming] = useState<Operation | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const operations = sql ? sortSqlOperations(capability.operations) : capability.operations;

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
      if (sql) setSqlReport(data as SqlDiscoverReport);
      else setReport(data as DiscoverReport);
      onReload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setDiscovering(false);
    }
  };

  const setReadOnly = async (operation: Operation, readOnly: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await updateOperation(token, capability.id, operation.operation, { read_only: readOnly });
      replace(data);
    } catch (e) {
      setError(`${operation.operation}: ${apiErrorMessage(e)}`);
    } finally {
      setBusy(false);
      setConfirming(null);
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
            {sql && o.operation === "run_query" && (
              <small>Solo la ven quienes tienen la función «Consultas SQL libres».</small>
            )}
            {sql && toggleBlock(o) && <small>{toggleBlock(o)}</small>}
            {hint && <small>Aviso del servidor: {hint}</small>}
          </div>
        );
      },
    },
    ...(sql
      ? [{ key: "type", header: "Tipo", render: (o: Operation) => SQL_TYPE_LABELS[sqlOperationType(o)] }]
      : []),
    {
      key: "ro",
      header: "Solo lectura",
      render: (o) =>
        sql ? (
          <>
            {o.read_only ? (
              "Sí"
            ) : (
              <StatusBadge tone="warn">{isRoutine(o) ? "Sin confirmar" : "No se ejecutará"}</StatusBadge>
            )}
            {isVolatile(o) && (
              <span title="Puede intentar escribir; la transacción de solo lectura lo rechaza.">
                {" "}
                <StatusBadge tone="warn">Volátil</StatusBadge>
              </span>
            )}
          </>
        ) : o.read_only ? (
          "Sí"
        ) : (
          <StatusBadge tone="warn">No se ejecutará</StatusBadge>
        ),
    },
    { key: "limits", header: "Límites", render: (o) => limitsSummary(o.limits) },
    {
      key: "enabled",
      header: "Habilitada",
      render: (o) => <Toggle checked={o.enabled} label={`Habilitar ${o.operation}`} onChange={(next) => toggle(o, next)} disabled={sql && toggleBlock(o) !== null} />,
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
          {(capability.kind === "cli" || (sql && sqlOperationType(o) !== "builtin")) && (
            <Button size="small" color="error" onClick={() => setRemoving(o)}>
              Eliminar
            </Button>
          )}
          {sql && superAdmin && isRoutine(o) &&
            (o.read_only ? (
              <Button size="small" onClick={() => void setReadOnly(o, false)} disabled={busy}>
                Quitar solo lectura
              </Button>
            ) : (
              <Button size="small" onClick={() => setConfirming(o)} disabled={busy}>
                Confirmar solo lectura
              </Button>
            ))}
        </div>
      ),
    },
  ];

  const emptyText =
    capability.kind === "mcp"
      ? "Las operaciones aparecerán cuando se descubran en el servidor MCP."
      : capability.kind === "cli"
        ? "Todavía no hay operaciones: añádelas con «+ Operación»."
        : sql
          ? "Esta base de datos no tiene operaciones."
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
          {sql && (
            <>
              <Button size="small" variant="contained" onClick={() => setEditing({ operation: null })}>
                + Consulta guardada
              </Button>
              <Button size="small" variant="outlined" onClick={() => void discover()} disabled={discovering}>
                {discovering ? "Importando…" : dialect === "postgres" ? "Importar funciones" : "Importar procedimientos"}
              </Button>
            </>
          )}
          {capability.kind === "cli" && (
            <Button size="small" variant="contained" onClick={() => setEditing({ operation: null })}>
              + Operación
            </Button>
          )}
        </div>
      </div>
      <p className="admin-muted">
        {sql
          ? "Lista blanca: el asistente solo puede llamar a las operaciones habilitadas y de solo lectura. Los procedimientos y funciones importados necesitan que un super administrador confirme que solo leen."
          : "Lista blanca: el asistente solo puede llamar a las operaciones habilitadas y de solo lectura."}
        {!sql && !editable.has("read_only") ? " En las nativas solo se cambian «habilitada» y los límites." : ""}
      </p>
      {report && (
        <div className="admin-cap-report admin-msg admin-msg--ok" role="status">
          {discoverSummary(report)}
        </div>
      )}
      {sqlReport && (
        <div className="admin-cap-report admin-msg admin-msg--ok" role="status">
          {discoverSqlSummary(sqlReport, dialect)}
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
      {editing && sql && (editing.operation === null || sqlOperationType(editing.operation) === "query") && (
        <SqlQueryDialog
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
      {editing && !(sql && (editing.operation === null || sqlOperationType(editing.operation) === "query")) && (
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
        open={confirming !== null}
        title={confirming ? `¿Confirmar que ${confirming.operation} solo lee datos?` : ""}
        message="Confirmas que solo lee datos. Si cambian sus parámetros en la base de datos, se desactivará y habrá que confirmarlo otra vez."
        confirmLabel="Confirmar"
        busy={busy}
        onCancel={() => setConfirming(null)}
        onConfirm={() => confirming && void setReadOnly(confirming, true)}
      />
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
