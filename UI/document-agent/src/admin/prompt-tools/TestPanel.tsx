// src/admin/prompt-tools/TestPanel.tsx
import { Button } from "@mui/material";
import { useId, useState } from "react";
import type { DataClass } from "../../utils/api/capabilities";
import {
  testPromptTool,
  type PromptTool,
  type TestResult,
} from "../../utils/api/promptTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import {
  DATA_CLASSES,
  DATA_CLASS_LABELS,
} from "../capabilities/capabilityLabels";
import { JsonField } from "../components/JsonField";
import { StatusBadge } from "../components/StatusBadge";
import { formatCost, formatTokens } from "../models/modelLabels";
import {
  argsFromValues,
  emptyTestValues,
  fieldsFromSchema,
  parseArgsJson,
  splitOptions,
  type TestValues,
} from "./inputSchema";
import { testErrorLabel } from "./promptToolLabels";

interface TestPanelProps {
  /** null: the tool doesn't exist yet */
  tool: PromptTool | null;
  /** The editor has unsaved changes: the test runs the saved version */
  dirty: boolean;
  /** After each run (the tool's last_test changed) */
  onTested: () => void;
}

/** Spec §2.2. The parent mounts it with key={`${id}:${version}`} so a new version starts empty. */
export const TestPanel = ({ tool, dirty, onTested }: TestPanelProps) => {
  const { token } = useAdmin();
  const base = useId();
  const fields = tool ? fieldsFromSchema(tool.input_schema) : [];
  const [values, setValues] = useState<TestValues>(() =>
    emptyTestValues(fields ?? []),
  );
  const [argsJson, setArgsJson] = useState("{}");
  const [sample, setSample] = useState<DataClass | "">("");
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!tool) {
    return (
      <aside className="admin-pt-test">
        <h3>Probar</h3>
        <p className="admin-muted">Crea la herramienta para probarla.</p>
      </aside>
    );
  }

  const run = async () => {
    if (!sample) return;
    const built = fields
      ? argsFromValues(fields, values)
      : parseArgsJson(argsJson);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const { data } = await testPromptTool(token, tool.id, {
        args: built.args,
        data_class: sample,
      });
      setResult(data);
      onTested();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const aboveTool =
    sample !== "" &&
    DATA_CLASSES.indexOf(sample) > DATA_CLASSES.indexOf(tool.data_class);

  return (
    <aside className="admin-pt-test">
      <h3>Probar</h3>
      {fields ? (
        fields.map((field) => {
          const id = `${base}-${field.name}`;
          const hintId = `${id}-hint`;
          const describedBy = field.description ? hintId : undefined;
          const label = `${field.name}${field.required ? " *" : ""}`;
          if (field.type === "boolean") {
            return (
              <div key={field.name} className="admin-check">
                <input
                  id={id}
                  type="checkbox"
                  aria-required={field.required}
                  aria-describedby={describedBy}
                  checked={values[field.name] === true}
                  onChange={(e) =>
                    setValues({ ...values, [field.name]: e.target.checked })
                  }
                />
                <label htmlFor={id}>{label}</label>
              </div>
            );
          }
          const value =
            typeof values[field.name] === "string"
              ? (values[field.name] as string)
              : "";
          const set = (next: string) =>
            setValues({ ...values, [field.name]: next });
          return (
            <div key={field.name} className="admin-field">
              <label htmlFor={id}>{label}</label>
              {field.type === "enum" ? (
                <select
                  id={id}
                  className="admin-input"
                  aria-required={field.required}
                  aria-describedby={describedBy}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                >
                  <option value="">—</option>
                  {splitOptions(field.options).map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : field.type === "string" ? (
                <textarea
                  id={id}
                  className="admin-input"
                  aria-required={field.required}
                  aria-describedby={describedBy}
                  rows={3}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              ) : (
                <input
                  id={id}
                  className="admin-input"
                  aria-required={field.required}
                  aria-describedby={describedBy}
                  inputMode="text"
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              )}
              {field.description && (
                <span id={hintId} className="admin-field-hint">
                  {field.description}
                </span>
              )}
            </div>
          );
        })
      ) : (
        <JsonField
          label="Argumentos (JSON)"
          value={argsJson}
          onChange={setArgsJson}
          rows={6}
        />
      )}
      <div className="admin-field">
        <label htmlFor={`${base}-sample`}>Datos de la muestra</label>
        <select
          id={`${base}-sample`}
          className="admin-input"
          value={sample}
          aria-describedby={`${base}-sample-msg`}
          onChange={(e) => setSample(e.target.value as DataClass | "")}
        >
          <option value="">Elige…</option>
          {DATA_CLASSES.map((dataClass) => (
            <option key={dataClass} value={dataClass}>
              {DATA_CLASS_LABELS[dataClass]}
            </option>
          ))}
        </select>
        <span id={`${base}-sample-msg`} className="admin-field-hint">
          {aboveTool
            ? `La herramienta solo acepta datos hasta «${DATA_CLASS_LABELS[tool.data_class]}»: la prueba será rechazada.`
            : "El tipo de dato más restringido que contiene la muestra."}
        </span>
      </div>
      <p className="admin-field-hint">
        La prueba usa tu permiso y tu presupuesto sobre el modelo.
      </p>
      <Button
        variant="contained"
        size="small"
        onClick={() => void run()}
        disabled={busy || dirty || !sample}
      >
        {busy
          ? "Ejecutando…"
          : dirty
            ? "Guarda antes de probar"
            : "▶ Ejecutar prueba"}
      </Button>
      {error && (
        <p className="admin-msg admin-msg--error" role="alert">
          {error}
        </p>
      )}
      <div role="status" aria-live="polite">
        {result && (
          <div className="admin-pt-section">
            <p className="admin-pt-head">
              <StatusBadge tone={result.ok ? "ok" : "error"}>
                {result.ok ? "✔ ok" : "✖ error"}
              </StatusBadge>
              <span>{(result.duration_ms / 1000).toFixed(1)} s</span>
              <span>
                {formatTokens(result.tokens_in)} /{" "}
                {formatTokens(result.tokens_out)} tokens
              </span>
              {result.cost_usd !== null && (
                <span>{formatCost(result.cost_usd)}</span>
              )}
              {result.model && <code>{result.model}</code>}
            </p>
            {result.error ? (
              <div className="admin-msg admin-msg--error">
                <strong>{testErrorLabel(result.error.code)}</strong>:{" "}
                {result.error.message}
                {result.error.detail && (
                  <div className="admin-field-hint">{result.error.detail}</div>
                )}
              </div>
            ) : (
              <pre className="admin-pt-output">
                {typeof result.output === "string"
                  ? result.output
                  : JSON.stringify(result.output, null, 2)}
              </pre>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
