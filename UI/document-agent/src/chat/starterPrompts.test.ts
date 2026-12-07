import { describe, expect, it } from "vitest";
import { MAX_STARTERS, starterPromptsFor, welcomeSuggestions } from "./starterPrompts";

describe("starterPromptsFor", () => {
  it("joins documents then reports for the assistant, without duplicates or blanks", () => {
    expect(
      starterPromptsFor("assistant", {
        documents: ["Plan estratégico", " ", "Valores"],
        reports: ["Ventas del mes", "Plan estratégico ", "Valores"],
        audio: ["Última reunión"],
      }),
    ).toEqual(["Plan estratégico", "Valores", "Ventas del mes"]);
  });

  it("uses audio's for Llamadas", () => {
    expect(starterPromptsFor("audio", { documents: ["x"], audio: ["Última reunión"] })).toEqual(["Última reunión"]);
  });

  it("is empty for an agent without entry", () => {
    expect(starterPromptsFor("audio", { documents: ["x"] })).toEqual([]);
    expect(starterPromptsFor("assistant", {})).toEqual([]);
  });

  it("keeps at most six", () => {
    const many = Array.from({ length: 10 }, (_, i) => `Pregunta ${i}`);
    expect(starterPromptsFor("assistant", { documents: many })).toHaveLength(MAX_STARTERS);
  });
});

describe("welcomeSuggestions", () => {
  it("falls back to the fixed ones while loading or after an error", () => {
    expect(welcomeSuggestions("assistant", null, ["fija"])).toEqual(["fija"]);
  });

  it("uses the server's, even when empty", () => {
    expect(welcomeSuggestions("assistant", { documents: ["a"] }, ["fija"])).toEqual(["a"]);
    expect(welcomeSuggestions("assistant", { documents: [] }, ["fija"])).toEqual([]);
  });
});
