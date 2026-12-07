// src/admin/models/modelForm.ts
import type { DataClass } from "../../utils/api/capabilities";
import type { LlmModel, ModelCreate, ModelPatch, Routing } from "../../utils/api/models";

type RoutingType = "list" | "bool" | "str" | "number" | "object";

/** app/providers/registry.py ROUTING_FIELDS, minus data_collection (it has its own switch) */
const ROUTING_FIELDS: Record<string, RoutingType[]> = {
  order: ["list"],
  allow_fallbacks: ["bool"],
  require_parameters: ["bool"],
  zdr: ["bool"],
  enforce_distillable_text: ["bool"],
  only: ["list"],
  ignore: ["list"],
  quantizations: ["list"],
  sort: ["str", "object"],
  preferred_min_throughput: ["number", "object"],
  preferred_max_latency: ["number", "object"],
  max_price: ["object"],
};

const MAX_LIST = 50;

const typeOf = (value: unknown): RoutingType | null => {
  if (Array.isArray(value)) return "list";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "string") return "str";
  if (typeof value === "number" && Number.isFinite(value)) return "number";
  if (value !== null && typeof value === "object") return "object";
  return null;
};

export type ParsedRouting = { ok: true; value: Routing } | { ok: false; error: string };

/** The "Avanzado (JSON)" text, checked like the backend's validate_routing. */
export const parseAdvancedRouting = (text: string): ParsedRouting => {
  if (!text.trim()) return { ok: true, value: {} };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "No es un JSON válido." };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Debe ser un objeto JSON." };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.some(([key]) => key === "data_collection")) {
    return {
      ok: false,
      error: "data_collection se cambia con el interruptor «Permitir proveedores que recogen datos».",
    };
  }
  const unknown = entries.map(([key]) => key).filter((key) => !Object.hasOwn(ROUTING_FIELDS, key)).sort();
  if (unknown.length) return { ok: false, error: `Campos desconocidos: ${unknown.join(", ")}.` };
  for (const [key, field] of entries) {
    const type = typeOf(field);
    if (type === null || !ROUTING_FIELDS[key].includes(type)) return { ok: false, error: `${key}: tipo no válido.` };
    if (type === "list") {
      const list = field as unknown[];
      if (list.length > MAX_LIST || !list.every((item) => typeof item === "string" && item !== "")) {
        return { ok: false, error: `${key}: debe ser una lista de hasta 50 textos no vacíos.` };
      }
    }
  }
  return { ok: true, value: value as Routing };
};

/** The routing without data_collection, as the advanced JSON text ("" when nothing else is set). */
export const advancedRoutingText = (routing: Routing): string => {
  const rest = Object.fromEntries(Object.entries(routing).filter(([key]) => key !== "data_collection"));
  return Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "";
};

export const allowsDataCollection = (routing: Routing) => routing.data_collection === "allow";

/** Backend messages about routing ("routing.zdr: …") belong to the JSON field. */
export const routingErrorField = (message: string): "advancedRouting" | null =>
  message.startsWith("routing") ? "advancedRouting" : null;

export const isOpenAI = (model: Pick<LlmModel, "provider">) => model.provider === "openai";

/** Why the admin can't pick `sensitive` for this model, or null. */
export const sensitiveLock = (model: Pick<LlmModel, "provider" | "max_data_class">, superAdmin: boolean): string | null =>
  !superAdmin && !isOpenAI(model) && model.max_data_class !== "sensitive"
    ? "Solo un super administrador puede permitir datos sensibles en este proveedor."
    : null;

/** Why the admin can't turn data collection on, or null (turning it off is always allowed). */
export const dataCollectionLock = (model: Pick<LlmModel, "routing">, superAdmin: boolean): string | null =>
  !superAdmin && !allowsDataCollection(model.routing)
    ? "Solo un super administrador puede permitir proveedores que recogen datos."
    : null;

export interface ModelForm {
  name: string;
  maxDataClass: DataClass;
  /** Numbers stay as typed text until validated */
  priceIn: string;
  priceOut: string;
  supportsTools: boolean;
  supportsJson: boolean;
  supportsVision: boolean;
  dataCollection: boolean;
  advancedRouting: string;
}

export type ModelFormErrors = Partial<Record<keyof ModelForm, string>>;

export const formFromModel = (model: LlmModel): ModelForm => ({
  name: model.name,
  maxDataClass: model.max_data_class,
  priceIn: model.price_in === null ? "" : String(model.price_in),
  priceOut: model.price_out === null ? "" : String(model.price_out),
  supportsTools: model.supports_tools,
  supportsJson: model.supports_json_schema,
  supportsVision: model.supports_vision,
  dataCollection: allowsDataCollection(model.routing),
  advancedRouting: advancedRoutingText(model.routing),
});

