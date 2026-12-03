import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useEffect, useId, useRef, useState } from "react";
import { startConnectionOAuth, type Connection } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { backendOrigin } from "../../utils/axios";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";

interface OAuthDialogProps {
  connection: Connection;
  onCancel: () => void;
  /** The flow ended: the connection, a message for the connections tab, and whether it worked */
  onDone: (connectionId: string, message: string, ok: boolean) => void;
  /** The popup was closed and no result arrived: the outcome is unknown (the parent re-reads the state) */
  onClosedWithoutResult: (connectionId: string) => void;
}

interface CallbackMessage {
  type?: string;
  connection_id?: string | null;
  status?: string;
  error?: string | null;
}

const POPUP = "width=520,height=720,popup=yes";
/** After the popup reads as closed, how long to wait for a result posted just before it closed */
const LATE_MESSAGE_MS = 1000;

/** Authorizes an MCP server's OAuth connection in a popup (POST …/oauth/start, then the provider's
 * consent; the backend's callback page posts the result back). Mounted only while open. */
export const OAuthDialog = ({ connection, onCancel, onDone, onClosedWithoutResult }: OAuthDialogProps) => {
  const { token } = useAdmin();
  const titleId = useId();
  const clientId = useId();
  const clientSecret = useId();
  const [client, setClient] = useState({ id: "", secret: "" });
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (!waiting) return;
    const origin = backendOrigin();
    const connectionId = connection.id;
    let finished = false;
    let grace: number | undefined;
    const onMessage = (event: MessageEvent) => {
      if (finished || event.origin !== origin) return;
      const data = event.data as CallbackMessage | null;
      if (data?.type !== "mcp-oauth-callback") return;
      // connection_id null: the backend didn't recognise the flow (expired or unknown); it's about this one
      const ours = data.connection_id === connectionId || (data.connection_id === null && data.status === "error");
      if (!ours) return;
      finished = true;
      setWaiting(false);
      onDone(
        connectionId,
        data.status === "ok" ? "Autorización completada." : `La autorización falló: ${data.error ?? "error desconocido"}.`,
        data.status === "ok",
      );
    };
    window.addEventListener("message", onMessage);
    const timer = window.setInterval(() => {
      if (!popupRef.current?.closed) return;
      window.clearInterval(timer);
      // The callback page posts its result and then closes itself: give a late message a moment to arrive
      grace = window.setTimeout(() => {
        if (finished) return;
        finished = true;
        setWaiting(false);
        setBusy(false);
        onClosedWithoutResult(connectionId);
      }, LATE_MESSAGE_MS);
    }, 700);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(timer);
      window.clearTimeout(grace);
    };
  }, [waiting, connection.id, onDone, onClosedWithoutResult]);

  const start = async () => {
    const popup = window.open("about:blank", "mcp-oauth", POPUP);
    if (!popup) {
      setError("El navegador bloqueó la ventana emergente. Permite popups e inténtalo de nuevo.");
      return;
    }
    popupRef.current = popup;
    setBusy(true);
    setError(null);
    try {
      const body = client.id.trim()
        ? { client_id: client.id.trim(), ...(client.secret ? { client_secret: client.secret } : {}) }
        : {};
      const { data } = await startConnectionOAuth(token, connection.id, body);
      if (data.connected || !data.authorization_url) {
        popup.close();
        onDone(connection.id, "El servidor no necesitaba autorización: la conexión está lista.", true);
        return;
      }
      popup.location.href = data.authorization_url;
      setWaiting(true);
    } catch (e) {
      popup.close();
      setError(apiErrorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={busy ? undefined : onCancel}
      container={adminContainer}
      aria-labelledby={titleId}
      slotProps={{ paper: { className: "admin-dialog" } }}
      fullWidth
      maxWidth="xs"
    >
      <DialogTitle id={titleId}>Autorizar con OAuth · {connection.name}</DialogTitle>
      <DialogContent>
        <p className="admin-muted">
          Se abrirá una ventana del proveedor para que autorices el acceso. Los tokens se guardan cifrados en la conexión.
        </p>
        <div className="admin-field">
          <label htmlFor={clientId}>Client ID (opcional)</label>
          <input
            id={clientId}
            className="admin-input"
            value={client.id}
            maxLength={300}
            disabled={busy}
            autoComplete="off"
            aria-describedby={`${clientId}-hint`}
            onChange={(event) => setClient((c) => ({ ...c, id: event.target.value }))}
          />
          <span id={`${clientId}-hint`} className="admin-field-hint">
            Solo si el proveedor no admite el registro automático de clientes.
          </span>
        </div>
        <div className="admin-field">
          <label htmlFor={clientSecret}>Client secret (opcional)</label>
          <input
            id={clientSecret}
            className="admin-input"
            type="password"
            value={client.secret}
            maxLength={500}
            disabled={busy || !client.id.trim()}
            autoComplete="new-password"
            onChange={(event) => setClient((c) => ({ ...c, secret: event.target.value }))}
          />
        </div>
        {waiting && (
          <p className="admin-msg admin-msg--warn" role="status">
            Esperando a que completes la autorización en la otra ventana…
          </p>
        )}
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            popupRef.current?.close();
            onCancel();
          }}
        >
          Cancelar
        </Button>
        <Button variant="contained" onClick={() => void start()} disabled={busy}>
          {waiting ? "Autorizando…" : busy ? "Abriendo…" : "Autorizar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
