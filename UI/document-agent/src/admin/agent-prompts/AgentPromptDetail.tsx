import { Button } from "@mui/material";
import { Link, useParams } from "react-router";
import { isPromptAgent, PROMPT_AGENTS, type AgentPromptVersion, type PromptAgentKey } from "../../utils/api/agentPrompts";
import { DataTable, type Column } from "../components/DataTable";
import { RelativeTime } from "../components/RelativeTime";
import { StatusBadge } from "../components/StatusBadge";
import { newVersionPath, sourceLabel } from "./agentPromptLogic";
import { UnknownAgent } from "./common";
import { useAgentPromptVersions } from "./useAgentPrompts";
import "../components/components.css";
import "./agent-prompts.css";

/** /admin/agent-prompts/:agent */
export const AgentPromptDetail = () => {
  const { agent = "" } = useParams();
  if (!isPromptAgent(agent)) return <UnknownAgent />;
  return <AgentPromptDetailPage key={agent} agent={agent} />;
};

const AgentPromptDetailPage = ({ agent }: { agent: PromptAgentKey }) => {
  const versions = useAgentPromptVersions(agent);
  const data = versions.data;
  const rows = data ? [...data.versions].sort((a, b) => b.version - a.version) : null;

  const columns: Column<AgentPromptVersion>[] = [
    {
      key: "version",
      header: "Versión",
      render: (row) => (
        <Link to={`/admin/agent-prompts/${agent}/versions/${row.id}`} className="admin-link">
          v{row.version}
        </Link>
      ),
    },
    { key: "source", header: "Origen", render: (row) => sourceLabel(row.source) },
    { key: "state", header: "Estado", render: (row) => (row.active ? <StatusBadge tone="ok">Activa</StatusBadge> : null) },
    {
      key: "created",
      header: "Creada",
      render: (row) => (
        <span>
          <RelativeTime iso={row.created_at} />
          <small className="admin-muted"> · {row.created_by}</small>
        </span>
      ),
    },
    {
      key: "notes",
      header: "Notas",
      render: (row) => (
        <span className="admin-ap-notes" title={row.notes ?? ""}>
          {row.notes ?? "—"}
        </span>
      ),
    },
  ];

  return (
    <section className="admin-card">
      <Link to="/admin/agent-prompts" className="admin-link">
        ← Prompts de agentes
      </Link>
      <div className="admin-card-head">
        <h2>{data?.name ?? PROMPT_AGENTS[agent]}</h2>
        <Button
          variant="contained"
          size="small"
          component={Link}
          to={newVersionPath(agent, data?.active_version_id ?? null)}
          disabled={!data}
        >
          + Nueva versión
        </Button>
      </div>
      <p className="admin-muted">
        Aquí se editan las instrucciones del asistente (persona, tono, reglas del dominio), las indicaciones por rol y las
        preguntas sugeridas. Las reglas fijas del asistente y las de seguridad siempre van en el código. Al activar una
        versión, las conversaciones en curso la usan en unos 30 segundos.
      </p>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        loading={data === null && !versions.error}
        error={versions.error}
        onRetry={versions.reload}
        emptyText="Este agente no tiene versiones."
        caption={`Versiones de ${data?.name ?? PROMPT_AGENTS[agent]}`}
      />
    </section>
  );
};
