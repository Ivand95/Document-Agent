// src/admin/models/modelForm.test.ts
import { describe, expect, it } from "vitest";
import type { LlmModel } from "../../utils/api/models";
import {
  EMPTY_NEW_MODEL,
  advancedRoutingText,
  buildModelCreate,
  buildModelPatch,
  dataCollectionLock,
  formFromModel,
  parseAdvancedRouting,
  routingErrorField,
  sensitiveLock,
} from "./modelForm";

const model = (overrides: Partial<LlmModel> = {}): LlmModel => ({
  id: "m1",
  provider: "openai",
  provider_id: "p1",
  ref: "openai:gpt-4.1-mini",
  model_id: "gpt-4.1-mini",
  name: "GPT-4.1 mini",
  enabled: true,
  available: true,
  supports_tools: true,
  supports_json_schema: true,
  supports_vision: true,
  context_length: 128000,
  max_data_class: "sensitive",
  routing: {},
  price_in: 0.4,
  price_out: 1.6,
  discovered_at: null,
  created_at: "2026-11-20T10:00:00Z",
  created_by: "admin",
  updated_at: null,
  updated_by: null,
  ...overrides,
});

const openrouter = (overrides: Partial<LlmModel> = {}) =>
  model({
    provider: "openrouter",
    ref: "openrouter:vendor/m",
    model_id: "vendor/m",
    max_data_class: "internal",
    routing: { data_collection: "deny" },
    ...overrides,
  });

describe("parseAdvancedRouting", () => {
  it("accepts empty text and known fields with their types", () => {
    expect(parseAdvancedRouting("  ")).toEqual({ ok: true, value: {} });
    expect(
      parseAdvancedRouting('{"order": ["a"], "zdr": true, "sort": "price", "preferred_max_latency": 2, "max_price": {}}'),
    ).toEqual({ ok: true, value: { order: ["a"], zdr: true, sort: "price", preferred_max_latency: 2, max_price: {} } });
  });

  it("rejects bad JSON, non-objects, unknown fields and data_collection", () => {
    expect(parseAdvancedRouting("{")).toEqual({ ok: false, error: "No es un JSON válido." });
    expect(parseAdvancedRouting("[]")).toEqual({ ok: false, error: "Debe ser un objeto JSON." });
    expect(parseAdvancedRouting('{"zeta": 1, "alpha": 2}')).toEqual({
      ok: false,
      error: "Campos desconocidos: alpha, zeta.",
    });
    expect(parseAdvancedRouting('{"data_collection": "allow"}')).toEqual({
      ok: false,
      error: "data_collection se cambia con el interruptor «Permitir proveedores que recogen datos».",
    });
  });

  it("rejects non-finite numbers", () => {
    expect(parseAdvancedRouting('{"preferred_max_latency": 1e400}')).toEqual({
      ok: false,
      error: "preferred_max_latency: tipo no válido.",
    });
  });

  it("checks types like the backend (a boolean is not a number)", () => {
    expect(parseAdvancedRouting('{"zdr": "yes"}')).toEqual({ ok: false, error: "zdr: tipo no válido." });
    expect(parseAdvancedRouting('{"preferred_min_throughput": true}')).toEqual({
      ok: false,
      error: "preferred_min_throughput: tipo no válido.",
    });
    expect(parseAdvancedRouting('{"only": ["a", ""]}')).toEqual({
      ok: false,
      error: "only: debe ser una lista de hasta 50 textos no vacíos.",
    });
  });
});

describe("routing text", () => {
  it("leaves data_collection out of the advanced JSON", () => {
    expect(advancedRoutingText({ data_collection: "deny" })).toBe("");
    expect(advancedRoutingText({ data_collection: "allow", zdr: true })).toBe('{\n  "zdr": true\n}');
  });

  it("sends backend routing errors to the JSON field", () => {
    expect(routingErrorField("routing.zdr: tipo no válido")).toBe("advancedRouting");
    expect(routingErrorField("Solo un super administrador puede hacer este cambio.")).toBeNull();
  });
});

describe("locks", () => {
  it("lets only a super admin raise a non-OpenAI model to sensitive", () => {
    expect(sensitiveLock(openrouter(), false)).toMatch(/super administrador/);
    expect(sensitiveLock(openrouter(), true)).toBeNull();
    expect(sensitiveLock(openrouter({ max_data_class: "sensitive" }), false)).toBeNull();
    expect(sensitiveLock(model({ max_data_class: "internal" }), false)).toBeNull();
  });

  it("lets only a super admin allow data collection, anyone can turn it off", () => {
    expect(dataCollectionLock(openrouter(), false)).toMatch(/super administrador/);
    expect(dataCollectionLock(openrouter(), true)).toBeNull();
    expect(dataCollectionLock(openrouter({ routing: { data_collection: "allow" } }), false)).toBeNull();
  });
});

