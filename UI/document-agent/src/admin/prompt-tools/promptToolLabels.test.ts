// src/admin/prompt-tools/promptToolLabels.test.ts
import { describe, expect, it } from "vitest";
import { enableBlocker, testBadge, testErrorLabel, testState } from "./promptToolLabels";

const tool = (version: number, last_test: { version: number; ok: boolean } | null, enabled = false) => ({
  version,
  enabled,
  last_test: last_test && { ...last_test, at: "2026-12-01T10:00:00Z", by: "u1" },
});

describe("testState", () => {
  it("is ok or failed only for the current version", () => {
    expect(testState(tool(3, { version: 3, ok: true }))).toBe("ok");
    expect(testState(tool(3, { version: 3, ok: false }))).toBe("failed");
    expect(testState(tool(3, { version: 2, ok: true }))).toBe("untested");
    expect(testState(tool(1, null))).toBe("untested");
  });
});

describe("testBadge", () => {
  it("names the version", () => {
    expect(testBadge(tool(3, { version: 3, ok: true }))).toEqual({ tone: "ok", text: "✔ Probada v3" });
    expect(testBadge(tool(3, { version: 3, ok: false }))).toEqual({ tone: "error", text: "✖ Falló v3" });
    expect(testBadge(tool(4, { version: 3, ok: true }))).toEqual({ tone: "muted", text: "Sin probar v4" });
  });
});

describe("enableBlocker", () => {
  it("allows enabling only a tested current version", () => {
    expect(enableBlocker(tool(3, { version: 3, ok: true }))).toBeNull();
    expect(enableBlocker(tool(3, { version: 2, ok: true }))).toBe("Prueba la versión actual antes de activarla.");
    expect(enableBlocker(tool(3, { version: 3, ok: false }))).toBe("Prueba la versión actual antes de activarla.");
  });

  it("asks to save first when there are unsaved changes", () => {
    expect(enableBlocker(tool(3, { version: 3, ok: true }), true)).toBe("Guarda o descarta los cambios antes de activarla.");
  });

  it("never blocks switching off", () => {
    expect(enableBlocker(tool(3, null, true), true)).toBeNull();
  });
});

describe("testErrorLabel", () => {
  it("translates known codes and keeps unknown ones", () => {
    expect(testErrorLabel("bad_output")).toBe("Respuesta no válida");
    expect(testErrorLabel("algo_nuevo")).toBe("algo_nuevo");
  });
});
