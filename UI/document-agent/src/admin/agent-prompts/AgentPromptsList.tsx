import { Link } from "react-router";
import type { AgentPromptSummary } from "../../utils/api/agentPrompts";
import { DataTable, type Column } from "../components/DataTable";
import { StatusBadge } from "../components/StatusBadge";
import { activeVersionLabel } from "./agentPromptLogic";
import { useAgentPromptList } from "./useAgentPrompts";
import "../components/components.css";
import "./agent-prompts.css";

/** /admin/agent-prompts */
export const AgentPromptsList = () => {
  const list = useAgentPromptList();
  const columns: Column<AgentPromptSummary>[] = [
    {
      key: "name",
      header: "Agente",
      render: (row) => (
        <Link to={`/admin/agent-prompts/${row.agent_key}`} className="admin-link">
          {row.name}
        </Link>
      ),
    },
    { key: "active", header: "Versión activa", render: (row) => activeVersionLabel(row) },
    { key: "versions", header: "Versiones", className: "admin-col-num", render: (row) => row.versions },
    {
      key: "newer",
      header: "Sin activar",
      render: (row) =>
        row.newer_versions.length ? (
          <StatusBadge tone="warn">{row.newer_versions.map((version) => `v${version}`).join(", ")}</StatusBadge>
        ) : (
          "—"
        ),
    },
  ];
  return (
    <section className="admin-card">
      <h2>Prompts de agentes</h2>
      <p className="admin-muted">
        Instrucciones, indicaciones por rol y preguntas sugeridas de cada asistente, por versiones. Una versión no cambia
        una vez guardada: se crea otra, se revisa, se prueba y se activa.
      </p>
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.agent_key}
        loading={list.data === null && !list.error}
        error={list.error}
        onRetry={list.reload}
        emptyText="No hay agentes."
        caption="Agentes"
      />
    </section>
  );
};
