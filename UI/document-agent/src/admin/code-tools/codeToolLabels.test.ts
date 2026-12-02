// src/admin/code-tools/codeToolLabels.test.ts
import { describe, expect, it } from "vitest";
import type { CodeToolVersion } from "../../utils/api/codeTools";
import { MAX_ZIP_BYTES, STATUS, activeVersionLabel, checkZip, shortSha, uploadSummary } from "./codeToolLabels";

const version = (patch: Partial<CodeToolVersion>) => ({ version: 4, status: "validated", ...patch }) as CodeToolVersion;

describe("STATUS", () => {
  it("labels every status", () => {
    expect(Object.keys(STATUS).sort()).toEqual(["approved", "failed", "pending", "rejected", "validated"]);
    expect(STATUS.validated).toEqual({ label: "Validada · por revisar", tone: "warn" });
    expect(STATUS.approved).toEqual({ label: "Aprobada", tone: "ok" });
  });
});

describe("checkZip", () => {
  it("accepts a zip up to 1 MB", () => {
    expect(checkZip({ name: "tool.ZIP", size: MAX_ZIP_BYTES })).toBeNull();
  });

  it("refuses other files, empty ones and big ones", () => {
    expect(checkZip({ name: "tool.tar", size: 10 })).toBe("Elige un archivo .zip.");
    expect(checkZip({ name: "tool.zip", size: 0 })).toBe("El archivo está vacío.");
    expect(checkZip({ name: "tool.zip", size: MAX_ZIP_BYTES + 1 })).toBe("El zip supera 1024 KB.");
  });
});

describe("activeVersionLabel", () => {
  it("names the active version or says there is none", () => {
    expect(activeVersionLabel({ config: { active_version: 3 } })).toBe("v3");
    expect(activeVersionLabel({ config: {} })).toBe("Sin versión aprobada");
  });
});

describe("uploadSummary", () => {
  it("explains each outcome", () => {
    expect(uploadSummary(version({}))).toEqual({ tone: "ok", text: "✔ Validada v4: lista para que otro administrador la revise." });
    expect(uploadSummary(version({ status: "failed" }))).toEqual({ tone: "error", text: "✖ Pruebas fallidas v4." });
    expect(uploadSummary(version({ status: "pending", runner_error: "sin conexión" }))).toEqual({
      tone: "warn",
      text: "Pendiente v4: el runner no respondió (sin conexión). Vuelve a probarla desde su revisión.",
    });
  });
});

describe("shortSha", () => {
  it("keeps 12 characters", () => {
    expect(shortSha("0123456789abcdef")).toBe("0123456789ab");
  });
});
