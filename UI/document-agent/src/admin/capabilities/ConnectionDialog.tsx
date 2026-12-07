import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import {
  createConnection,
  updateConnection,
  type AuthType,
  type CapabilityKind,
  type Connection,
} from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { JsonField } from "../components/JsonField";
import { AUTH_TYPES, AUTH_TYPE_LABELS } from "./capabilityLabels";
import { ScopesField } from "./ScopesField";

interface ConnectionDialogProps {
  capabilityId: string;
  capabilityKind: CapabilityKind;
  /** null: new connection */
  connection: Connection | null;
  onCancel: () => void;
  onSaved: (connection: Connection) => void;
}

/** Mounted only while open. The secret is set afterwards, from the row's menu. */
export const ConnectionDialog = ({ capabilityId, capabilityKind, connection, onCancel, onSaved }: ConnectionDialogProps) => {
  const { token } = useAdmin();
  const titleId = useId();
  const nameId = useId();
  const authId = useId();
  const [name, setName] = useState(connection?.name ?? "");
  const [authType, setAuthType] = useState<AuthType>(connection?.auth_type ?? (capabilityKind === "sql" ? "dsn" : "token"));
  const [configText, setConfigText] = useState(() =>
    connection && Object.keys(connection.config).length ? JSON.stringify(connection.config, null, 2) : "",
  );
  const [scopes, setScopes] = useState<string[]>(connection?.scopes ?? []);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  let config: Record<string, unknown> | null = {};
  let configError: string | null = null;
  if (configText.trim()) {
    try {
      const value: unknown = JSON.parse(configText);
      if (value !== null && typeof value === "object" && !Array.isArray(value)) config = value as Record<string, unknown>;
      else configError = "Debe ser un objeto JSON.";
    } catch {
      configError = "No es un JSON válido.";
    }
    if (configError) config = null;
  }
  const nameError = touched && !name.trim() ? "Escribe un nombre." : null;

  const submit = async () => {
    setTouched(true);
    if (!name.trim() || config === null) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = connection
        ? await updateConnection(token, connection.id, { name: name.trim(), config, scopes })
        : await createConnection(token, capabilityId, { name: name.trim(), auth_type: authType, config, scopes });
      onSaved(data);
    } catch (e) {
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
      maxWidth="sm"
    >
      <DialogTitle id={titleId}>{connection ? "Editar conexión" : "Nueva conexión"}</DialogTitle>
      <DialogContent>
        <div className="admin-field">
          <label htmlFor={nameId}>Nombre</label>
          <input
            id={nameId}
            className="admin-input"
            value={name}
            maxLength={100}
            disabled={busy}
            aria-invalid={!!nameError}
            aria-describedby={nameError ? `${nameId}-msg` : undefined}
            onChange={(event) => setName(event.target.value)}
          />
          {nameError && (
            <span id={`${nameId}-msg`} className="admin-msg admin-msg--error">
              {nameError}
            </span>
          )}
        </div>
        <div className="admin-field">
          <label htmlFor={authId}>Autenticación</label>
          {connection ? (
            <span id={authId}>{AUTH_TYPE_LABELS[connection.auth_type]}</span>
          ) : capabilityKind === "sql" ? (
            <span id={authId}>Usuario y contraseña</span>
          ) : (
            <select
              id={authId}
              className="admin-input"
              value={authType}
              disabled={busy}
              onChange={(event) => setAuthType(event.target.value as AuthType)}
            >
              {AUTH_TYPES.map((type) => (
                <option key={type} value={type}>
                  {AUTH_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          )}
        </div>
        <JsonField
          label="Configuración (JSON, opcional)"
          value={configText}
          onChange={setConfigText}
          error={configError}
          hint="Sin credenciales: el secreto se guarda aparte, cifrado."
          disabled={busy}
          rows={5}
        />
        <ScopesField scopes={scopes} disabled={busy} onChange={setScopes} />
        {error && (
          <p className="admin-msg admin-msg--error" role="alert">
            {error}
          </p>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={() => void submit()} disabled={busy}>
          {busy ? "Guardando…" : connection ? "Guardar" : "Crear"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
