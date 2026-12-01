// src/admin/prompt-tools/PromptToolEditor.tsx
import { Button } from "@mui/material";
import { cloneElement, isValidElement, useId, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { DataClass } from "../../utils/api/capabilities";
import { createPromptTool, updatePromptTool, type PromptTool } from "../../utils/api/promptTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useAdmin } from "../adminContext";
import { DATA_CLASSES, DATA_CLASS_LABELS } from "../capabilities/capabilityLabels";
import { JsonField } from "../components/JsonField";
import { StatusBadge } from "../components/StatusBadge";
import { InputSchemaField } from "./InputSchemaField";
import {
  LIMITS,
  allowedDataClasses,
  buildCreate,
  buildPatch,
  errorField,
  fitDataClass,
  formFromTool,
  inputNames,
  isDirty,
  modelErrors,
  unknownVariables,
  type FormErrorField,
  type FormErrors,
  type PromptToolForm,
} from "./promptToolForm";
import { TestPanel } from "./TestPanel";
import { usePromptToolModels } from "./usePromptTools";

interface PromptToolEditorProps {
  /** null: creating */
  tool: PromptTool | null;
  form: PromptToolForm;
  setForm: (form: PromptToolForm) => void;
  /** After a save: the parent stores the tool and resets the form from it */
  onSaved: (tool: PromptTool) => void;
  /** After a test run: the parent reloads the tool */
  onTested: () => void;
}

const CONTENT_LOCKED = "Desactívala para cambiar su contenido (plantilla, esquemas, modelo, datos o límites).";

/** Spec §2: build on the left, test on the right */
export const PromptToolEditor = ({ tool, form, setForm, onSaved, onTested }: PromptToolEditorProps) => {
  const { token } = useAdmin();
  const navigate = useNavigate();
  const base = useId();
  const models = usePromptToolModels();
  const [errors, setErrors] = useState<FormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const template = useRef<HTMLTextAreaElement>(null);

  const creating = tool === null;
  const locked = !!tool?.enabled;
  const contentDisabled = busy || locked;
  const dirty = isDirty(tool, form);
  // A failed model list still lets the admin type the ref
  const options = models.data ?? (models.error ? { kind: "text" as const } : null);
  const list = options?.kind === "list" ? options.models : null;
  const modelInfo = list?.find((model) => model.ref === form.model);
  const fit = modelErrors(modelInfo, form.dataClass, form.output);
  const shownErrors: FormErrors = { ...(locked ? {} : fit), ...errors };
  const missing = unknownVariables(form.template, inputNames(form));

  const change = (patch: Partial<PromptToolForm>) => {
    setForm({ ...form, ...patch });
    setNotice(null);
    setErrors({});
  };

  const chooseModel = (ref: string) => {
    const info = list?.find((model) => model.ref === ref);
    const dataClass = fitDataClass(form.dataClass, info);
    setForm({ ...form, model: ref, dataClass });
    setErrors({});
    setNotice(dataClass !== form.dataClass ? `La clase de datos bajó a «${DATA_CLASS_LABELS[dataClass]}»: es el máximo de este modelo.` : null);
  };

  const insertVariable = (name: string) => {
    const area = template.current;
    const text = `{{ ${name} }}`;
    const start = area?.selectionStart ?? form.template.length;
    const end = area?.selectionEnd ?? form.template.length;
    change({ template: form.template.slice(0, start) + text + form.template.slice(end) });
  };

  const showError = (message: string) => {
    const field = errorField(message);
    if (field) setErrors({ [field]: message });
    else setError(message);
  };

  const save = async () => {
    setError(null);
    setNotice(null);
    if (creating) {
      if (Object.keys(fit).length) return;
      const built = buildCreate(form);
      if (!built.ok) {
        setErrors(built.errors);
        return;
      }
      setErrors({});
      setBusy(true);
      try {
        const { data } = await createPromptTool(token, built.value);
        navigate(`/admin/prompt-tools/${data.id}`, { replace: true });
      } catch (e) {
        showError(apiErrorMessage(e));
        setBusy(false);
      }
      return;
    }
    const built = buildPatch(tool, form);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    if (Object.keys(built.value).length === 0) return;
    const touchesContent = !!(built.value.config || built.value.data_class || built.value.input_schema);
    if (touchesContent && Object.keys(fit).length) return;
    setBusy(true);
    try {
      const { data } = await updatePromptTool(token, tool.id, built.value);
      onSaved(data);
      setNotice(data.version !== tool.version ? `Nueva versión v${data.version}: pruébala antes de activarla.` : "Guardado.");
    } catch (e) {
      showError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    if (!tool) return;
    setForm(formFromTool(tool));
    setErrors({});
    setError(null);
    setNotice(null);
  };

  const field = (name: FormErrorField, label: string, input: ReactNode, hint?: string) => (
    <div className="admin-field">
      <label htmlFor={`${base}-${name}`}>{label}</label>
      {isValidElement<{ "aria-describedby"?: string }>(input) && (shownErrors[name] || hint)
        ? cloneElement(input, { "aria-describedby": `${base}-${name}-msg` })
        : input}
      {(shownErrors[name] || hint) && (
        <span id={`${base}-${name}-msg`} className={shownErrors[name] ? "admin-msg admin-msg--error" : "admin-field-hint"}>
          {shownErrors[name] ?? hint}
        </span>
      )}
    </div>
  );

  const inputProps = (name: FormErrorField, disabled: boolean) => ({
    id: `${base}-${name}`,
    className: "admin-input",
    disabled,
    "aria-invalid": !!shownErrors[name],
  });

  const modelInput =
    options === null ? (
      <input {...inputProps("model", true)} value={form.model} readOnly placeholder="Cargando modelos…" />
    ) : list ? (
      <select {...inputProps("model", contentDisabled)} value={form.model} onChange={(e) => chooseModel(e.target.value)}>
        <option value="" disabled>
          Elige un modelo
        </option>
        {form.model && !modelInfo && <option value={form.model}>{form.model} (no disponible)</option>}
        {list.map((model) => (
          <option key={model.ref} value={model.ref}>
            {model.name} · {model.ref}
          </option>
        ))}
      </select>
    ) : (
      <input
        {...inputProps("model", contentDisabled)}
        value={form.model}
        placeholder="proveedor:modelo"
        onChange={(e) => change({ model: e.target.value })}
      />
    );

  return (
    <section className="admin-card">
      <div className="admin-pt-columns">
        <div className="admin-pt-build">
          {locked && <p className="admin-msg admin-msg--warn">{CONTENT_LOCKED}</p>}

          <div className="admin-pt-section">
            <h3>General</h3>
            {creating
              ? field(
                  "key",
                  "Clave",
                  <input {...inputProps("key", busy)} value={form.key} maxLength={63} onChange={(e) => change({ key: e.target.value })} />,
                  "Identificador fijo: minúsculas, números y _. No se puede cambiar después.",
                )
              : null}
            {field(
              "name",
              "Nombre",
              <input {...inputProps("name", busy)} value={form.name} maxLength={100} onChange={(e) => change({ name: e.target.value })} />,
            )}
            {field(
              "description",
              "Descripción",
              <textarea
                {...inputProps("description", busy)}
                rows={2}
                value={form.description}
                maxLength={2000}
                onChange={(e) => change({ description: e.target.value })}
              />,
              "La lee el agente para decidir cuándo usarla.",
            )}
          </div>

          <div className="admin-pt-section">
            <h3>Modelo y datos</h3>
            <div className="admin-pt-row">
              {field(
                "model",
                "Modelo",
                modelInput,
                options?.kind === "text" ? "Escribe la referencia del modelo; se comprueba al guardar." : undefined,
              )}
              {field(
                "dataClass",
                "Clase de datos",
                <select
                  {...inputProps("dataClass", contentDisabled)}
                  value={form.dataClass}
                  onChange={(e) => change({ dataClass: e.target.value as DataClass })}
                >
                  {DATA_CLASSES.map((dataClass) => (
                    <option key={dataClass} value={dataClass} disabled={!allowedDataClasses(modelInfo).includes(dataClass)}>
                      {DATA_CLASS_LABELS[dataClass]}
                    </option>
                  ))}
                </select>,
                "Lo más restringido que puede recibir y devolver.",
              )}
            </div>
          </div>

          <InputSchemaField
            form={form}
            onChange={(next) => {
              setForm(next);
              setErrors({});
              setNotice(null);
            }}
            disabled={contentDisabled}
            error={shownErrors.inputSchema ?? null}
          />

          <div className="admin-pt-section">
            {field(
              "template",
              "Plantilla (Jinja2)",
              <textarea
                {...inputProps("template", contentDisabled)}
                ref={template}
                className="admin-input admin-pt-template"
                spellCheck={false}
                value={form.template}
                onChange={(e) => change({ template: e.target.value })}
              />,
              missing.length ? `No son entradas: ${missing.join(", ")}.` : "Cada valor que imprime se marca como dato, no como instrucción.",
            )}
            <div className="admin-pt-chips" role="group" aria-label="Variables disponibles">
              {inputNames(form).map((name) => (
                <Button key={name} size="small" variant="outlined" disabled={contentDisabled} onClick={() => insertVariable(name)}>
                  {`{{ ${name} }}`}
                </Button>
              ))}
            </div>
          </div>

          <div className="admin-pt-section">
            <h3>Salida</h3>
            <div className="admin-pt-radio" role="radiogroup" aria-label="Tipo de salida">
              <label>
                <input
                  type="radio"
                  name={`${base}-output`}
                  checked={form.output === "text"}
                  disabled={contentDisabled}
                  onChange={() => change({ output: "text" })}
                />{" "}
                Texto
              </label>
              <label>
                <input
                  type="radio"
                  name={`${base}-output`}
                  checked={form.output === "json"}
                  disabled={contentDisabled}
                  onChange={() => change({ output: "json", outputSchema: form.outputSchema || '{\n  "type": "object",\n  "properties": {}\n}' })}
                />{" "}
                JSON con esquema
              </label>
              {tool?.config.output_schema && form.output === "json" && tool.strict_output && (
                <StatusBadge tone="ok">Respuesta estricta</StatusBadge>
              )}
            </div>
            {form.output === "json" && (
              <JsonField
                label="Esquema de salida (output_schema)"
                value={form.outputSchema}
                onChange={(outputSchema) => change({ outputSchema })}
                error={shownErrors.outputSchema ?? null}
                hint={
                  tool?.config.output_schema && !tool.strict_output
                    ? "El modelo no podrá forzar este esquema exacto (todas las propiedades obligatorias y additionalProperties: false); la respuesta se valida después."
                    : "La respuesta se valida contra este esquema."
                }
                disabled={contentDisabled}
              />
            )}
            {form.output === "text" && shownErrors.outputSchema && <p className="admin-msg admin-msg--error">{shownErrors.outputSchema}</p>}
          </div>

          <div className="admin-pt-section">
            <h3>Límites</h3>
            <div className="admin-pt-row">
              {(Object.keys(LIMITS) as (keyof typeof LIMITS)[]).map((name) => (
                <div key={name}>
                  {field(
                    name,
                    LIMITS[name].label,
                    <input
                      {...inputProps(name, contentDisabled)}
                      inputMode="numeric"
                      value={form[name]}
                      onChange={(e) => change({ [name]: e.target.value })}
                    />,
                    `${LIMITS[name].min}–${LIMITS[name].max}`,
                  )}
                </div>
              ))}
            </div>
          </div>

          {error && (
            <p className="admin-msg admin-msg--error" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="admin-msg admin-msg--ok" role="status">
              {notice}
            </p>
          )}
          <div className="admin-actions">
            {!creating && (
              <Button size="small" onClick={discard} disabled={busy || !dirty}>
                Descartar cambios
              </Button>
            )}
            <Button variant="contained" size="small" onClick={() => void save()} disabled={busy || (!creating && !dirty)}>
              {busy ? "Guardando…" : creating ? "Crear" : "Guardar"}
            </Button>
          </div>
        </div>

        <TestPanel key={tool ? `${tool.id}:${tool.version}` : "new"} tool={tool} dirty={dirty} onTested={onTested} />
      </div>
    </section>
  );
};
