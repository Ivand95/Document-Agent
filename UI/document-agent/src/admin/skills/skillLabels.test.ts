import { describe, expect, it } from "vitest";
import {
  activateMessage,
  activeVersionText,
  binarySize,
  checkSkillZip,
  frontmatterExtras,
  isBuiltin,
  newerText,
  uploadSummary,
} from "./skillLabels";

describe("newerText", () => {
  it("names the newest version waiting to be activated", () => {
    expect(newerText({ newer_versions: [] })).toBeNull();
    expect(newerText({ newer_versions: [4] })).toBe("v4 sin activar");
    expect(newerText({ newer_versions: [4, 6, 5] })).toBe("v6 y 2 más sin activar");
  });
});

describe("activeVersionText", () => {
  it("is the active version or a dash", () => {
    expect(activeVersionText({ config: { active_version: 3 } })).toBe("v3");
    expect(activeVersionText({ config: {} })).toBe("—");
  });
});

describe("isBuiltin", () => {
  it("reads config.builtin", () => {
    expect(isBuiltin({ config: { builtin: true } })).toBe(true);
    expect(isBuiltin({ config: {} })).toBe(false);
  });
});

describe("uploadSummary", () => {
  const result = (version: number, activated: boolean, enabled: boolean) => ({
    version: { version },
    capability: { name: "Informe mensual", enabled },
    activated,
  });
  it("says what happened to the new version", () => {
    expect(uploadSummary(result(1, true, false))).toBe(
      "Skill «Informe mensual» creado con v1 activa. Está deshabilitado: habilítalo en Capacidades para que el agente lo pueda usar.",
    );
    expect(uploadSummary(result(2, true, true))).toBe("Skill «Informe mensual» creado con v2 activa.");
    expect(uploadSummary(result(3, false, true))).toBe("v3 subida sin activar. Revísala y actívala.");
  });
});

describe("binarySize", () => {
  it("estimates bytes from the stored base64 value", () => {
    expect(binarySize("base64:".length + 4)).toBe(3);
    expect(binarySize("base64:".length + 1_400_000)).toBe(1_050_000);
    expect(binarySize(3)).toBe(0);
  });
});

describe("frontmatterExtras", () => {
  it("keeps only the keys not shown in «Qué declara»", () => {
    expect(
      frontmatterExtras({ name: "x", description: "d", title: "t", model: "m", metadata: { a: 1 }, custom: true }),
    ).toEqual({ metadata: { a: 1 }, custom: true });
    expect(frontmatterExtras({ name: "x", description: "d" })).toEqual({});
  });
});

describe("checkSkillZip", () => {
  it("wants a non-empty zip up to 5 MB", () => {
    expect(checkSkillZip({ name: "skill.ZIP", size: 10 })).toBeNull();
    expect(checkSkillZip({ name: "skill.tar", size: 10 })).toBe("Elige un archivo .zip.");
    expect(checkSkillZip({ name: "skill.zip", size: 0 })).toBe("El archivo está vacío.");
    expect(checkSkillZip({ name: "skill.zip", size: 5 * 1024 * 1024 + 1 })).toBe("El zip supera 5 MB.");
  });
});

describe("activateMessage", () => {
  const base = "Su nombre, descripción y clase de datos pasan a ser los del skill. La clase de datos nunca baja.";
  it("adds the built-in note only for built-in skills", () => {
    expect(activateMessage(false)).toBe(base);
    expect(activateMessage(true)).toBe(base + " Al actualizar la app se activará la versión incluida.");
  });
});
