import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { addOperation, updateOperation, type CapabilityDetail, type Operation, type OperationPatch } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { JsonField } from "../components/JsonField";
import { isSuperAdmin } from "../components/permissionMatrix/matrixModel";
import { editableOperationFields, readOnlyLock } from "./capabilityLabels";
import { LimitsFields } from "./LimitsFields";
import { formToLimits, limitsToForm, operationNameError, type LimitsForm } from "./operationForm";
import { definitionLines, isRoutine, sqlOperationType } from "./sqlOperations";

const DEFAULT_SCHEMA = '{\n  "type": "object",\n  "properties": {}\n}';

const parseSchema = (text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "No es un JSON válido." };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value) || (value as { type?: unknown }).type !== "object") {
    return { ok: false, error: 'Debe ser un JSON Schema de un objeto ("type": "object").' };
  }
  return { ok: true, value: value as Record<string, unknown> };
};

interface OperationDialogProps {
  capability: CapabilityDetail;
  /** null: new CLI operation */
  operation: Operation | null;
  onCancel: () => void;
  onSaved: (operation: Operation) => void;
}

/** Create (CLI) or edit an operation: only the fields its kind allows. Mounted only while open. */
export const OperationDialog = ({ capability, operation, onCancel, onSaved }: OperationDialogProps) => {
  const { token, permissions } = useAdmin();
  const superAdmin = isSuperAdmin(permissions.roles);
  const editable = editableOperationFields(capability.kind, operation ?? undefined);
  const sql = capability.kind === "sql";
  const routine = sql && operation !== null && isRoutine(operation);
  const builtin = sql && operation !== null && sqlOperationType(operation) === "builtin";
  const creating = operation === null;
  const ids = { title: useId(), name: useId(), description: useId(), readOnly: useId() };
  const [name, setName] = useState("");
  const [description, setDescription] = useState(operation?.description ?? "");
  const [schema, setSchema] = useState(() => (operation ? JSON.stringify(operation.arg_schema, null, 2) : DEFAULT_SCHEMA));
  const [limits, setLimits] = useState<LimitsForm>(() => limitsToForm(operation?.limits ?? {}));
  const [readOnly, setReadOnly] = useState(operation?.read_only ?? false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lock = routine ? null : readOnlyLock(capability.risk, { read_only: operation?.read_only ?? false }, superAdmin);
  const parsedSchema = parseSchema(schema);
  const parsedLimits = formToLimits(limits);
  const limitErrors = touched && !parsedLimits.ok ? parsedLimits.errors : {};
  const nameError = creating && touched ? operationNameError(name) : null;
  const canSchema = creating || editable.has("arg_schema");

  const submit = async () => {
    setTouched(true);
    if ((creating && operationNameError(name)) || !parsedLimits.ok || (canSchema && !parsedSchema.ok)) return;
    setBusy(true);
    setError(null);
    try {
      if (creating) {
        const { data } = await addOperation(token, capability.id, {
          operation: name,
          description: description.trim(),
          arg_schema: parsedSchema.ok ? parsedSchema.value : {},
          limits: parsedLimits.limits,
          read_only: readOnly,
        });
        onSaved(data);
      } else {
        const body: OperationPatch = { limits: parsedLimits.limits };
        if (editable.has("read_only") && (!routine || superAdmin)) body.read_only = readOnly;
        if (editable.has("description")) body.description = description.trim();
        if (editable.has("arg_schema") && parsedSchema.ok) body.arg_schema = parsedSchema.value;
        const { data } = await updateOperation(token, capability.id, operation.operation, body);
        onSaved(data);
      }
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
      aria-labelledby={ids.title}
      slotProps={{ paper: { className: "admin-dialog" } }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle id={ids.title}>{creating ? "Nueva operación" : `Operación ${operation.operation}`}</DialogTitle>
      <DialogContent>
        {builtin && <p className="admin-muted">Las operaciones integradas solo cambian sus límites.</p>}
        {routine && operation.sql && (
          <div className="admin-field">
            <span>Definición</span>
            <pre className="admin-sql-definition">{definitionLines(operation.sql).join("\n")}</pre>
          </div>
        )}
        {creating && (
          <div className="admin-field">
            <label htmlFor={ids.name}>Nombre</label>
            <input
              id={ids.name}
              className="admin-input"
              value={name}
              maxLength={128}
              disabled={busy}
              aria-invalid={!!nameError}
              aria-describedby={`${ids.name}-msg`}
              onChange={(event) => setName(event.target.value)}
            />
            <span id={`${ids.name}-msg`} className={nameError ? "admin-msg admin-msg--error" : "admin-field-hint"}>
              {nameError ?? "El subcomando, por ejemplo repo.list."}
            </span>
          </div>
        )}
        {creating || editable.has("description") ? (
          <div className="admin-field">
            <label htmlFor={ids.description}>Descripción</label>
            <textarea
              id={ids.description}
              className="admin-input"
              rows={2}
              value={description}
              maxLength={2000}
              disabled={busy}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
        ) : (
          operation?.description && <p className="admin-muted">{operation.description}</p>
        )}
        {canSchema && (
          <JsonField
            label="Argumentos (JSON Schema)"
            value={schema}
            onChange={setSchema}
            error={parsedSchema.ok ? null : parsedSchema.error}
            hint={
              routine
                ? "Puedes restringirlos (enum, required, descripciones), no añadir parámetros."
                : "Lo que el modelo debe enviar al llamarla."
            }
            disabled={busy}
          />
        )}
        <LimitsFields limits={limits} errors={limitErrors} disabled={busy} onChange={setLimits} />
        {routine && !superAdmin && (
          <p className="admin-muted">
            {operation.read_only
              ? "Solo lectura: confirmado."
              : "Solo lectura: sin confirmar (solo un super administrador lo confirma)."}
          </p>
        )}
        {(creating || editable.has("read_only")) && !(routine && !superAdmin) && (
          <div className="admin-check" title={lock ?? undefined}>
            <input
              id={ids.readOnly}
              type="checkbox"
              checked={readOnly}
              disabled={busy || (lock !== null && !readOnly)}
              aria-describedby={lock ? `${ids.readOnly}-lock` : undefined}
              onChange={(event) => setReadOnly(event.target.checked)}
            />
            <label htmlFor={ids.readOnly}>Solo lectura</label>
            {lock && (
              <span id={`${ids.readOnly}-lock`} className="admin-field-hint">
                {lock}
              </span>
            )}
          </div>
        )}
        <p className="admin-muted">Solo se ejecutan las operaciones de solo lectura.</p>
        {creating && <p className="admin-muted">Se crea desactivada.</p>}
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
          {busy ? "Guardando…" : creating ? "Crear" : "Guardar"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
