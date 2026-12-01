// src/admin/models/ProviderKeyDialog.tsx
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { setProviderKey, type Provider } from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";

interface ProviderKeyDialogProps {
  provider: Provider;
  onCancel: () => void;
  onSaved: () => void;
}

/** Write-only key (spec §3). Mounted only while open: the value disappears when it closes. */
export const ProviderKeyDialog = ({ provider, onCancel, onSaved }: ProviderKeyDialogProps) => {
  const { token } = useAdmin();
  const titleId = useId();
  const inputId = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const key = value.trim();
    if (key.length < 8 || key.length > 500) {
      setError("La clave debe tener entre 8 y 500 caracteres.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setProviderKey(token, provider.key, key);
      onSaved();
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
        {provider.has_key ? "Cambiar clave" : "Guardar clave"} · {provider.name}
      </DialogTitle>
      <DialogContent>
        <p className="admin-muted">
          Se guarda cifrada y no se vuelve a mostrar nunca.
          {provider.has_key ? " Sustituye a la clave actual." : ""}
        </p>
        <div className="admin-field">
          <label htmlFor={inputId}>Clave de API</label>
          <input
            id={inputId}
            className="admin-input"
            type="password"
            autoComplete="new-password"
            value={value}
            disabled={busy}
            maxLength={500}
            aria-invalid={!!error}
            aria-describedby={error ? `${inputId}-msg` : undefined}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        {error && (
          <p id={`${inputId}-msg`} className="admin-msg admin-msg--error" role="alert">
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
