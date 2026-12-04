import { describe, expect, it } from "vitest";
import { filenameFromDisposition } from "./reportDownload";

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
