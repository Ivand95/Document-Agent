import { Button } from "@mui/material";
import { useId, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { tryAgentPromptVersion, type AgentPromptTryResult, type AgentPromptVersion } from "../../utils/api/agentPrompts";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { tryAnswerText, tryDetails, tryLimitNote } from "./agentPromptLogic";

/** app/core/security.py MAX_MESSAGE_CHARS (default) */
const MAX_MESSAGE = 4000;

/** Spec C3 «Probar»: one question answered with this version, as the admin */
export const VersionTry = ({ version }: { version: AgentPromptVersion }) => {
  const { token } = useAdmin();
  const id = useId();
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<AgentPromptTryResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const limit = tryLimitNote(version.agent_key);

  const run = async () => {
    const text = message.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await tryAgentPromptVersion(token, version.id, text);
      setResult(data);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const details = result ? tryDetails(result) : null;

  return (
    <section className="admin-card">
      <p className="admin-msg admin-msg--warn">
        Se responde con tus permisos, modelos y límites, sin guardar conversación. La pregunta no se registra.
      </p>
      {limit && <p className="admin-field-hint">{limit}</p>}
      <div className="admin-field">
        <label htmlFor={`${id}-message`}>Pregunta</label>
        <textarea
          id={`${id}-message`}
          className="admin-input"
          rows={4}
          maxLength={MAX_MESSAGE}
          value={message}
          disabled={busy}
          onChange={(e) => setMessage(e.target.value)}
        />
      </div>
      <Button variant="contained" size="small" disabled={busy || !message.trim()} onClick={() => void run()}>
        {busy ? "Probando…" : "Probar"}
      </Button>
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="admin-ap-answer">
          <h3>Respuesta · v{result.version}</h3>
          <Markdown
            remarkPlugins={[remarkGfm]}
            // Model output is untrusted: no images, links show only their text (as in the chat)
            disallowedElements={["img"]}
            components={{ a: ({ children }) => <>{children}</> }}
          >
            {tryAnswerText(result)}
          </Markdown>
          {details && Object.keys(details).length > 0 && (
            <details>
              <summary>Detalles</summary>
              <pre className="admin-ap-text">{JSON.stringify(details, null, 2)}</pre>
            </details>
          )}
        </div>
      )}
    </section>
  );
};
