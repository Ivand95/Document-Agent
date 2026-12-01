// src/admin/prompt-tools/inputSchema.test.ts
import { describe, expect, it } from "vitest";
import {
  argsFromValues,
  emptyTestValues,
  fieldErrors,
  fieldsFromSchema,
  parseArgsJson,
  sameJson,
  schemaFromFields,
  type InputField,
} from "./inputSchema";

const text: InputField = { name: "text", type: "string", required: true, description: "El texto", options: "" };
const lang: InputField = { name: "idioma", type: "enum", required: false, description: "", options: "es, en" };

describe("schemaFromFields", () => {
  it("builds a closed object schema", () => {
    expect(schemaFromFields([text, lang])).toEqual({
      type: "object",
      properties: {
        text: { type: "string", description: "El texto" },
        idioma: { type: "string", enum: ["es", "en"] },
      },
      required: ["text"],
      additionalProperties: false,
    });
  });

  it("leaves out an empty required list", () => {
    expect(schemaFromFields([lang])).not.toHaveProperty("required");
  });
});

describe("fieldsFromSchema", () => {
  it("round-trips what the builder makes", () => {
    const fields = [text, { ...lang, options: "es, en" }];
    expect(fieldsFromSchema(schemaFromFields(fields))).toEqual(fields);
  });

  it("reads number, integer and boolean fields", () => {
    const schema = {
      type: "object",
      properties: { n: { type: "number" }, i: { type: "integer" }, b: { type: "boolean" } },
      additionalProperties: false,
    };
    expect(fieldsFromSchema(schema)?.map((f) => f.type)).toEqual(["number", "integer", "boolean"]);
  });

  it("gives [] for no schema", () => {
    expect(fieldsFromSchema(null)).toEqual([]);
  });

  it.each([
    ["an object field", { type: "object", properties: { a: { type: "object" } }, additionalProperties: false }],
    ["an array field", { type: "object", properties: { a: { type: "array", items: {} } }, additionalProperties: false }],
    ["an unknown keyword", { type: "object", properties: { a: { type: "string", maxLength: 5 } }, additionalProperties: false }],
    ["a non-text enum", { type: "object", properties: { a: { type: "integer", enum: [1, 2] } }, additionalProperties: false }],
    ["open additional properties", { type: "object", properties: { a: { type: "string" } } }],
    ["a root keyword", { type: "object", properties: {}, additionalProperties: false, $defs: {} }],
    ["an empty description", { type: "object", properties: { a: { type: "string", description: "" } }, additionalProperties: false }],
    ["an untrimmed description", { type: "object", properties: { a: { type: "string", description: " x " } }, additionalProperties: false }],
    ["an empty required list", { type: "object", properties: { a: { type: "string" } }, required: [], additionalProperties: false }],
    ["duplicate required names", { type: "object", properties: { a: { type: "string" } }, required: ["a", "a"], additionalProperties: false }],
    ["missing properties", { type: "object", additionalProperties: false }],
    ["a bad field name", { type: "object", properties: { "a-b": { type: "string" } }, additionalProperties: false }],
    ["a required name that is not a field", { type: "object", properties: {}, required: ["x"], additionalProperties: false }],
  ])("is null (JSON mode) for %s", (_name, schema) => {
    expect(fieldsFromSchema(schema)).toBeNull();
  });
});

describe("fieldErrors", () => {
  it("accepts valid rows", () => {
    expect(fieldErrors([text, lang])).toBeNull();
  });

  it("rejects missing, invalid and repeated names, and empty option lists", () => {
    expect(fieldErrors([{ ...text, name: " " }])).toBe("Campo 1: falta el nombre.");
    expect(fieldErrors([{ ...text, name: "1x" }])).toBe("«1x» no es un nombre válido: letras, números y _, sin empezar por número.");
    expect(fieldErrors([text, { ...lang, name: "text" }])).toBe("«text» está repetido.");
    expect(fieldErrors([{ ...lang, options: " , " }])).toBe("«idioma»: añade al menos una opción.");
  });
});

describe("sameJson", () => {
  it("ignores key order but not array order", () => {
    expect(sameJson({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
    expect(sameJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameJson(null, undefined)).toBe(false);
  });

  it("treats required as a set", () => {
    expect(sameJson({ required: ["a", "b"] }, { required: ["b", "a"] })).toBe(true);
    expect(sameJson({ required: ["a"] }, { required: ["a", "b"] })).toBe(false);
  });
});

describe("test values", () => {
  const n: InputField = { name: "n", type: "integer", required: false, description: "", options: "" };
  const b: InputField = { name: "b", type: "boolean", required: false, description: "", options: "" };

  it("starts empty", () => {
    expect(emptyTestValues([text, b])).toEqual({ text: "", b: false });
  });

  it("builds args, skipping empty optional fields", () => {
    expect(argsFromValues([text, lang, n, b], { text: "hola", idioma: "", n: "3", b: true })).toEqual({
      ok: true,
      args: { text: "hola", n: 3, b: true },
    });
  });

  it("asks for required fields and checks numbers", () => {
    expect(argsFromValues([text], { text: "" })).toEqual({ ok: false, error: "«text» es obligatorio." });
    expect(argsFromValues([n], { n: "x" })).toEqual({ ok: false, error: "«n» debe ser un número." });
    expect(argsFromValues([n], { n: "1.5" })).toEqual({ ok: false, error: "«n» debe ser un número entero." });
  });

  it("parses JSON args as an object", () => {
    expect(parseArgsJson("")).toEqual({ ok: true, args: {} });
    expect(parseArgsJson('{"a": 1}')).toEqual({ ok: true, args: { a: 1 } });
    expect(parseArgsJson("[1]")).toEqual({ ok: false, error: "Los argumentos deben ser un objeto JSON." });
    expect(parseArgsJson("{")).toEqual({ ok: false, error: "Los argumentos deben ser un objeto JSON." });
  });
});