describe("buildModelPatch", () => {
  it("sends a vision change for an OpenAI model only", () => {
    expect(buildModelPatch(model(), { ...formFromModel(model()), supportsVision: false })).toEqual({
      ok: true,
      patch: { supports_vision: false },
    });
    const form = { ...formFromModel(openrouter()), supportsVision: !openrouter().supports_vision };
    const result = buildModelPatch(openrouter(), form);
    expect(result.ok && "supports_vision" in result.patch).toBe(false);
  });

  it("never sends the name of an OpenRouter model (discovery overwrites it)", () => {
    expect(buildModelPatch(openrouter(), { ...formFromModel(openrouter()), name: "Otro" })).toEqual({ ok: true, patch: {} });
  });

  it("rejects an OpenAI name over 200 characters", () => {
    const result = buildModelPatch(model(), { ...formFromModel(model()), name: "x".repeat(201) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.name).toBeTruthy();
  });

  it("sends nothing when nothing changed", () => {
    expect(buildModelPatch(model(), formFromModel(model()))).toEqual({ ok: true, patch: {} });
    expect(buildModelPatch(openrouter(), formFromModel(openrouter()))).toEqual({ ok: true, patch: {} });
  });

  it("treats a model without stored routing as data_collection deny", () => {
    const bare = openrouter({ routing: {} });
    expect(buildModelPatch(bare, formFromModel(bare))).toEqual({ ok: true, patch: {} });
  });

  it("sends only the changed fields of an OpenAI model", () => {
    const form = { ...formFromModel(model()), name: " Mini ", priceOut: "2", supportsTools: false };
    expect(buildModelPatch(model(), form)).toEqual({
      ok: true,
      patch: { name: "Mini", price_out: 2, supports_tools: false },
    });
  });

  it("refuses to clear a price and checks its range", () => {
    const form = { ...formFromModel(model()), priceIn: "", priceOut: "20000" };
    expect(buildModelPatch(model(), form)).toEqual({
      ok: false,
      errors: {
        priceIn: "No se puede quitar el precio: escribe un valor (0 si es gratis).",
        priceOut: "Entre 0 y 10 000 USD por millón de tokens.",
      },
    });
  });

  it("never sends prices or capabilities for an OpenRouter model", () => {
    const form = { ...formFromModel(openrouter()), priceIn: "9", supportsTools: false };
    expect(buildModelPatch(openrouter(), form)).toEqual({ ok: true, patch: {} });
  });

  it("joins the advanced JSON with the data collection switch", () => {
    const form = { ...formFromModel(openrouter()), dataCollection: true, advancedRouting: '{"zdr": true}' };
    expect(buildModelPatch(openrouter(), form)).toEqual({
      ok: true,
      patch: { routing: { zdr: true, data_collection: "allow" } },
    });
  });

  it("reports an invalid advanced JSON on its field", () => {
    const form = { ...formFromModel(openrouter()), advancedRouting: "{" };
    expect(buildModelPatch(openrouter(), form)).toEqual({
      ok: false,
      errors: { advancedRouting: "No es un JSON válido." },
    });
  });

  it("sends a data class change", () => {
    const form = { ...formFromModel(openrouter()), maxDataClass: "public" as const };
    expect(buildModelPatch(openrouter(), form)).toEqual({ ok: true, patch: { max_data_class: "public" } });
  });
});

describe("buildModelCreate", () => {
  it("sends the vision flag", () => {
    const result = buildModelCreate({ ...EMPTY_NEW_MODEL, modelId: "gpt-5", supportsVision: false });
    expect(result.ok && result.body.supports_vision).toBe(false);
  });

  it("builds the body with defaults", () => {
    expect(buildModelCreate({ ...EMPTY_NEW_MODEL, modelId: " gpt-5 " })).toEqual({
      ok: true,
      body: {
        provider: "openai",
        model_id: "gpt-5",
        name: "",
        price_in: null,
        price_out: null,
        supports_tools: true,
        supports_json_schema: true,
        supports_vision: true,
        context_length: null,
      },
    });
  });

  it("validates the id, prices and context", () => {
    expect(
      buildModelCreate({ ...EMPTY_NEW_MODEL, modelId: "-bad", priceIn: "-1", contextLength: "1.5" }),
    ).toEqual({
      ok: false,
      errors: {
        modelId: "Solo letras, números y . _ : / - (empieza por letra o número).",
        priceIn: "Entre 0 y 10 000 USD por millón de tokens.",
        contextLength: "Un número entero entre 1 y 100 000 000.",
      },
    });
    expect(buildModelCreate(EMPTY_NEW_MODEL)).toEqual({ ok: false, errors: { modelId: "Obligatorio." } });
  });

  it("accepts a comma as decimal separator", () => {
    const result = buildModelCreate({ ...EMPTY_NEW_MODEL, modelId: "gpt-5", priceIn: "1,25", contextLength: "400000" });
    expect(result).toMatchObject({ ok: true, body: { price_in: 1.25, context_length: 400000 } });
  });
});
