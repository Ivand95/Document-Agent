import { describe, expect, it } from "vitest";
import { formatTags, skillPrompt, skillsSummary } from "./skillPrompt";

const skill = { key: "informe_campanas_meta", name: "Informe mensual de campañas" };
const prefix = "Usa el skill «Informe mensual de campañas» (informe_campanas_meta) para ";

describe("skillPrompt", () => {
  it("starts an empty or blank text box", () => {
    expect(skillPrompt(skill, "")).toBe(prefix);
    expect(skillPrompt(skill, "   \n")).toBe(prefix);
  });

  it("keeps what was typed after the prefix", () => {
    expect(skillPrompt(skill, "  el mes pasado en PDF")).toBe(`${prefix}el mes pasado en PDF`);
  });

  it("replaces another skill's prefix instead of chaining them", () => {
    const other = { key: "resumen_contactos_ghl", name: "Resumen (contactos)" };
    const typed = `${skillPrompt(other, "")}la semana pasada`;
    expect(skillPrompt(skill, typed)).toBe(`${prefix}la semana pasada`);
  });

  it("replaces a prefix whose skill name contains ') para '", () => {
    const odd = { key: "a_b", name: "A) para b" };
    const typed = `${skillPrompt(odd, "")}la semana pasada`;
    expect(skillPrompt(skill, typed)).toBe(`${prefix}la semana pasada`);
  });

  it("keeps names with quotes or parentheses as they are", () => {
    expect(skillPrompt({ key: "a_b", name: "Ventas «Q4» (beta)" }, "")).toBe("Usa el skill «Ventas «Q4» (beta)» (a_b) para ");
  });
});

describe("formatTags", () => {
  it("joins the formats in upper case", () => {
    expect(formatTags(["xlsx", "pdf"])).toBe("XLSX · PDF");
    expect(formatTags([])).toBe("");
  });
});

describe("skillsSummary", () => {
  it("counts the available skills", () => {
    expect(skillsSummary(null)).toBeNull();
    expect(skillsSummary([])).toBe("Ninguno disponible");
    expect(skillsSummary([1])).toBe("1 disponible");
    expect(skillsSummary([1, 2, 3])).toBe("3 disponibles");
  });
});
