// src/admin/models/agentModels.test.ts
import { describe, expect, it } from "vitest";
import type { AgentModelDefault } from "../../utils/api/agentModels";
import type { LlmModel } from "../../utils/api/models";
import {
  dataClassWarning,
  defaultScopeLabel,
  eligibleModels,
  existingDefault,
  sameDepartment,
  sortDefaults,
} from "./agentModels";

const model = (overrides: Partial<LlmModel>): LlmModel =>
  ({
    ref: "openai:a",
    model_id: "a",
    name: "A",
    enabled: true,
    available: true,
    supports_tools: true,
    supports_json_schema: true,
    max_data_class: "sensitive",
    ...overrides,
  }) as LlmModel;

const row = (overrides: Partial<AgentModelDefault>): AgentModelDefault => ({
  id: "d1",
  agent: "documents",
  model: "openai:a",
  role: null,
  department: null,
  created_at: "2026-12-07T10:00:00Z",
  created_by: "admin",
  updated_at: null,
  updated_by: null,
  ...overrides,
});

describe("eligibleModels", () => {
  const models = [
    model({ ref: "openai:z" }),
    model({ ref: "openai:no-tools", supports_tools: false }),
    model({ ref: "openai:no-json", supports_json_schema: false }),
    model({ ref: "openai:off", enabled: false }),
    model({ ref: "openai:gone", available: false }),
    model({ ref: "openai:b" }),
  ];
  it("needs JSON schema for documents", () => {
    expect(eligibleModels(models, "documents").map((m) => m.ref)).toEqual(["openai:b", "openai:no-tools", "openai:z"]);
  });
  it("needs tools too for reports", () => {
    expect(eligibleModels(models, "reports").map((m) => m.ref)).toEqual(["openai:b", "openai:z"]);
  });
});

describe("defaultScopeLabel", () => {
  it("names the department or the role", () => {
    expect(defaultScopeLabel(row({ department: "Ventas" }))).toBe("Departamento · Ventas");
    expect(defaultScopeLabel(row({ role: { id: "r1", key: "gerente", name: "Gerente" } }))).toBe("Rol · Gerente");
    expect(defaultScopeLabel(row({ role: { id: "r1", key: "gerente", name: "" } }))).toBe("Rol · gerente");
    expect(defaultScopeLabel(row({}))).toBe("Rol desconocido");
  });
});

describe("sortDefaults", () => {
  it("puts departments first, then roles, each alphabetically", () => {
    const rows = [
      row({ id: "r-b", role: { id: "1", key: "b", name: "Beta" } }),
      row({ id: "d-v", department: "Ventas" }),
      row({ id: "r-a", role: { id: "2", key: "a", name: "Alfa" } }),
      row({ id: "d-c", department: "Contabilidad" }),
    ];
    expect(sortDefaults(rows).map((r) => r.id)).toEqual(["d-c", "d-v", "r-a", "r-b"]);
  });
});

describe("sameDepartment", () => {
  it("ignores accents, case and spaces like the backend", () => {
    expect(sameDepartment(" Tecnología ", "tecnologia")).toBe(true);
    expect(sameDepartment("Ventas", "Compras")).toBe(false);
  });
});

describe("existingDefault", () => {
  const rows = [row({ id: "d", department: "Tecnología" }), row({ id: "r", role: { id: "r1", key: "k", name: "K" } })];
  it("finds the row a save would replace", () => {
    expect(existingDefault(rows, { department: "tecnologia" })?.id).toBe("d");
    expect(existingDefault(rows, { roleId: "r1" })?.id).toBe("r");
    expect(existingDefault(rows, { department: "Ventas" })).toBeNull();
    expect(existingDefault(rows, { roleId: "r2" })).toBeNull();
  });
});

describe("dataClassWarning", () => {
  it("warns when the model can't read sensitive data", () => {
    expect(dataClassWarning(model({ max_data_class: "internal" }))).toBe(
      "Clase de datos máxima: Interna. En conversaciones con datos más sensibles se usará el siguiente modelo.",
    );
    expect(dataClassWarning(model({ max_data_class: "sensitive" }))).toBeNull();
    expect(dataClassWarning(null)).toBeNull();
  });
});
