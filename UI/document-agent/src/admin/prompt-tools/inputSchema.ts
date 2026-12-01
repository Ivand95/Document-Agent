// src/admin/prompt-tools/inputSchema.ts
import type { JsonSchema } from "../../utils/api/promptTools";

export type FieldType = "string" | "number" | "integer" | "boolean" | "enum";

/** One row of the input builder. `options`: the enum values, comma separated (only for "enum"). */
export interface InputField {
  name: string;
  type: FieldType;
  required: boolean;
  description: string;
  options: string;
}

export const FIELD_TYPES: { id: FieldType; label: string }[] = [
  { id: "string", label: "Texto" },
  { id: "number", label: "Número" },
  { id: "integer", label: "Entero" },
  { id: "boolean", label: "Sí / no" },
  { id: "enum", label: "Lista de opciones" },
];

/** Names are used as Jinja variables: {{ name }} */
export const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ROOT_KEYS = new Set(["type", "properties", "required", "additionalProperties"]);
const FIELD_KEYS = new Set(["type", "description", "enum"]);
const PLAIN_TYPES = new Set(["string", "number", "integer", "boolean"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const splitOptions = (options: string) =>
  options
    .split(",")
    .map((option) => option.trim())
    .filter(Boolean);

export const newField = (): InputField => ({ name: "", type: "string", required: false, description: "", options: "" });

export const schemaFromFields = (fields: InputField[]): JsonSchema => {
  const properties: Record<string, JsonSchema> = {};
  for (const field of fields) {
    const property: JsonSchema = { type: field.type === "enum" ? "string" : field.type };
    if (field.description.trim()) property.description = field.description.trim();
    if (field.type === "enum") property.enum = splitOptions(field.options);
    properties[field.name.trim()] = property;
  }
  const required = fields.filter((field) => field.required).map((field) => field.name.trim());
  return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
};

/** The builder rows of a schema, or null when the builder can't show it (the editor stays in JSON mode). */
export const fieldsFromSchema = (schema: JsonSchema | null): InputField[] | null => {
  if (schema === null) return [];
  if (schema.type !== "object" || schema.additionalProperties !== false) return null;
  if (Object.keys(schema).some((key) => !ROOT_KEYS.has(key))) return null;
  const properties = schema.properties;
  const required = schema.required ?? [];
  if (!isObject(properties) || !Array.isArray(required)) return null;
  if (schema.required !== undefined && required.length === 0) return null;
  if (new Set(required).size !== required.length) return null;
  if (!required.every((name) => typeof name === "string" && Object.hasOwn(properties, name))) return null;
  const fields: InputField[] = [];
  for (const [name, property] of Object.entries(properties)) {
    if (!FIELD_NAME.test(name) || !isObject(property)) return null;
    if (Object.keys(property).some((key) => !FIELD_KEYS.has(key))) return null;
    if (typeof property.type !== "string" || !PLAIN_TYPES.has(property.type)) return null;
    if (property.description !== undefined) {
      if (typeof property.description !== "string") return null;
      if (property.description === "" || property.description.trim() !== property.description) return null;
    }
    let type = property.type as FieldType;
    let options = "";
    if (property.enum !== undefined) {
      const values = property.enum;
      if (type !== "string" || !Array.isArray(values) || values.length === 0) return null;
      if (!values.every((value) => typeof value === "string" && value.trim() === value && value !== "" && !value.includes(","))) {
        return null;
      }
      type = "enum";
      options = values.join(", ");
    }
    fields.push({ name, type, required: required.includes(name), description: (property.description as string | undefined) ?? "", options });
  }
  return fields;
};

/** The first problem with the rows, or null */
export const fieldErrors = (fields: InputField[]): string | null => {
  const seen = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const name = field.name.trim();
    if (!name) return `Campo ${index + 1}: falta el nombre.`;
    if (!FIELD_NAME.test(name)) return `«${name}» no es un nombre válido: letras, números y _, sin empezar por número.`;
    if (seen.has(name)) return `«${name}» está repetido.`;
    seen.add(name);
    if (field.type === "enum" && splitOptions(field.options).length === 0) return `«${name}»: añade al menos una opción.`;
  }
  return null;
};

const canonical = (value: unknown, key?: string): unknown => {
  if (Array.isArray(value)) {
    // `required` is a set: jsonb keeps its order but reorders properties
    if (key === "required" && value.every((item) => typeof item === "string")) return [...value].sort();
    return value.map((item) => canonical(item));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k], k)]),
    );
  }
  return value;
};

/** Equal as JSON, ignoring key order (Postgres jsonb doesn't keep it) */
export const sameJson = (a: unknown, b: unknown) =>
  a !== undefined && b !== undefined && JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** What the test form holds per field: text for strings, numbers and options; a flag for yes/no */
export type TestValues = Record<string, string | boolean>;

export const emptyTestValues = (fields: InputField[]): TestValues =>
  Object.fromEntries(fields.map((field) => [field.name, field.type === "boolean" ? false : ""]));

export type BuiltArgs = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

export const argsFromValues = (fields: InputField[], values: TestValues): BuiltArgs => {
  const args: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (field.type === "boolean") {
      args[field.name] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value : "";
    if (text.trim() === "") {
      if (field.required) return { ok: false, error: `«${field.name}» es obligatorio.` };
      continue;
    }
    if (field.type === "number" || field.type === "integer") {
      const number = Number(text.trim());
      if (!Number.isFinite(number)) return { ok: false, error: `«${field.name}» debe ser un número.` };
      if (field.type === "integer" && !Number.isInteger(number)) {
        return { ok: false, error: `«${field.name}» debe ser un número entero.` };
      }
      args[field.name] = number;
    } else {
      args[field.name] = text;
    }
  }
  return { ok: true, args };
};

/** The test arguments typed as JSON (when the schema is in JSON mode) */
export const parseArgsJson = (text: string): BuiltArgs => {
  if (!text.trim()) return { ok: true, args: {} };
  try {
    const value: unknown = JSON.parse(text);
    if (isObject(value)) return { ok: true, args: value };
  } catch {
    // falls through
  }
  return { ok: false, error: "Los argumentos deben ser un objeto JSON." };
};
