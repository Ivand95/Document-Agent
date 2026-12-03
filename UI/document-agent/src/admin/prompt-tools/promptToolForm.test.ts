// src/admin/prompt-tools/promptToolForm.test.ts
import { describe, expect, it } from "vitest";
import type { PromptTool, PromptToolModel } from "../../utils/api/promptTools";
import {
  allowedDataClasses,
  buildCreate,
  buildPatch,
  errorField,
  fitDataClass,
  formFromTool,
  inputNames,
  isDirty,
  modelErrors,
  newForm,
  toBuilderMode,
  toJsonMode,
  unknownVariables,
} from "./promptToolForm";

const schema = {
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
  additionalProperties: false,
};

const tool: PromptTool = {
  id: "t1",
  key: "resumen",
  kind: "prompt_tool",
  name: "Resumen",
  description: "Resume textos",
  enabled: false,
  risk: "read",
  data_class: "internal",
  config: { model: "openai:gpt-4o-mini", template: "Resume: {{ text }}", max_input_chars: 20000, max_tokens: 1000, timeout_seconds: 60 },
  version: 2,
  created_at: "2026-12-01T10:00:00Z",
  created_by: "u1",
  updated_at: null,
  updated_by: null,
  last_test: null,
  // jsonb order: keys come back reordered
  input_schema: { required: ["text"], properties: { text: { type: "string" } }, type: "object", additionalProperties: false },
  operation_enabled: true,
  strict_output: false,
};

describe("newForm", () => {
  it("starts with a text input used by the template", () => {
    const form = newForm();
    expect(form.template).toBe("{{ text }}");
    expect(form.fields).toEqual([{ name: "text", type: "string", required: true, description: "", options: "" }]);
    expect(form.dataClass).toBe("internal");
    expect([form.maxInputChars, form.maxTokens, form.timeoutSeconds]).toEqual(["20000", "1000", "60"]);
  });
});

describe("buildCreate", () => {
  it("builds the POST body", () => {
    const form = { ...newForm(), key: "resumen", name: " Resumen ", model: "openai:gpt-4o-mini" };
    expect(buildCreate(form)).toEqual({
      ok: true,
      value: {
        key: "resumen",
        name: "Resumen",
        description: "",
        data_class: "internal",
        config: { model: "openai:gpt-4o-mini", template: "{{ text }}", max_input_chars: 20000, max_tokens: 1000, timeout_seconds: 60 },
        input_schema: schema,
      },
    });
  });

  it("adds output_schema for JSON output", () => {
    const form = { ...newForm(), key: "resumen", name: "R", model: "m:x", output: "json" as const, outputSchema: '{"type":"object"}' };
    const built = buildCreate(form);
    expect(built.ok && built.value.config.output_schema).toEqual({ type: "object" });
  });

  it("reports every invalid field", () => {
    const form = {
      ...newForm(),
      key: "1x",
      name: "",
      model: "",
      template: " ",
      output: "json" as const,
      outputSchema: "[]",
      maxTokens: "5",
      fields: [{ name: "", type: "string" as const, required: false, description: "", options: "" }],
    };
    const built = buildCreate(form);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(Object.keys(built.errors).sort()).toEqual(["inputSchema", "key", "maxTokens", "model", "name", "outputSchema", "template"]);
    expect(built.errors.maxTokens).toBe("Un número entero entre 16 y 16000.");
    expect(built.errors.outputSchema).toBe('Esquema de salida: debe describir un objeto ("type": "object").');
  });
});

describe("formFromTool / buildPatch", () => {
  it("sends nothing for an untouched tool (key order ignored)", () => {
    expect(buildPatch(tool, formFromTool(tool))).toEqual({ ok: true, value: {} });
    expect(isDirty(tool, formFromTool(tool))).toBe(false);
  });

  it("ignores trailing whitespace stored in name or description", () => {
    const padded = { ...tool, description: "x " };
    expect(buildPatch(padded, formFromTool(padded))).toEqual({ ok: true, value: {} });
  });

  it("sends only what changed", () => {
    const form = { ...formFromTool(tool), name: "Resumen corto", maxTokens: "500", template: "Resume {{ text }}" };
    expect(buildPatch(tool, form)).toEqual({
      ok: true,
      value: { name: "Resumen corto", config: { template: "Resume {{ text }}", max_tokens: 500 } },
    });
  });

  it("removes the output schema when going back to text", () => {
    const withSchema = { ...tool, config: { ...tool.config, output_schema: { type: "object" } } };
    const form = { ...formFromTool(withSchema), output: "text" as const };
    expect(buildPatch(withSchema, form)).toEqual({ ok: true, value: { config: { output_schema: null } } });
  });

  it("sends a changed input schema and data class", () => {
    const form = formFromTool(tool);
    const changed = { ...form, dataClass: "public" as const, fields: [...form.fields, { name: "idioma", type: "string" as const, required: false, description: "", options: "" }] };
    const built = buildPatch(tool, changed);
    expect(built.ok && Object.keys(built.value).sort()).toEqual(["data_class", "input_schema"]);
  });

  it("opens a schema the builder can't show in JSON mode", () => {
    const nested = { ...tool, input_schema: { type: "object", properties: { a: { type: "array" } } } };
    const form = formFromTool(nested);
    expect(form.schemaMode).toBe("json");
    expect(JSON.parse(form.schemaJson)).toEqual(nested.input_schema);
    expect(buildPatch(nested, form)).toEqual({ ok: true, value: {} });
  });

  it("counts an invalid form as dirty", () => {
    expect(isDirty(tool, { ...formFromTool(tool), maxTokens: "x" })).toBe(true);
  });

  it("compares a new form with the empty one", () => {
    expect(isDirty(null, newForm())).toBe(false);
    expect(isDirty(null, { ...newForm(), name: "x" })).toBe(true);
  });
});

