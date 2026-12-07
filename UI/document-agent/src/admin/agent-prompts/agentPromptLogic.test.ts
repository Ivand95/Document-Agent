// src/admin/agent-prompts/agentPromptLogic.test.ts
import { describe, expect, it } from "vitest";
import {
  activeVersionLabel,
  bodyFromForm,
  diffAddenda,
  diffLines,
  diffStarters,
  EMPTY_CONTENT,
  formFromVersion,
  hasErrors,
  moveItem,
  newVersionPath,
  parseRoleKeys,
  sameContent,
  sourceLabel,
  tryAnswerText,
  tryDetails,
  tryLimitNote,
  validateVersionForm,
  versionAction,
  type VersionForm,
} from "./agentPromptLogic";

describe("diffLines", () => {
  it("marks added and removed lines", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
    ]);
  });
  it("handles appended and emptied text", () => {
    expect(diffLines("a", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "added", text: "b" },
    ]);
    expect(diffLines("a\nb", "")).toEqual([
      { kind: "removed", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "" },
    ]);
  });
  it("returns only same lines for equal texts", () => {
    expect(diffLines("x\ny", "x\ny").every((line) => line.kind === "same")).toBe(true);
  });
});

describe("diffAddenda", () => {
  it("marks each role new, changed, removed or same, by role key", () => {
    expect(diffAddenda({ b: "uno", c: "igual", d: "fuera" }, { a: "nuevo", b: "dos", c: "igual" })).toEqual([
      { role: "a", status: "new", text: "nuevo" },
      { role: "b", status: "changed", text: "dos" },
      { role: "c", status: "same", text: "igual" },
      { role: "d", status: "removed", text: "fuera" },
    ]);
  });
});

describe("diffStarters", () => {
  it("compares by text and roles", () => {
    const active = [
      { text: "Hola", roles: [] },
      { text: "Ventas", roles: ["b", "a"] },
      { text: "Fuera", roles: [] },
    ];
    const version = [
      { text: "Hola", roles: [] },
      { text: "Ventas", roles: ["a", "b"] },
      { text: "Ventas", roles: ["c"] },
    ];
    expect(diffStarters(active, version)).toEqual({
      added: [{ text: "Ventas", roles: ["c"] }],
      removed: [{ text: "Fuera", roles: [] }],
    });
  });
});

const content = {
  instructions: "Eres el asistente de documentos.",
  role_addenda: { ventas: "Habla de ventas.", gerente: "Resume." },
  starter_prompts: [{ text: "¿Qué hay nuevo?", roles: [] }],
};

const strip = (form: VersionForm) => ({
  ...form,
  addenda: form.addenda.map(({ role, text }) => ({ role, text })),
  starters: form.starters.map(({ text, roles }) => ({ text, roles })),
});

