import { describe, expect, it } from "vitest";
import type { MyModelsAgent, MyModelsView, PickableModel } from "../utils/api/myModels";
import { currentModel, dataClassNote, defaultLine, sectionsFor, selectionSummary, selectorLabel, shortName, sourceLabel } from "./modelChoice";

const model = (ref: string, name: string, max: PickableModel["max_data_class"] = "sensitive"): PickableModel => ({
  model: ref,
  name,
  provider: ref.split(":")[0],
  max_data_class: max,
  supports_vision: false,
});

const agent = (over: Partial<MyModelsAgent> = {}): MyModelsAgent => ({
  name: "Documentos",
  chosen: null,
  effective: { model: "openai:gpt-5", source: "department" },
  environment_default: "openai:gpt-5",
  models: [model("openai:gpt-5", "GPT-5"), model("anthropic:sonnet", "Sonnet", "internal")],
  ...over,
});

const view = (agents: MyModelsView["agents"]): MyModelsView => ({ agents, order: ["user", "department", "role", "env"] });

describe("sections", () => {
  it("orders documents then reports, only those present", () => {
    expect(sectionsFor(view({ reports: agent(), documents: agent() })).map((s) => [s.agent, s.title])).toEqual([
      ["documents", "Respuestas sobre documentos"],
      ["reports", "Informes"],
    ]);
    expect(sectionsFor(view({ reports: agent() })).map((s) => s.agent)).toEqual(["reports"]);
  });
});

describe("names", () => {
  it("uses the model's name, or the ref without provider", () => {
    expect(shortName(agent(), "anthropic:sonnet")).toBe("Sonnet");
    expect(shortName(agent(), "openai:gpt-4o")).toBe("gpt-4o");
  });

  it("knows the current model", () => {
    expect(currentModel(agent())).toBe("openai:gpt-5");
    expect(currentModel(agent({ chosen: "anthropic:sonnet" }))).toBe("anthropic:sonnet");
    expect(currentModel(agent({ effective: null }))).toBeNull();
  });
});

describe("selectorLabel", () => {
  it("shows one name when both agree, both when they differ", () => {
    expect(selectorLabel(view({ documents: agent(), reports: agent() }))).toBe("GPT-5");
    expect(selectorLabel(view({ documents: agent(), reports: agent({ chosen: "anthropic:sonnet" }) }))).toBe("GPT-5 / Sonnet");
    expect(selectorLabel(view({ reports: agent({ chosen: "anthropic:sonnet" }) }))).toBe("Sonnet");
  });

  it("falls back to «Modelo»", () => {
    expect(selectorLabel(null)).toBe("Modelo");
    expect(selectorLabel(view({}))).toBe("Modelo");
    expect(selectorLabel(view({ documents: agent({ effective: null }) }))).toBe("Modelo");
  });
});

describe("default line", () => {
  it("explains where the model comes from", () => {
    expect(sourceLabel("user")).toBe("tu elección");
    expect(sourceLabel("department")).toBe("tu departamento");
    expect(sourceLabel("role")).toBe("tu rol");
    expect(sourceLabel("env")).toBe("del sistema");
    expect(defaultLine(agent())).toBe("Ahora: GPT-5 · tu departamento");
    expect(defaultLine(agent({ chosen: "anthropic:sonnet", effective: { model: "anthropic:sonnet", source: "user" } }))).toBe(
      "Ahora: Sonnet · tu elección",
    );
    expect(defaultLine(agent({ effective: null }))).toBe("Sin modelo disponible");
  });
});

describe("dataClassNote", () => {
  it("notes models that can't read everything", () => {
    expect(dataClassNote(model("a:b", "B", "public"))).toBe("Hasta datos públicos");
    expect(dataClassNote(model("a:b", "B", "internal"))).toBe("Hasta datos internos");
    expect(dataClassNote(model("a:b", "B"))).toBeNull();
  });
});

describe("selectionSummary", () => {
  it("shows the user's choice or the default", () => {
    expect(selectionSummary(agent({ chosen: "anthropic:sonnet" }))).toEqual({ name: "Sonnet", desc: "Tu elección" });
    expect(selectionSummary(agent())).toEqual({ name: "Predeterminado", desc: "Ahora: GPT-5 · tu departamento" });
  });
});
