// src/admin/prompt-tools/InputSchemaField.tsx
import { Button, IconButton } from "@mui/material";
import Close from "@mui/icons-material/Close";
import { useId, useState } from "react";
import { JsonField } from "../components/JsonField";
import {
  FIELD_TYPES,
  fieldsFromSchema,
  newField,
  type FieldType,
  type InputField,
} from "./inputSchema";
import {
  toBuilderMode,
  toJsonMode,
  type PromptToolForm,
} from "./promptToolForm";

interface InputSchemaFieldProps {
  form: PromptToolForm;
  onChange: (form: PromptToolForm) => void;
  disabled: boolean;
  error: string | null;
}

const UNSUPPORTED =
  "Este esquema usa opciones que el constructor no muestra: sigue en modo JSON.";

/** A valid object schema the builder can't show */
const jsonNeedsJsonMode = (text: string) => {
  try {
    const parsed: unknown = JSON.parse(text);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      fieldsFromSchema(parsed as Parameters<typeof fieldsFromSchema>[0]) ===
        null
    );
  } catch {
    return false;
  }
};

/** Spec §2.1 "Entradas": one row per field, or the schema as JSON */
export const InputSchemaField = ({
  form,
  onChange,
  disabled,
  error,
}: InputSchemaFieldProps) => {
  const base = useId();
  // Transient: a failed switch (invalid JSON), valid only for the JSON text and mode it was set against
  const [failed, setFailed] = useState<{
    message: string;
    json: string;
    mode: string;
  } | null>(null);
  const failedNotice =
    failed && failed.json === form.schemaJson && failed.mode === form.schemaMode
      ? failed.message
      : null;
  const unsupported =
    form.schemaMode === "json" && jsonNeedsJsonMode(form.schemaJson);
  const notice = failedNotice ?? (unsupported ? UNSUPPORTED : null);

  const setField = (index: number, patch: Partial<InputField>) =>
    onChange({
      ...form,
      fields: form.fields.map((field, i) =>
        i === index ? { ...field, ...patch } : field,
      ),
    });

  const switchMode = () => {
    if (form.schemaMode === "builder") {
      setFailed(null);
      onChange(toJsonMode(form));
      return;
    }
    const result = toBuilderMode(form);
    if (result.ok) {
      setFailed(null);
      onChange(result.form);
    } else
      setFailed({
        message: result.error,
        json: form.schemaJson,
        mode: form.schemaMode,
      });
  };

  return (
    <div className="admin-pt-section">
      <div className="admin-card-head">
        <h3>Entradas</h3>
        <Button size="small" onClick={switchMode} disabled={disabled}>
          {form.schemaMode === "builder" ? "⟨/⟩ JSON" : "Constructor"}
        </Button>
      </div>
      {notice && (
        <p className="admin-msg admin-msg--warn" role="status">
          {notice}
        </p>
      )}
      {form.schemaMode === "json" ? (
        <JsonField
          label="Esquema de entradas (JSON Schema)"
          value={form.schemaJson}
          onChange={(schemaJson) => onChange({ ...form, schemaJson })}
          error={error}
          hint='Un objeto: {"type": "object", "properties": {…}}.'
          disabled={disabled}
        />
      ) : (
        <>
          <div className="admin-pt-fields">
            {form.fields.length === 0 && (
              <p className="admin-muted">
                Sin entradas: la plantilla no recibe datos.
              </p>
            )}
            {form.fields.map((field, index) => (
              <div key={index} className="admin-pt-field">
                <input
                  className="admin-input"
                  aria-label={`Nombre del campo ${index + 1}`}
                  placeholder="nombre"
                  value={field.name}
                  disabled={disabled}
                  onChange={(e) => setField(index, { name: e.target.value })}
                />
                <select
                  className="admin-input"
                  aria-label={`Tipo del campo ${index + 1}`}
                  value={field.type}
                  disabled={disabled}
                  onChange={(e) =>
                    setField(index, { type: e.target.value as FieldType })
                  }
                >
                  {FIELD_TYPES.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.label}
                    </option>
                  ))}
                </select>
                <span className="admin-check">
                  <input
                    id={`${base}-req-${index}`}
                    aria-label={`Obligatorio (campo ${field.name || index + 1})`}
                    type="checkbox"
                    checked={field.required}
                    disabled={disabled}
                    onChange={(e) =>
                      setField(index, { required: e.target.checked })
                    }
                  />
                  <label htmlFor={`${base}-req-${index}`}>Obligatorio</label>
                </span>
                <input
                  className="admin-input"
                  aria-label={`Descripción del campo ${index + 1}`}
                  placeholder="descripción (opcional)"
                  value={field.description}
                  disabled={disabled}
                  onChange={(e) =>
                    setField(index, { description: e.target.value })
                  }
                />
                <IconButton
                  size="small"
                  aria-label={`Quitar el campo ${field.name || index + 1}`}
                  disabled={disabled}
                  onClick={() =>
                    onChange({
                      ...form,
                      fields: form.fields.filter((_, i) => i !== index),
                    })
                  }
                >
                  <Close fontSize="small" />
                </IconButton>
                {field.type === "enum" && (
                  <input
                    className="admin-input admin-pt-options"
                    aria-label={`Opciones del campo ${field.name || index + 1}`}
                    placeholder="opciones separadas por comas: es, en"
                    value={field.options}
                    disabled={disabled}
                    onChange={(e) =>
                      setField(index, { options: e.target.value })
                    }
                  />
                )}
              </div>
            ))}
          </div>
          {error && (
            <p className="admin-msg admin-msg--error" role="alert">
              {error}
            </p>
          )}
          <Button
            size="small"
            disabled={disabled}
            onClick={() =>
              onChange({ ...form, fields: [...form.fields, newField()] })
            }
          >
            + Campo
          </Button>
        </>
      )}
    </div>
  );
};
