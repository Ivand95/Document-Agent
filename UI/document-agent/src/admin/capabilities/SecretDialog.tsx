import { Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton } from "@mui/material";
import Close from "@mui/icons-material/Close";
import { useId, useState } from "react";
import { setConnectionSecret, type CapabilityKind, type Connection } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { MAX_SECRET_FIELDS, initialSecretRows, secretPayload, type SecretRow } from "./connectionForm";

interface SecretDialogProps {
  capabilityKind: CapabilityKind;
  connection: Connection;
  onCancel: () => void;
  onSaved: (connection: Connection) => void;
}

/** Write-only secret (spec §6.3). Mounted only while open: the values disappear when it closes. */
export const SecretDialog = ({ capabilityKind, connection, onCancel, onSaved }: SecretDialogProps) => {
  const { token } = useAdmin();
  const titleId = useId();
  const base = useId();
  const [rows, setRows] = useState<SecretRow[]>(() => {
    const initial = initialSecretRows(connection.auth_type, capabilityKind);
    return initial.length ? initial : [{ key: "", value: "" }];
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (index: number, patch: Partial<SecretRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const save = async () => {
    const payload = secretPayload(connection.auth_type, rows, capabilityKind);
    if (!payload.ok) {
      setError(payload.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { data } = await setConnectionSecret(token, connection.id, payload.secret);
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
      <DialogTitle id={titleId}>
        {connection.has_secret ? "Rotar secreto" : "Guardar secreto"} · {connection.name}
      </DialogTitle>
      <DialogContent>
        <p className="admin-muted">
          Se guarda cifrado y no se vuelve a mostrar nunca.
          {connection.has_secret ? " Sustituye por completo al secreto actual." : ""}
        </p>
        {rows.map((row, index) => (
          <div key={index} className="admin-secret-row">
            <input
              className="admin-input"
              aria-label={`Campo ${index + 1}`}
              placeholder="campo"
              value={row.key}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => update(index, { key: event.target.value })}
            />
            <input
              id={`${base}-${index}`}
              className="admin-input"
              type="password"
              aria-label={`Valor de ${row.key || `campo ${index + 1}`}`}
              placeholder="valor"
              value={row.value}
              disabled={busy}
              autoComplete="new-password"
              onChange={(event) => update(index, { value: event.target.value })}
            />
            <IconButton
              size="small"
              aria-label={`Quitar ${row.key || `campo ${index + 1}`}`}
              disabled={busy || rows.length === 1}
              onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
            >
              <Close fontSize="small" />
            </IconButton>
          </div>
        ))}
        <Button
          size="small"
          disabled={busy || rows.length >= MAX_SECRET_FIELDS}
          onClick={() => setRows((current) => [...current, { key: "", value: "" }])}
        >
          + Campo
        </Button>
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
        <Button variant="contained" onClick={() => void save()} disabled={busy}>
          {busy ? "Guardando…" : "Guardar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
