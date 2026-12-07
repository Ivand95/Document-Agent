import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { createCapability, type Capability } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import { CapabilityFields } from "./CapabilityFields";
import { sqlErrorField, validateSqlForm, type SqlErrors } from "./sqlForm";
import { configErrorField, emptyForm, formConfig, validateForm, type CapabilityForm, type FormErrors } from "./capabilityForm";

const KIND_CHOICES = { mcp: "Servidor MCP", cli: "CLI", sql: "Base de datos (SQL)" } as const;

interface RegisterCapabilityDialogProps {
  open: boolean;
  onCancel: () => void;
  onCreated: (capability: Capability) => void;
}

/** Spec §6.2. The parent remounts it (key) each time it opens. */
export const RegisterCapabilityDialog = ({ open, onCancel, onCreated }: RegisterCapabilityDialogProps) => {
  const { token, permissions } = useAdmin();
  const superAdmin = isSuperAdmin(permissions.roles);
  const titleId = useId();
  const [form, setForm] = useState<CapabilityForm>(() => emptyForm("mcp"));
  const [errors, setErrors] = useState<FormErrors>({});
  const [sqlErrors, setSqlErrors] = useState<SqlErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const found = validateForm(form, { creating: true });
    const foundSql = form.kind === "sql" ? validateSqlForm(form.sql) : {};
    setErrors(found);
    setSqlErrors(foundSql);
    if (Object.keys(found).length || Object.keys(foundSql).length) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await createCapability(token, {
        key: form.key,
        kind: form.kind === "sql" ? "sql" : form.kind === "cli" ? "cli" : "mcp",
        name: form.name.trim(),
        description: form.description.trim(),
        risk: form.risk,
        data_class: form.dataClass,
        config: formConfig(form),
      });
      onCreated(data);
    } catch (e) {
      const message = apiErrorMessage(e);
      const sqlField = form.kind === "sql" ? sqlErrorField(message) : null;
      const fieldName = sqlField ? null : configErrorField(message);
      if (sqlField) setSqlErrors({ [sqlField]: message });
      else if (fieldName) setErrors({ [fieldName]: message });
      else setError(message);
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
      <DialogTitle id={titleId}>Registrar capacidad</DialogTitle>
      <DialogContent>
        <div className="admin-field">
          <span>Tipo</span>
          <div className="admin-cap-filters" role="radiogroup" aria-label="Tipo">
            {(["mcp", "cli", "sql"] as const).map((kind) => (
              <Button
                key={kind}
                size="small"
                variant={form.kind === kind ? "contained" : "outlined"}
                role="radio"
                aria-checked={form.kind === kind}
                disabled={busy}
                onClick={() => {
                  setForm((current) => ({ ...emptyForm(kind), key: current.key, name: current.name, description: current.description, risk: current.risk, dataClass: current.dataClass }));
                  setErrors({});
                  setSqlErrors({});
                }}
              >
                {KIND_CHOICES[kind]}
              </Button>
            ))}
          </div>
        </div>
        <CapabilityFields
          form={form}
          errors={errors}
          creating
          sqlErrors={sqlErrors}
          disabled={busy}
          minDataClass={superAdmin ? null : "sensitive"}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
        />
        {form.kind !== "sql" && <p className="admin-msg admin-msg--warn">Las credenciales van en Conexiones, no aquí.</p>}
        <p className="admin-muted">Se crea desactivada; después se abre su detalle para revisar las operaciones.</p>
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
          {busy ? "Registrando…" : "Registrar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
