// src/admin/prompt-tools/promptToolForm.ts
import type { DataClass } from "../../utils/api/capabilities";
import type {
  JsonSchema,
  PromptTool,
  PromptToolConfigPatch,
  PromptToolCreate,
  PromptToolModel,
  PromptToolPatch,
} from "../../utils/api/promptTools";
import { DATA_CLASSES, DATA_CLASS_LABELS } from "../capabilities/capabilityLabels";
import { fieldErrors, fieldsFromSchema, sameJson, schemaFromFields, type InputField } from "./inputSchema";

export interface PromptToolForm {
  /** Only editable when creating */
  key: string;
  name: string;
  description: string;
  model: string;
  dataClass: DataClass;
  schemaMode: "builder" | "json";
  fields: InputField[];
  /** The input schema as text (JSON mode) */
  schemaJson: string;
  template: string;
  output: "text" | "json";
  outputSchema: string;
  maxInputChars: string;
  maxTokens: string;
  timeoutSeconds: string;
}

export type FormErrorField =
  | "key"
  | "name"
  | "description"
  | "model"
  | "dataClass"
  | "inputSchema"
  | "template"
  | "outputSchema"
  | "maxInputChars"
  | "maxTokens"
  | "timeoutSeconds";

export type FormErrors = Partial<Record<FormErrorField, string>>;

type LimitField = "maxInputChars" | "maxTokens" | "timeoutSeconds";

/** app/capabilities/prompt_tools.py PromptToolConfig */
export const LIMITS: Record<LimitField, { min: number; max: number; default: number; label: string }> = {
  maxInputChars: { min: 100, max: 200_000, default: 20_000, label: "Entrada máx. (caracteres)" },
  maxTokens: { min: 16, max: 16_000, default: 1_000, label: "Tokens de salida" },
  timeoutSeconds: { min: 5, max: 300, default: 60, label: "Timeout (s)" },
};

const KEY = /^[a-z][a-z0-9_]{1,62}$/; // app/capabilities/catalog.py KEY_PATTERN
const MAX_TEMPLATE = 20_000;
const MAX_SCHEMA = 20_000; // app/capabilities/configs.py MAX_SCHEMA_CHARS

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export const newForm = (): PromptToolForm => ({
  key: "",
  name: "",
  description: "",
  model: "",
  dataClass: "internal",
  schemaMode: "builder",
  fields: [{ name: "text", type: "string", required: true, description: "", options: "" }],
  schemaJson: "",
  template: "{{ text }}",
  output: "text",
  outputSchema: "",
  maxInputChars: String(LIMITS.maxInputChars.default),
  maxTokens: String(LIMITS.maxTokens.default),
  timeoutSeconds: String(LIMITS.timeoutSeconds.default),
});

export const formFromTool = (tool: PromptTool): PromptToolForm => {
  const fields = fieldsFromSchema(tool.input_schema);
  const output = tool.config.output_schema;
  return {
    key: tool.key,
    name: tool.name,
    description: tool.description,
    model: tool.config.model,
    dataClass: tool.data_class,
    schemaMode: fields ? "builder" : "json",
    fields: fields ?? [],
    schemaJson: pretty(tool.input_schema ?? { type: "object", properties: {} }),
    template: tool.config.template,
    output: output ? "json" : "text",
    outputSchema: output ? pretty(output) : "",
    maxInputChars: String(tool.config.max_input_chars),
    maxTokens: String(tool.config.max_tokens),
    timeoutSeconds: String(tool.config.timeout_seconds),
  };
};

type ParsedObject = { ok: true; value: JsonSchema } | { ok: false; error: string };

/** A JSON Schema typed by hand: valid JSON, an object schema, within the backend's size */
const parseObjectSchema = (text: string, label: string): ParsedObject => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: `${label}: no es un JSON válido.` };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value) || (value as JsonSchema).type !== "object") {
    return { ok: false, error: `${label}: debe describir un objeto ("type": "object").` };
  }
  if (JSON.stringify(value).length > MAX_SCHEMA) return { ok: false, error: `${label}: máximo ${MAX_SCHEMA} caracteres de JSON.` };
  return { ok: true, value: value as JsonSchema };
};

export const toJsonMode = (form: PromptToolForm): PromptToolForm => ({
  ...form,
  schemaMode: "json",
  schemaJson: pretty(schemaFromFields(form.fields)),
});

