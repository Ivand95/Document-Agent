import { Button } from "@mui/material";
import { useState } from "react";
import { previewAgentPromptVersion, type AgentPromptPreview, type AgentPromptVersion } from "../../utils/api/agentPrompts";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { RoleKeysField } from "./RoleInputs";
import { useRoleOptions } from "./useAgentPrompts";

/** Spec C3 «Vista previa»: the whole system prompt for a set of roles */
export const VersionPreview = ({ version }: { version: AgentPromptVersion }) => {
  const { token } = useAdmin();
  const roleOptions = useRoleOptions();
  const [roles, setRoles] = useState<string[]>([]);
  const [result, setResult] = useState<AgentPromptPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await previewAgentPromptVersion(token, version.id, roles);
      setResult(data);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-card">
      <p className="admin-muted">
        El system prompt completo que recibiría un usuario con estos roles, con marcadores donde cada conversación pone sus
        datos. Sin roles: un usuario sin roles.
      </p>
      <div className="admin-field">
        <span>Roles</span>
        <RoleKeysField label="Roles para la vista previa" value={roles} options={roleOptions} disabled={busy} onChange={setRoles} />
      </div>
      <Button variant="contained" size="small" disabled={busy} onClick={() => void run()}>
        {busy ? "Cargando…" : "Ver"}
      </Button>
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="admin-ap-answer">
          <h3>System prompt · {result.roles.length ? result.roles.join(", ") : "sin roles"}</h3>
          <pre className="admin-ap-text">{result.system_prompt}</pre>
          <h3>Preguntas sugeridas para estos roles</h3>
          {result.starter_prompts.length ? (
            <ul className="admin-ap-list">
              {result.starter_prompts.map((text, index) => (
                <li key={`${index}-${text}`}>{text}</li>
              ))}
            </ul>
          ) : (
            <p className="admin-muted">Ninguna.</p>
          )}
        </div>
      )}
    </section>
  );
};
