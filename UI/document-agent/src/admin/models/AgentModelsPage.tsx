// src/admin/models/AgentModelsPage.tsx
import { Button } from "@mui/material";
import { useCallback, useState } from "react";
import { Link } from "react-router";
import {
  deleteAgentDefault,
  listAgentDefaults,
  type AgentInfo,
  type AgentKey,
  type AgentModelDefault,
} from "../../utils/api/agentModels";
import { listModels } from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataTable, type Column } from "../components/DataTable";
import { RelativeTime } from "../components/RelativeTime";
import { StatusBadge } from "../components/StatusBadge";
import { useApiResource } from "../useApiResource";
import { AgentDefaultDialog } from "./AgentDefaultDialog";
import { defaultScopeLabel, eligibleModels, sortDefaults } from "./agentModels";
import "./models.css";

interface DialogState {
  open: boolean;
  key: number;
  agent: AgentKey;
  editing: AgentModelDefault | null;
}

/** Spec B2: /admin/models/agents */
export const AgentModelsPage = () => {
  const { token } = useAdmin();
  const loadView = useCallback(
    (signal: AbortSignal) => listAgentDefaults(token, signal).then(({ data }) => data),
    [token],
  );
  const view = useApiResource("agent-models", loadView);
  const loadModels = useCallback(
    (signal: AbortSignal) =>
      listModels(token, { provider: null, enabled: true, q: "", limit: 500, offset: 0 }, signal).then(
        ({ data }) => data.models,
      ),
    [token],
  );
  const models = useApiResource("agent-models-allowlist", loadModels);
  const [dialog, setDialog] = useState<DialogState>({ open: false, key: 0, agent: "documents", editing: null });
  const [removing, setRemoving] = useState<AgentModelDefault | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDialog = (agent: AgentKey, editing: AgentModelDefault | null) =>
    setDialog((d) => ({ open: true, key: d.key + 1, agent, editing }));
  const closeDialog = () => setDialog((d) => ({ ...d, open: false }));

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAgentDefault(token, removing.id);
      setRemoving(null);
      view.reload();
    } catch (e) {
      setError(apiErrorMessage(e));
      setRemoving(null);
    } finally {
      setBusy(false);
    }
  };

  const agents = view.data ? (Object.entries(view.data.agents) as [AgentKey, AgentInfo][]) : [];
  const agentName = (key: AgentKey) => view.data?.agents[key]?.name ?? key;

  const columns = (agent: AgentKey, info: AgentInfo): Column<AgentModelDefault>[] => {
    const eligible = models.data ? eligibleModels(models.data, agent).map((m) => m.ref) : null;
    return [
      { key: "scope", header: "Ámbito", render: (row) => defaultScopeLabel(row) },
      {
        key: "model",
        header: "Modelo",
        render: (row) => (
          <span className="admin-row-actions">
            <Link to={`/admin/models/${encodeURIComponent(row.model)}`} className="admin-link">
              <code>{row.model}</code>
            </Link>
            {eligible && row.model !== info.environment_default && !eligible.includes(row.model) && (
              <StatusBadge tone="warn">no disponible</StatusBadge>
            )}
          </span>
        ),
      },
      {
        key: "updated",
        header: "Actualizado",
        render: (row) => (
          <span>
            <RelativeTime iso={row.updated_at ?? row.created_at} />
            <small className="admin-muted"> · {row.updated_by ?? row.created_by}</small>
          </span>
        ),
      },
      {
        key: "actions",
        header: "",
        render: (row) => (
          <span className="admin-row-actions">
            <Button size="small" disabled={busy} onClick={() => openDialog(agent, row)}>
              Cambiar
            </Button>
            <Button size="small" color="error" disabled={busy} onClick={() => setRemoving(row)}>
              Quitar
            </Button>
          </span>
        ),
      },
    ];
  };

  return (
    <>
      <section className="admin-card">
        <h2>Modelo por agente</h2>
        <p className="admin-muted">
          Modelo con el que responde cada asistente. Para cada usuario se usa el primero que pueda usar: su elección →
          su departamento → uno de sus roles → el del .env. Un valor por defecto no da permiso: el usuario necesita
          permiso de uso sobre el modelo, y si el modelo no puede leer los datos de la conversación se pasa al
          siguiente.
        </p>
        {view.error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {view.error}{" "}
            <Button size="small" onClick={view.reload}>
              Reintentar
            </Button>
          </p>
        )}
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
      </section>
      {agents.map(([agent, info]) => (
        <section key={agent} className="admin-card">
          <div className="admin-card-head">
            <h2>{info.name}</h2>
            <Button variant="contained" size="small" disabled={busy} onClick={() => openDialog(agent, null)}>
              + Añadir
            </Button>
          </div>
          <p className="admin-field-hint">
            Por defecto (.env): <code>{info.environment_default}</code>
          </p>
          <DataTable
            columns={columns(agent, info)}
            rows={sortDefaults(view.data?.defaults.filter((row) => row.agent === agent) ?? [])}
            rowKey={(row) => row.id}
            emptyText="Sin valores por defecto: se usa el modelo del .env."
            caption={`Modelos por defecto de ${info.name}`}
          />
        </section>
      ))}
      {view.data && (
        <AgentDefaultDialog
          key={dialog.key}
          open={dialog.open}
          agent={dialog.agent}
          agentName={agentName(dialog.agent)}
          envDefault={view.data.agents[dialog.agent]?.environment_default ?? ""}
          rows={view.data.defaults.filter((row) => row.agent === dialog.agent)}
          editing={dialog.editing}
          models={models.data}
          modelsError={models.error}
          onRetryModels={models.reload}
          onCancel={closeDialog}
          onSaved={() => {
            closeDialog();
            view.reload();
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title="Quitar modelo por defecto"
        message={
          removing
            ? `¿Quitar el modelo por defecto de ${defaultScopeLabel(removing)} en ${agentName(removing.agent)}? Se usará el siguiente de la cadena.`
            : ""
        }
        confirmLabel="Quitar"
        destructive
        busy={busy}
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      />
    </>
  );
};