describe("schema modes", () => {
  it("goes to JSON with the rows' schema and back", () => {
    const json = toJsonMode(newForm());
    expect(json.schemaMode).toBe("json");
    expect(JSON.parse(json.schemaJson)).toEqual(schema);
    const back = toBuilderMode(json);
    expect(back.ok && back.form.fields).toEqual(newForm().fields);
  });

  it("stays in JSON when the builder can't show the schema", () => {
    const form = { ...newForm(), schemaMode: "json" as const, schemaJson: '{"type":"object","properties":{"a":{"type":"array"}}}' };
    expect(toBuilderMode(form)).toEqual({ ok: false, error: "Este esquema usa opciones que el constructor no muestra: sigue en modo JSON." });
    expect(toBuilderMode({ ...form, schemaJson: "{" })).toEqual({ ok: false, error: "Esquema de entradas: no es un JSON válido." });
  });
});

describe("template variables", () => {
  it("lists the inputs in either mode", () => {
    expect(inputNames(newForm())).toEqual(["text"]);
    expect(inputNames({ ...newForm(), schemaMode: "json", schemaJson: '{"type":"object","properties":{"a":{},"b":{}}}' })).toEqual(["a", "b"]);
    expect(inputNames({ ...newForm(), schemaMode: "json", schemaJson: "{" })).toEqual([]);
  });

  it("finds variables that are not inputs, ignoring loop variables and builtins", () => {
    const template = "{{ text }} {{ idioma|upper }} {% for p in items %}{{ p }} {{ loop.index }}{% endfor %}{% set x = 1 %}{{ x }}{{- otro }}";
    expect(unknownVariables(template, ["text"])).toEqual(["idioma", "items", "otro"]);
  });
});

describe("model and data class", () => {
  const model: PromptToolModel = { ref: "openrouter:a", name: "A", provider: "openrouter", max_data_class: "internal", supports_json_schema: false };

  it("limits the data class to the model's maximum", () => {
    expect(allowedDataClasses(model)).toEqual(["public", "internal"]);
    expect(allowedDataClasses(undefined)).toEqual(["public", "internal", "sensitive"]);
    expect(fitDataClass("sensitive", model)).toBe("internal");
    expect(fitDataClass("public", model)).toBe("public");
    expect(fitDataClass("sensitive", undefined)).toBe("sensitive");
  });

  it("flags a data class above the model and JSON output on a model without it", () => {
    expect(modelErrors(model, "sensitive", "json")).toEqual({
      dataClass: "Este modelo solo admite datos hasta «Interna».",
      outputSchema: "Este modelo no admite respuestas con esquema JSON: usa salida de texto u otro modelo.",
    });
    expect(modelErrors(model, "internal", "text")).toEqual({});
    expect(modelErrors(undefined, "sensitive", "json")).toEqual({});
  });
});

describe("buildPatch stability", () => {
  it("is empty when jsonb reordered properties but not required", () => {
    const stored: PromptTool = {
      ...tool,
      input_schema: {
        required: ["language", "text"],
        properties: { text: { type: "string" }, language: { type: "string" } },
        type: "object",
        additionalProperties: false,
      },
    };
    expect(buildPatch(stored, formFromTool(stored))).toEqual({ ok: true, value: {} });
  });

  it("is empty when input_schema is null", () => {
    const bare: PromptTool = { ...tool, input_schema: null };
    expect(buildPatch(bare, formFromTool(bare))).toEqual({ ok: true, value: {} });
  });
});

describe("errorField", () => {
  it.each([
    ["El modelo x no admite respuestas con esquema JSON: quita output_schema o usa otro modelo", "outputSchema"],
    ["config: model: formato no válido", "model"],
    ["El modelo openrouter:a solo puede recibir datos hasta 'internal': la herramienta es 'sensitive'", "dataClass"],
    ["El modelo x no está en la lista de modelos permitidos", "model"],
    ["config.model: formato no válido", "model"],
    ["La plantilla no es válida (línea 2): unexpected '}'", "template"],
    ["config: template: String should have at least 1 character", "template"],
    ['output_schema debe describir un objeto ("type": "object")', "outputSchema"],
    ["arg_schema no es un JSON Schema válido: x", "inputSchema"],
    ["config: max_tokens: Input should be less than or equal to 16000", "maxTokens"],
    ["config: max_input_chars: Input should be greater than or equal to 100", "maxInputChars"],
    ["config: timeout_seconds: x", "timeoutSeconds"],
    ["Ya existe una capacidad con esa clave.", "key"],
    ["key: String should match pattern", "key"],
    ["name: String should have at least 1 character", "name"],
    ["Desactiva la herramienta antes de cambiar su plantilla, esquemas, modelo o datos.", null],
  ])("%s → %s", (message, field) => {
    expect(errorField(message)).toBe(field);
  });
});
