import { Button, IconButton } from "@mui/material";
import Close from "@mui/icons-material/Close";
import { useId } from "react";
import {
  DIALECTS,
  DIALECT_LABELS,
  ENCRYPTION_LABELS,
  ISOLATIONS,
  ISOLATION_LABELS,
  MAX_NOTES,
  MAX_NOTE_TEXT,
  defaultPort,
  encryptionOptions,
  newNoteRow,
  type Dialect,
  type Encryption,
  type Isolation,
  type NoteRow,
  type SqlErrors,
  type SqlField,
  type SqlForm,
} from "./sqlForm";

interface SqlFieldsProps {
  form: SqlForm;
  errors: SqlErrors;
  /** Registering: the dialect can be chosen (fixed afterwards) */
  creating: boolean;
  /** Masked columns and notes (General only) */
  showAdvanced: boolean;
  disabled: boolean;
  onChange: (patch: Partial<SqlForm>) => void;
}

export const SqlFields = ({ form, errors, creating, showAdvanced, disabled, onChange }: SqlFieldsProps) => {
  const base = useId();
  const field = (name: SqlField, label: string, input: React.ReactNode, hint?: string) => {
    const error = errors[name];
    return (
      <div className="admin-field">
        <label htmlFor={`${base}-${name}`}>{label}</label>
        {input}
        {(error || hint) && (
          <span id={`${base}-${name}-msg`} className={error ? "admin-msg admin-msg--error" : "admin-field-hint"}>
            {error ?? hint}
          </span>
        )}
      </div>
    );
  };
  const props = (name: SqlField) => ({
    id: `${base}-${name}`,
    className: "admin-input",
    disabled,
    "aria-invalid": !!errors[name],
    "aria-describedby": errors[name] ? `${base}-${name}-msg` : undefined,
  });
  const setDialect = (dialect: Dialect) =>
    onChange({ dialect, encryption: dialect === "mssql" && form.encryption === "verify_full" ? "require" : form.encryption });
  const setNote = (rowKey: string, patch: Partial<NoteRow>) =>
    onChange({ notes: form.notes.map((row) => (row.rowKey === rowKey ? { ...row, ...patch } : row)) });

  return (
    <div className="admin-cap-fields">
      {creating ? (
        field(
          "dialect",
          "Tipo de base de datos",
          <select {...props("dialect")} value={form.dialect} onChange={(e) => setDialect(e.target.value as Dialect)}>
            {DIALECTS.map((d) => (
              <option key={d} value={d}>
                {DIALECT_LABELS[d]}
              </option>
            ))}
          </select>,
          "No se puede cambiar después.",
        )
      ) : (
        <div className="admin-field">
          <span>Tipo de base de datos</span>
          <strong>{DIALECT_LABELS[form.dialect]}</strong>
          <span className="admin-field-hint">No se puede cambiar: registra otra capacidad.</span>
        </div>
      )}
      {field(
        "host",
        "Servidor",
        <input {...props("host")} value={form.host} maxLength={270} onChange={(e) => onChange({ host: e.target.value })} />,
        form.dialect === "mssql" ? "Nombre o IP; admite servidor\\instancia." : "Nombre o IP.",
      )}
      {field(
        "port",
        "Puerto",
        <input
          {...props("port")}
          inputMode="numeric"
          value={form.port}
          placeholder={String(defaultPort(form.dialect))}
          onChange={(e) => onChange({ port: e.target.value })}
        />,
        `Vacío: ${defaultPort(form.dialect)}.`,
      )}
      {field(
        "database",
        "Base de datos",
        <input {...props("database")} value={form.database} maxLength={128} onChange={(e) => onChange({ database: e.target.value })} />,
      )}
      {field(
        "schemas",
        "Esquemas permitidos",
        <textarea {...props("schemas")} rows={3} value={form.schemas} onChange={(e) => onChange({ schemas: e.target.value })} />,
        "Uno por línea. Los únicos que se pueden consultar.",
      )}
      {field(
        "encryption",
        "Cifrado",
        <select {...props("encryption")} value={form.encryption} onChange={(e) => onChange({ encryption: e.target.value as Encryption })}>
          {encryptionOptions(form.dialect).map((option) => (
            <option key={option} value={option}>
              {ENCRYPTION_LABELS[option]}
            </option>
          ))}
        </select>,
      )}
      <label className="admin-check">
        <input
          type="checkbox"
          checked={form.readOnlyIntent}
          disabled={disabled}
          onChange={(e) => onChange({ readOnlyIntent: e.target.checked })}
        />
        Intención de solo lectura
      </label>
      <span className="admin-field-hint">
        {form.dialect === "mssql"
          ? "Conecta a una réplica de lectura (ApplicationIntent=ReadOnly)."
          : "Exige un servidor de solo lectura (standby)."}
      </span>
      {field(
        "isolation",
        "Aislamiento",
        <select {...props("isolation")} value={form.isolation} onChange={(e) => onChange({ isolation: e.target.value as Isolation })}>
          {ISOLATIONS.map((option) => (
            <option key={option} value={option}>
              {ISOLATION_LABELS[option]}
            </option>
          ))}
        </select>,
        "En PostgreSQL, lectura no confirmada equivale a confirmada, e instantánea a REPEATABLE READ.",
      )}
      {field(
        "timeout",
        "Timeout (segundos)",
        <input {...props("timeout")} inputMode="numeric" value={form.timeout} onChange={(e) => onChange({ timeout: e.target.value })} />,
        "De 1 a 300.",
      )}
      {field(
        "lockTimeout",
        "Timeout de bloqueo (ms)",
        <input {...props("lockTimeout")} inputMode="numeric" value={form.lockTimeout} onChange={(e) => onChange({ lockTimeout: e.target.value })} />,
        "De 0 a 60.000.",
      )}
      {field(
        "maxRows",
        "Máximo de filas",
        <input {...props("maxRows")} inputMode="numeric" value={form.maxRows} onChange={(e) => onChange({ maxRows: e.target.value })} />,
        "De 1 a 100.000.",
      )}
      {showAdvanced && (
        <>
          {field(
            "maskedColumns",
            "Columnas enmascaradas",
            <textarea {...props("maskedColumns")} rows={3} value={form.maskedColumns} onChange={(e) => onChange({ maskedColumns: e.target.value })} />,
            "Una por línea. Sus valores se devuelven como **** salvo a quien tenga la función «Ver las columnas enmascaradas».",
          )}
          <div className="admin-field">
            <span>Notas para el modelo</span>
            <span className="admin-field-hint">Lo que el modelo debe saber de una tabla o columna.</span>
            {form.notes.length === 0 && <p className="admin-muted">Sin notas.</p>}
            {form.notes.map((row, index) => {
              const rowError = errors.noteRows?.[row.rowKey];
              return (
                <div key={row.rowKey} className="admin-sql-note">
                  <input
                    className="admin-input"
                    aria-label={`Clave de la nota ${index + 1}`}
                    placeholder="esquema.tabla[.columna]"
                    value={row.key}
                    disabled={disabled}
                    aria-invalid={!!rowError}
                    onChange={(e) => setNote(row.rowKey, { key: e.target.value })}
                  />
                  <textarea
                    className="admin-input"
                    aria-label={`Texto de la nota ${index + 1}`}
                    rows={2}
                    value={row.text}
                    maxLength={MAX_NOTE_TEXT}
                    disabled={disabled}
                    onChange={(e) => setNote(row.rowKey, { text: e.target.value })}
                  />
                  <span className="admin-field-hint">
                    {row.text.length} / {MAX_NOTE_TEXT}
                  </span>
                  <IconButton
                    size="small"
                    aria-label={`Quitar la nota ${index + 1}`}
                    disabled={disabled}
                    onClick={() => onChange({ notes: form.notes.filter((r) => r.rowKey !== row.rowKey) })}
                  >
                    <Close fontSize="small" />
                  </IconButton>
                  {rowError && <span className="admin-msg admin-msg--error">{rowError}</span>}
                </div>
              );
            })}
            {errors.notes && <span className="admin-msg admin-msg--error">{errors.notes}</span>}
            <Button
              size="small"
              disabled={disabled || form.notes.length >= MAX_NOTES}
              onClick={() => onChange({ notes: [...form.notes, newNoteRow()] })}
            >
              + Añadir nota
            </Button>
          </div>
        </>
      )}
      <p className="admin-field-hint">El usuario y la contraseña van en Conexiones.</p>
      <p className="admin-field-hint">Usa un login que solo pueda leer los esquemas permitidos.</p>
    </div>
  );
};
