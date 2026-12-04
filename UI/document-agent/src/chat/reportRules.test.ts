import { describe, expect, it } from "vitest";
import { filenameFromDisposition, progressSteps, safeFileUrl, toolsOffLabel, unverifiedTitle } from "./reportRules";

describe("progressSteps", () => {
  it("drops the trailing ellipsis and consecutive repeats; the last is current", () => {
    expect(
      progressSteps([
        { stage: "plan", content: "Entendiendo la petición…" },
        { stage: "tool", content: "Consultando Meta Ads…" },
        { stage: "tool", content: "Consultando Meta Ads…" },
        { stage: "write", content: "Redactando el informe..." },
      ]),
    ).toEqual([
      { text: "Entendiendo la petición", current: false },
      { text: "Consultando Meta Ads", current: false },
      { text: "Redactando el informe", current: true },
    ]);
  });

  it("is empty without steps and skips empty texts", () => {
    expect(progressSteps([])).toEqual([]);
    expect(progressSteps([{ stage: "x", content: "…" }])).toEqual([]);
  });
});

describe("unverifiedTitle", () => {
  it("is singular or plural", () => {
    expect(unverifiedTitle(1)).toBe("⚠ 1 cifra sin verificar");
    expect(unverifiedTitle(3)).toBe("⚠ 3 cifras sin verificar");
  });
});

describe("safeFileUrl", () => {
  const backend = "https://api.example.com/base";
  it("accepts relative and same-origin URLs", () => {
    expect(safeFileUrl("/reports/files/f1", backend)).toBe("https://api.example.com/reports/files/f1");
    expect(safeFileUrl("https://api.example.com/x.xlsx", backend)).toBe("https://api.example.com/x.xlsx");
  });

  it("refuses other origins, other schemes and a missing backend", () => {
    expect(safeFileUrl("https://evil.example.com/x", backend)).toBeNull();
    expect(safeFileUrl("javascript:alert(1)", backend)).toBeNull();
    expect(safeFileUrl("/x", undefined)).toBeNull();
    expect(safeFileUrl("", backend)).toBeNull();
  });
});

describe("toolsOffLabel", () => {
  const mcp = (enabled: boolean) => ({ key: String(Math.random()), name: "n", description: "", enabled });
  it("mentions the switched-off tools", () => {
    expect(toolsOffLabel(null)).toBe("Más opciones");
    expect(toolsOffLabel([mcp(true)])).toBe("Más opciones");
    expect(toolsOffLabel([mcp(false), mcp(true)])).toBe("Más opciones (1 herramienta desactivada)");
    expect(toolsOffLabel([mcp(false), mcp(false)])).toBe("Más opciones (2 herramientas desactivadas)");
  });
});

describe("filenameFromDisposition", () => {
  it("prefers the UTF-8 name, then the plain one", () => {
    expect(
      filenameFromDisposition(`attachment; filename="Informe_2026-12-04.xlsx"; filename*=UTF-8''Informe%20de%20campa%C3%B1as.xlsx`),
    ).toBe("Informe de campañas.xlsx");
    expect(filenameFromDisposition('attachment; filename="informe.pdf"')).toBe("informe.pdf");
    expect(filenameFromDisposition("attachment; filename=informe.csv")).toBe("informe.csv");
  });

  it("is null without a name", () => {
    expect(filenameFromDisposition(null)).toBeNull();
    expect(filenameFromDisposition("attachment")).toBeNull();
  });
});
