// src/admin/models/AddModelDialog.tsx
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState, type ReactNode } from "react";
import { createModel, type LlmModel } from "../../utils/api/models";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { EMPTY_NEW_MODEL, buildModelCreate, type NewModelErrors, type NewModelForm } from "./modelForm";

interface AddModelDialogProps {
  open: boolean;
  onCancel: () => void;
  onCreated: (model: LlmModel) => void;
}

/** Spec §4. The parent remounts it (key) each time it opens. */
export const AddModelDialog = ({ open, onCancel, onCreated }: AddModelDialogProps) => {
  const { token } = useAdmin();
  const titleId = useId();
  const base = useId();
  const [form, setForm] = useState<NewModelForm>(EMPTY_NEW_MODEL);
  const [errors, setErrors] = useState<NewModelErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = (patch: Partial<NewModelForm>) => setForm((current) => ({ ...current, ...patch }));

  const field = (name: keyof NewModelForm, label: string, input: ReactNode, hint?: string) => (
    <div className="admin-field">
      <label htmlFor={`${base}-${name}`}>{label}</label>
      {input}
      {(errors[name] || hint) && (
        <span id={`${base}-${name}-msg`} className={errors[name] ? "admin-msg admin-msg--error" : "admin-field-hint"}>
          {errors[name] ?? hint}
        </span>
      )}
    </div>
  );

  const text = (name: "modelId" | "name" | "priceIn" | "priceOut" | "contextLength", inputMode?: "decimal" | "numeric") => (
    <input
      id={`${base}-${name}`}
      className="admin-input"
      value={form[name]}
      inputMode={inputMode}
      disabled={busy}
      aria-invalid={!!errors[name]}
      aria-describedby={`${base}-${name}-msg`}
      onChange={(event) => change({ [name]: event.target.value } as Partial<NewModelForm>)}
    />
  );

  const save = async () => {
    const built = buildModelCreate(form);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    setError(null);
    try {
      const { data } = await createModel(token, built.body);
      onCreated(data);
    } catch (e) {
      setError(apiErrorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onCancel}
      container={adminContainer}
      aria-labelledby={titleId}
      slotProps={{ paper: { className: "admin-dialog" } }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle id={titleId}>Añadir modelo de OpenAI</DialogTitle>
      <DialogContent>
        <div className="admin-model-fields">
          {field("modelId", "ID del modelo", text("modelId"), "Tal como lo nombra OpenAI, p. ej. gpt-4.1-mini.")}
          {field("name", "Nombre", text("name"), "Opcional. Vacío: el ID.")}
          {field("priceIn", "Precio de entrada (USD / 1M tokens)", text("priceIn", "decimal"), "Opcional.")}
          {field("priceOut", "Precio de salida (USD / 1M tokens)", text("priceOut", "decimal"), "Opcional.")}
          {field("contextLength", "Contexto (tokens)", text("contextLength", "numeric"), "Opcional.")}
          <div className="admin-check">
            <input
              id={`${base}-tools`}
              type="checkbox"
              checked={form.supportsTools}
              disabled={busy}
              onChange={(event) => change({ supportsTools: event.target.checked })}
            />
            <label htmlFor={`${base}-tools`}>Admite herramientas (tools)</label>
          </div>
          <div className="admin-check">
            <input
              id={`${base}-json`}
              type="checkbox"
              checked={form.supportsJson}
              disabled={busy}
              onChange={(event) => change({ supportsJson: event.target.checked })}
            />
            <label htmlFor={`${base}-json`}>Admite salida JSON con esquema</label>
          </div>
          <div className="admin-check">
            <input
              id={`${base}-vision`}
              type="checkbox"
              checked={form.supportsVision}
              disabled={busy}
              onChange={(event) => change({ supportsVision: event.target.checked })}
            />
            <label htmlFor={`${base}-vision`}>Admite imágenes (visión)</label>
          </div>
        </div>
        <p className="admin-muted">Se crea deshabilitado.</p>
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
          {busy ? "Guardando…" : "Añadir"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
