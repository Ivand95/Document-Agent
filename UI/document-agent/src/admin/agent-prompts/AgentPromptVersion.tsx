import { Button, CircularProgress, Tab, Tabs } from "@mui/material";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { activateAgentPromptVersion, isPromptAgent, type PromptAgentKey } from "../../utils/api/agentPrompts";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { StatusBadge } from "../components/StatusBadge";
import { formatDateTime } from "../format";
import { newVersionPath, sourceLabel, versionAction } from "./agentPromptLogic";
import { UnknownAgent } from "./common";
import { useAgentPromptVersions } from "./useAgentPrompts";
import { VersionContent } from "./VersionContent";
import { VersionPreview } from "./VersionPreview";
import { VersionTry } from "./VersionTry";
import "../components/components.css";
import "./agent-prompts.css";

type VersionTab = "content" | "preview" | "try";

/** /admin/agent-prompts/:agent/versions/:id */
export const AgentPromptVersion = () => {
  const { agent = "", id = "" } = useParams();
  if (!isPromptAgent(agent)) return <UnknownAgent />;
  return <VersionPage key={`${agent}/${id}`} agent={agent} id={id} />;
};

const VersionPage = ({ agent, id }: { agent: PromptAgentKey; id: string }) => {
  const { token } = useAdmin();
  const versions = useAgentPromptVersions(agent);
  const [searchParams, setSearchParams] = useSearchParams();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const back = (
    <Link to={`/admin/agent-prompts/${agent}`} className="admin-link">
      ← Versiones
    </Link>
  );

  if (!versions.data) {
    return (
      <section className="admin-card">
        {back}
        {versions.error ? (
          <p className="admin-msg admin-msg--error" role="alert">
            {versions.error}{" "}
            <Button size="small" onClick={versions.reload}>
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

  const version = versions.data.versions.find((v) => v.id === id);
  if (!version) {
    return (
      <section className="admin-card">
        {back}
        <p>Versión no encontrada.</p>
      </section>
    );
  }
  const active = versions.data.versions.find((v) => v.active) ?? null;
  const action = versionAction(version, active?.version ?? null);
  const requested = searchParams.get("tab");
  const tab: VersionTab = requested === "preview" || requested === "try" ? requested : "content";

  const activate = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await activateAgentPromptVersion(token, version.id);
      setNotice(`v${version.version} es ahora la versión activa.`);
      versions.reload();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <>
      <section className="admin-card">
        {back}
        <div className="admin-detail-head">
          <div className="admin-ct-head">
            <h2>
              {versions.data.name} · v{version.version}
            </h2>
            <StatusBadge tone="muted">{sourceLabel(version.source)}</StatusBadge>
            {version.active && <StatusBadge tone="ok">Activa</StatusBadge>}
          </div>
          <div className="admin-row-actions">
            {action && (
              <Button size="small" variant="contained" disabled={busy} onClick={() => setConfirming(true)}>
                {action === "activate" ? "Activar" : "Volver a esta versión"}
              </Button>
            )}
            <Button size="small" component={Link} to={newVersionPath(agent, version.id)}>
              Nueva desde v{version.version}
            </Button>
          </div>
        </div>
        <p className="admin-field-hint">
          Creada {formatDateTime(version.created_at)} por {version.created_by} · sha256 <code>{version.sha256.slice(0, 12)}</code>
        </p>
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="admin-msg admin-msg--ok" role="status">
            {notice}
          </p>
        )}
        <Tabs
          value={tab}
          onChange={(_, value: VersionTab) => setSearchParams(value === "content" ? {} : { tab: value }, { replace: true })}
          aria-label="Secciones de la versión"
          className="admin-tabs"
          variant="scrollable"
          allowScrollButtonsMobile
        >
          <Tab value="content" label="Contenido" />
          <Tab value="preview" label="Vista previa" />
          <Tab value="try" label="Probar" />
        </Tabs>
      </section>
      {tab === "content" && <VersionContent version={version} active={active} />}
      {tab === "preview" && <VersionPreview version={version} />}
      {tab === "try" && <VersionTry version={version} />}
      <ConfirmDialog
        open={confirming}
        title={action === "rollback" ? `Volver a v${version.version}` : `Activar v${version.version}`}
        message="Las conversaciones en curso usarán esta versión en unos 30 segundos."
        confirmLabel={action === "rollback" ? "Volver a esta versión" : "Activar"}
        busy={busy}
        onConfirm={() => void activate()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
};