describe("form", () => {
  it("starts from a version (roles sorted, notes empty) or empty", () => {
    expect(strip(formFromVersion(content))).toEqual({
      instructions: "Eres el asistente de documentos.",
      addenda: [
        { role: "gerente", text: "Resume." },
        { role: "ventas", text: "Habla de ventas." },
      ],
      starters: [{ text: "¿Qué hay nuevo?", roles: [] }],
      notes: "",
    });
    expect(strip(formFromVersion(null))).toEqual({ instructions: "", addenda: [], starters: [], notes: "" });
  });

  it("gives each row its own key", () => {
    const form = formFromVersion(content);
    const keys = [...form.addenda, ...form.starters].map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("builds the POST body trimmed, with roles unique and sorted", () => {
    const form = formFromVersion(content);
    form.instructions = "  Hola, eres un asistente útil.  ";
    form.starters = [{ key: "s", text: " Pregunta ", roles: ["b", " a", "b", ""] }];
    form.notes = "  ";
    expect(bodyFromForm(form, true)).toEqual({
      instructions: "Hola, eres un asistente útil.",
      role_addenda: { gerente: "Resume.", ventas: "Habla de ventas." },
      starter_prompts: [{ text: "Pregunta", roles: ["a", "b"] }],
      notes: null,
      activate: true,
    });
  });

  it("knows when nothing changed", () => {
    const form = formFromVersion(content);
    expect(sameContent(form, content)).toBe(true);
    form.notes = "solo notas";
    expect(sameContent(form, content)).toBe(true);
    form.instructions += " Más.";
    expect(sameContent(form, content)).toBe(false);
    expect(sameContent(formFromVersion(null), EMPTY_CONTENT)).toBe(true);
  });
});

describe("validateVersionForm", () => {
  const valid = (): VersionForm => formFromVersion(content);

  it("accepts a valid form", () => {
    expect(hasErrors(validateVersionForm(valid()))).toBe(false);
  });

  it("checks the instructions length", () => {
    const form = valid();
    form.instructions = "corto";
    expect(validateVersionForm(form).instructions).toBe("Entre 20 y 20.000 caracteres.");
  });

  it("checks each role row", () => {
    const form = valid();
    form.addenda = [
      { key: "1", role: "", text: "x" },
      { key: "2", role: "ventas", text: "x" },
      { key: "3", role: "ventas", text: "y" },
      { key: "4", role: "gerente", text: "  " },
    ];
    expect(validateVersionForm(form).addendaRows).toEqual({
      0: "Elige un rol.",
      2: "Este rol ya tiene indicaciones.",
      3: "Entre 1 y 4.000 caracteres.",
    });
  });

  it("checks each suggested question and the totals", () => {
    const form = valid();
    form.starters = [
      { key: "1", text: "ok?", roles: [] },
      { key: "2", text: "no", roles: [] },
      { key: "3", text: "dos\nlíneas", roles: [] },
    ];
    expect(validateVersionForm(form).starterRows).toEqual({
      1: "Una línea de 3 a 200 caracteres.",
      2: "Una línea de 3 a 200 caracteres.",
    });
    form.starters = Array.from({ length: 21 }, (_, i) => ({ key: String(i), text: "Pregunta", roles: [] }));
    expect(validateVersionForm(form).starters).toBe("Como máximo 20 preguntas.");
    form.starters = [];
    form.addenda = Array.from({ length: 31 }, (_, i) => ({ key: String(i), role: `r${i}`, text: "x" }));
    expect(validateVersionForm(form).addenda).toBe("Como máximo 30 roles.");
  });

  it("checks the notes length", () => {
    const form = valid();
    form.notes = "x".repeat(2001);
    expect(validateVersionForm(form).notes).toBe("Como máximo 2.000 caracteres.");
  });
});

describe("helpers", () => {
  it("moves rows", () => {
    expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });

  it("parses role keys typed by hand", () => {
    expect(parseRoleKeys(" b, a ,, b ")).toEqual(["a", "b"]);
    expect(parseRoleKeys("")).toEqual([]);
  });

  it("names sources and the active version", () => {
    expect(sourceLabel("builtin")).toBe("código");
    expect(sourceLabel("admin")).toBe("admin");
    expect(activeVersionLabel({ active_version: 3, active_source: "admin" })).toBe("v3 · admin");
    expect(activeVersionLabel({ active_version: null, active_source: null })).toBe("—");
  });

  it("links a new version to its base", () => {
    expect(newVersionPath("documents", "v1")).toBe("/admin/agent-prompts/documents/new?from=v1");
    expect(newVersionPath("audio", null)).toBe("/admin/agent-prompts/audio/new");
  });

  it("offers activate for newer versions and roll back for older ones", () => {
    expect(versionAction({ version: 4, active: false }, 3)).toBe("activate");
    expect(versionAction({ version: 2, active: false }, 3)).toBe("rollback");
    expect(versionAction({ version: 3, active: true }, 3)).toBeNull();
    expect(versionAction({ version: 1, active: false }, null)).toBe("activate");
  });
});

describe("try results", () => {
  it("finds the answer text in each agent's shape", () => {
    expect(tryAnswerText({ answer: "doc" })).toBe("doc");
    expect(tryAnswerText({ mode: "chat", content: "hola" })).toBe("hola");
    expect(tryAnswerText({ mode: "documents", content: { answer: "con refs", references: [] } })).toBe("con refs");
    expect(tryAnswerText({ answer: null })).toBe("(sin texto)");
  });

  it("keeps the other fields as details", () => {
    expect(tryDetails({ agent_key: "reports", version: 2, answer: "x", sources: [1], file: null })).toEqual({
      sources: [1],
      file: null,
    });
    expect(tryDetails({ agent_key: "assistant", version: 2, mode: "chat", content: "x", models: [] })).toEqual({
      mode: "chat",
      models: [],
    });
    expect(tryDetails({ mode: "documents", content: { answer: "x", references: [] } })).toEqual({
      mode: "documents",
      content: { answer: "x", references: [] },
    });
  });

  it("warns about the hourly report limit", () => {
    expect(tryLimitNote("reports")).toBe("Cuenta para tu límite de informes por hora.");
    expect(tryLimitNote("assistant")).toBe("Si responde con un informe, cuenta para tu límite por hora.");
    expect(tryLimitNote("documents")).toBeNull();
  });
});