export const toBuilderMode = (form: PromptToolForm): { ok: true; form: PromptToolForm } | { ok: false; error: string } => {
  const parsed = parseObjectSchema(form.schemaJson, "Esquema de entradas");
  if (!parsed.ok) return parsed;
  const fields = fieldsFromSchema(parsed.value);
  if (!fields) return { ok: false, error: "Este esquema usa opciones que el constructor no muestra: sigue en modo JSON." };
  return { ok: true, form: { ...form, schemaMode: "builder", fields } };
};

/** The input names, for the template's chips ([] while the JSON is invalid) */
export const inputNames = (form: PromptToolForm): string[] => {
  if (form.schemaMode === "builder") return form.fields.map((field) => field.name.trim()).filter(Boolean);
  const parsed = parseObjectSchema(form.schemaJson, "");
  const properties = parsed.ok ? parsed.value.properties : null;
  return properties && typeof properties === "object" && !Array.isArray(properties) ? Object.keys(properties) : [];
};

const JINJA_NAMES = new Set(["loop", "range", "true", "false", "none", "True", "False", "None", "namespace", "dict", "super", "self", "varargs", "kwargs"]);
const PRINTED = /\{\{-?\s*([A-Za-z_][A-Za-z0-9_]*)/g;
const LOCALS = /\{%-?\s*(?:for\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*,\s*([A-Za-z_][A-Za-z0-9_]*))?\s+in\s+([A-Za-z_][A-Za-z0-9_]*)?|set\s+([A-Za-z_][A-Za-z0-9_]*))/g;

/** Names the template reads that are not inputs (a hint only: a simple scan, not a Jinja parser) */
export const unknownVariables = (template: string, inputs: string[]): string[] => {
  const known = new Set([...inputs, ...JINJA_NAMES]);
  const used = new Set<string>();
  for (const match of template.matchAll(LOCALS)) {
    if (match[1]) known.add(match[1]);
    if (match[2]) known.add(match[2]);
    if (match[3]) used.add(match[3]);
    if (match[4]) known.add(match[4]);
  }
  for (const match of template.matchAll(PRINTED)) used.add(match[1]);
  return [...used].filter((name) => !known.has(name)).sort();
};

const rank = (dataClass: DataClass) => DATA_CLASSES.indexOf(dataClass);

/** The data classes a tool on this model may have (all of them when the model is unknown) */
export const allowedDataClasses = (model: PromptToolModel | undefined): DataClass[] =>
  model ? DATA_CLASSES.filter((dataClass) => rank(dataClass) <= rank(model.max_data_class)) : DATA_CLASSES;

/** The data class lowered to the model's maximum when it doesn't fit */
export const fitDataClass = (dataClass: DataClass, model: PromptToolModel | undefined): DataClass =>
  model && rank(dataClass) > rank(model.max_data_class) ? model.max_data_class : dataClass;

/** What the chosen model can't take (checked again by the backend) */
export const modelErrors = (model: PromptToolModel | undefined, dataClass: DataClass, output: "text" | "json"): FormErrors => {
  const errors: FormErrors = {};
  if (!model) return errors;
  if (rank(dataClass) > rank(model.max_data_class)) {
    errors.dataClass = `Este modelo solo admite datos hasta «${DATA_CLASS_LABELS[model.max_data_class]}».`;
  }
  if (output === "json" && !model.supports_json_schema) {
    errors.outputSchema = "Este modelo no admite respuestas con esquema JSON: usa salida de texto u otro modelo.";
  }
  return errors;
};

interface Values {
  key: string;
  name: string;
  description: string;
  model: string;
  dataClass: DataClass;
  inputSchema: JsonSchema;
  template: string;
  outputSchema: JsonSchema | null;
  maxInputChars: number;
  maxTokens: number;
  timeoutSeconds: number;
}

export type Built<T> = { ok: true; value: T } | { ok: false; errors: FormErrors };

const validate = (form: PromptToolForm, creating: boolean): Built<Values> => {
  const errors: FormErrors = {};
  const name = form.name.trim();
  const description = form.description.trim();
  const model = form.model.trim();
  if (creating && !KEY.test(form.key)) errors.key = "Minúsculas, números y _, empezando por letra (2–63 caracteres).";
  if (!name) errors.name = "Escribe un nombre.";
  else if (name.length > 100) errors.name = "Máximo 100 caracteres.";
  if (description.length > 2000) errors.description = "Máximo 2000 caracteres.";
  if (!model) errors.model = "Elige un modelo.";
  else if (model.length > 220) errors.model = "Máximo 220 caracteres.";

  let inputSchema: JsonSchema = {};
  if (form.schemaMode === "builder") {
    const problem = fieldErrors(form.fields);
    if (problem) errors.inputSchema = problem;
    else inputSchema = schemaFromFields(form.fields);
  } else {
    const parsed = parseObjectSchema(form.schemaJson, "Esquema de entradas");
    if (parsed.ok) inputSchema = parsed.value;
    else errors.inputSchema = parsed.error;
  }

  if (!form.template.trim()) errors.template = "Escribe la plantilla.";
  else if (form.template.length > MAX_TEMPLATE) errors.template = "Máximo 20 000 caracteres.";

  let outputSchema: JsonSchema | null = null;
  if (form.output === "json") {
    const parsed = parseObjectSchema(form.outputSchema, "Esquema de salida");
    if (parsed.ok) outputSchema = parsed.value;
    else errors.outputSchema = parsed.error;
  }

  const limits = {} as Record<LimitField, number>;
  for (const field of Object.keys(LIMITS) as LimitField[]) {
    const { min, max } = LIMITS[field];
    const text = form[field].trim();
    const value = Number(text);
    if (text === "" || !Number.isInteger(value) || value < min || value > max) errors[field] = `Un número entero entre ${min} y ${max}.`;
    else limits[field] = value;
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: { key: form.key, name, description, model, dataClass: form.dataClass, inputSchema, template: form.template, outputSchema, ...limits },
  };
};

export const buildCreate = (form: PromptToolForm): Built<PromptToolCreate> => {
  const built = validate(form, true);
  if (!built.ok) return built;
  const v = built.value;
  return {
    ok: true,
    value: {
      key: v.key,
      name: v.name,
      description: v.description,
      data_class: v.dataClass,
      config: {
        model: v.model,
        template: v.template,
        ...(v.outputSchema ? { output_schema: v.outputSchema } : {}),
        max_input_chars: v.maxInputChars,
        max_tokens: v.maxTokens,
        timeout_seconds: v.timeoutSeconds,
      },
      input_schema: v.inputSchema,
    },
  };
};

/** Only what changed. config holds only its changed keys; output_schema null removes it. */
export const buildPatch = (tool: PromptTool, form: PromptToolForm): Built<PromptToolPatch> => {
  const built = validate(form, false);
  if (!built.ok) return built;
  const v = built.value;
  const patch: PromptToolPatch = {};
  if (v.name !== tool.name.trim()) patch.name = v.name;
  if (v.description !== tool.description.trim()) patch.description = v.description;
  if (v.dataClass !== tool.data_class) patch.data_class = v.dataClass;
  const config: PromptToolConfigPatch = {};
  const current = tool.config;
  if (v.model !== current.model) config.model = v.model;
  if (v.template !== current.template) config.template = v.template;
  if (v.outputSchema === null && current.output_schema) config.output_schema = null;
  if (v.outputSchema !== null && !sameJson(v.outputSchema, current.output_schema)) config.output_schema = v.outputSchema;
  if (v.maxInputChars !== current.max_input_chars) config.max_input_chars = v.maxInputChars;
  if (v.maxTokens !== current.max_tokens) config.max_tokens = v.maxTokens;
  if (v.timeoutSeconds !== current.timeout_seconds) config.timeout_seconds = v.timeoutSeconds;
  if (Object.keys(config).length) patch.config = config;
  if (!sameJson(v.inputSchema, tool.input_schema ?? schemaFromFields([]))) patch.input_schema = v.inputSchema;
  return { ok: true, value: patch };
};

/** Unsaved changes: a new form that isn't the empty one, or a form whose PATCH isn't empty (or is invalid) */
export const isDirty = (tool: PromptTool | null, form: PromptToolForm): boolean => {
  if (tool === null) return JSON.stringify(form) !== JSON.stringify(newForm());
  const built = buildPatch(tool, form);
  return !built.ok || Object.keys(built.value).length > 0;
};

/** The form field a backend message is about, or null (shown above the form) */
export const errorField = (message: string): FormErrorField | null => {
  if (message.includes("solo puede recibir datos")) return "dataClass";
  if (message.includes("esquema JSON")) return "outputSchema";
  if (message.startsWith("El modelo") || message.startsWith("config.model") || message.startsWith("config: model")) return "model";
  if (message.startsWith("La plantilla") || /\btemplate\b/.test(message)) return "template";
  if (message.includes("output_schema")) return "outputSchema";
  if (message.includes("arg_schema") || message.includes("input_schema")) return "inputSchema";
  if (message.includes("max_input_chars")) return "maxInputChars";
  if (message.includes("max_tokens")) return "maxTokens";
  if (message.includes("timeout_seconds")) return "timeoutSeconds";
  if (message.includes("esa clave") || message.startsWith("key")) return "key";
  if (message.startsWith("name")) return "name";
  if (message.startsWith("description")) return "description";
  return null;
};