const MAX_PRICE = 10_000;
const PRICE_ERROR = "Entre 0 y 10 000 USD por millón de tokens.";

/** "" → null; a number in [0, 10 000] (comma or dot) → it. */
export const parsePrice = (text: string): { ok: true; value: number | null } | { ok: false; error: string } => {
  const trimmed = text.trim().replace(",", ".");
  if (!trimmed) return { ok: true, value: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > MAX_PRICE) return { ok: false, error: PRICE_ERROR };
  return { ok: true, value };
};

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
};

const sameJson = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export type PatchResult = { ok: true; patch: ModelPatch } | { ok: false; errors: ModelFormErrors };

/** The General tab's PATCH: only what changed, only the fields this provider's models accept. */
export const buildModelPatch = (model: LlmModel, form: ModelForm): PatchResult => {
  const errors: ModelFormErrors = {};
  const patch: ModelPatch = {};

  // Only OpenAI models are renamed here: discovery overwrites OpenRouter names from the provider's list.
  if (isOpenAI(model)) {
    const name = form.name.trim();
    if (name.length > 200) errors.name = "Máximo 200 caracteres.";
    else if (name !== model.name) patch.name = name;
  }

  if (form.maxDataClass !== model.max_data_class) patch.max_data_class = form.maxDataClass;

  if (isOpenAI(model)) {
    const prices = [
      ["priceIn", "price_in", model.price_in],
      ["priceOut", "price_out", model.price_out],
    ] as const;
    for (const [field, key, current] of prices) {
      const parsed = parsePrice(form[field]);
      if (!parsed.ok) errors[field] = parsed.error;
      else if (parsed.value === null) {
        if (current !== null) errors[field] = "No se puede quitar el precio: escribe un valor (0 si es gratis).";
      } else if (parsed.value !== current) patch[key] = parsed.value;
    }
    if (form.supportsTools !== model.supports_tools) patch.supports_tools = form.supportsTools;
    if (form.supportsJson !== model.supports_json_schema) patch.supports_json_schema = form.supportsJson;
    if (form.supportsVision !== model.supports_vision) patch.supports_vision = form.supportsVision;
  } else {
    const advanced = parseAdvancedRouting(form.advancedRouting);
    if (!advanced.ok) errors.advancedRouting = advanced.error;
    else {
      const routing: Routing = { ...advanced.value, data_collection: form.dataCollection ? "allow" : "deny" };
      if (!sameJson(routing, { data_collection: "deny", ...model.routing })) patch.routing = routing;
    }
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, patch };
};

export interface NewModelForm {
  modelId: string;
  name: string;
  priceIn: string;
  priceOut: string;
  supportsTools: boolean;
  supportsJson: boolean;
  supportsVision: boolean;
  contextLength: string;
}

export type NewModelErrors = Partial<Record<keyof NewModelForm, string>>;

export const EMPTY_NEW_MODEL: NewModelForm = {
  modelId: "",
  name: "",
  priceIn: "",
  priceOut: "",
  supportsTools: true,
  supportsJson: true,
  supportsVision: true,
  contextLength: "",
};

/** app/models/llm_models.py ModelCreate.model_id */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const MAX_CONTEXT = 100_000_000;

/** The POST body for an OpenAI model added by hand. */
export const buildModelCreate = (
  form: NewModelForm,
): { ok: true; body: ModelCreate } | { ok: false; errors: NewModelErrors } => {
  const errors: NewModelErrors = {};
  const modelId = form.modelId.trim();
  if (!modelId) errors.modelId = "Obligatorio.";
  else if (modelId.length > 150) errors.modelId = "Máximo 150 caracteres.";
  else if (!MODEL_ID.test(modelId)) errors.modelId = "Solo letras, números y . _ : / - (empieza por letra o número).";

  const name = form.name.trim();
  if (name.length > 200) errors.name = "Máximo 200 caracteres.";

  const priceIn = parsePrice(form.priceIn);
  if (!priceIn.ok) errors.priceIn = priceIn.error;
  const priceOut = parsePrice(form.priceOut);
  if (!priceOut.ok) errors.priceOut = priceOut.error;

  let contextLength: number | null = null;
  if (form.contextLength.trim()) {
    const value = Number(form.contextLength.trim());
    if (!Number.isInteger(value) || value < 1 || value > MAX_CONTEXT) {
      errors.contextLength = "Un número entero entre 1 y 100 000 000.";
    } else contextLength = value;
  }

  if (Object.keys(errors).length || !priceIn.ok || !priceOut.ok) return { ok: false, errors };
  return {
    ok: true,
    body: {
      provider: "openai",
      model_id: modelId,
      name,
      price_in: priceIn.value,
      price_out: priceOut.value,
      supports_tools: form.supportsTools,
      supports_json_schema: form.supportsJson,
      supports_vision: form.supportsVision,
      context_length: contextLength,
    },
  };
};
