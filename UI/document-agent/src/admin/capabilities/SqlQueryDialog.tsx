import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { useId, useState } from "react";
import { addOperation, updateOperation, type CapabilityDetail, type Operation } from "../../utils/api/capabilities";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { adminContainer } from "../components/adminContainer";
import { JsonField } from "../components/JsonField";
import { LimitsFields } from "./LimitsFields";
import { formToLimits, limitsToForm, type LimitsForm } from "./operationForm";
import { sqlFormFromConfig } from "./sqlForm";
import {
  QUERY_PREFIX,
  addMissingParameters,
  parameterMismatch,
  queryName,
  queryNameError,
  queryParameters,
} from "./sqlOperations";

const DEFAULT_SCHEMA = '{\n  "type": "object",\n  "properties": {}\n}';
const MAX_SQL = 20_000;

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

interface SqlQueryDialogProps {
  capability: CapabilityDetail;
  /** null: new saved query */
  operation: Operation | null;
  onCancel: () => void;
  onSaved: (operation: Operation) => void;
}

/** Create or edit a saved query (query.<name>) of a database. Mounted only while open. */
export const SqlQueryDialog = ({ capability, operation, onCancel, onSaved }: SqlQueryDialogProps) => {
  const { token } = useAdmin();
  const creating = operation === null;
  const config = sqlFormFromConfig(capability.config ?? {});
  const ids = { title: useId(), name: useId(), description: useId(), sql: useId() };
  const [suffix, setSuffix] = useState("");
  const [description, setDescription] = useState(operation?.description ?? "");
  const [sql, setSql] = useState(operation?.sql?.type === "query" ? operation.sql.text : "");
  const [schema, setSchema] = useState(() => (operation ? JSON.stringify(operation.arg_schema, null, 2) : DEFAULT_SCHEMA));
  const [limits, setLimits] = useState<LimitsForm>(() => limitsToForm(operation?.limits ?? {}));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedSchema = parseSchema(schema);
  const parsedLimits = formToLimits(limits);
  const nameError = creating && touched ? queryNameError(suffix) : null;
  const sqlError = touched && !sql.trim() ? "Escribe la consulta." : null;
  const names = queryParameters(sql, config.dialect);
  const mismatch = parsedSchema.ok ? parameterMismatch(names, parsedSchema.value) : { missing: [], unused: [] };
  const schemas = config.schemas.split("\n").filter(Boolean).join(", ");
  const marker = config.dialect === "postgres" ? ":nombre" : "@nombre";

  const submit = async () => {
    setTouched(true);
    if ((creating && queryNameError(suffix)) || !sql.trim() || !parsedSchema.ok || !parsedLimits.ok) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = creating
        ? await addOperation(token, capability.id, {
            operation: queryName(suffix),
            description: description.trim(),
            arg_schema: parsedSchema.value,
            limits: parsedLimits.limits,
            read_only: true,
            sql,
          })
        : await updateOperation(token, capability.id, operation.operation, {
            description: description.trim(),
            arg_schema: parsedSchema.value,
            limits: parsedLimits.limits,
            sql,
          });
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
      aria-labelledby={ids.title}
      slotProps={{ paper: { className: "admin-dialog" } }}
      fullWidth
      maxWidth="md"
    >
      <DialogTitle id={ids.title}>{creating ? "Nueva consulta guardada" : `Consulta ${operation.operation}`}</DialogTitle>
      <DialogContent>
        {creating && (
          <div className="admin-field">
            <label htmlFor={ids.name}>Nombre</label>
            <div className="admin-sql-prefixed">
              <code>{QUERY_PREFIX}</code>
              <input
                id={ids.name}
                className="admin-input"
                value={suffix}
                maxLength={122}
                disabled={busy}
                aria-invalid={!!nameError}
                aria-describedby={`${ids.name}-msg`}
                onChange={(event) => setSuffix(event.target.value)}
              />
            </div>
            <span id={`${ids.name}-msg`} className={nameError ? "admin-msg admin-msg--error" : "admin-field-hint"}>
              {nameError ?? "Por ejemplo ventas_por_mes."}
            </span>
          </div>
        )}
        <div className="admin-field">
          <label htmlFor={ids.description}>Descripción</label>
          <textarea
            id={ids.description}
            className="admin-input"
            rows={2}
            value={description}
            maxLength={2000}
            disabled={busy}
            aria-describedby={`${ids.description}-msg`}
            onChange={(event) => setDescription(event.target.value)}
          />
          <span id={`${ids.description}-msg`} className="admin-field-hint">
            El modelo la lee para decidir cuándo usarla.
          </span>
        </div>
        <div className="admin-field">
          <label htmlFor={ids.sql}>SQL</label>
          <textarea
            id={ids.sql}
            className="admin-input admin-sql-code"
            rows={10}
            value={sql}
            maxLength={MAX_SQL}
            disabled={busy}
            spellCheck={false}
            aria-invalid={!!sqlError}
            aria-describedby={`${ids.sql}-msg`}
            onChange={(event) => setSql(event.target.value)}
          />
          <span id={`${ids.sql}-msg`} className={sqlError ? "admin-msg admin-msg--error" : "admin-field-hint"}>
            {sqlError ?? `Una sola SELECT sobre los esquemas ${schemas || "permitidos"}. Parámetros: ${marker}.`}
          </span>
        </div>
        <JsonField
          label="Argumentos (JSON Schema)"
          value={schema}
          onChange={setSchema}
          error={parsedSchema.ok ? null : parsedSchema.error}
          hint='Tipos: texto (maxLength ≤ 4000), número, entero, booleano o fecha ("format": "date" o "date-time").'
          disabled={busy}
        />
        <div className="admin-row-actions">
          <Button
            size="small"
            disabled={busy || !parsedSchema.ok || mismatch.missing.length === 0}
            onClick={() => parsedSchema.ok && setSchema(JSON.stringify(addMissingParameters(parsedSchema.value, names), null, 2))}
          >
            Añadir parámetros del SQL
          </Button>
        </div>
        {(mismatch.missing.length > 0 || mismatch.unused.length > 0) && (
          <p className="admin-msg admin-msg--warn" role="status">
            {mismatch.missing.length > 0 && `Faltan en los argumentos: ${mismatch.missing.join(", ")}. `}
            {mismatch.unused.length > 0 && `No se usan en el SQL: ${mismatch.unused.join(", ")}.`}
          </p>
        )}
        <LimitsFields
          limits={limits}
          errors={touched && !parsedLimits.ok ? parsedLimits.errors : {}}
          disabled={busy}
          onChange={setLimits}
        />
        <p className="admin-muted">Siempre es de solo lectura.{creating ? " Se crea desactivada." : ""}</p>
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
