// src/admin/code-tools/codeReview.test.ts
import { describe, expect, it } from "vitest";
import type { CodeToolVersion } from "../../utils/api/codeTools";
import {
  canReview,
  fileLines,
  fileOrder,
  parseWarning,
  pickFile,
  retryLabel,
  RISKY_NEEDS_SUPER_ADMIN,
  testSummary,
  versionActions,
  warningsByFile,
} from "./codeReview";

describe("parseWarning", () => {
  it("reads file and line", () => {
    expect(parseWarning("handler.py:12: importa os")).toEqual({ file: "handler.py", line: 12, text: "importa os", raw: "handler.py:12: importa os" });
    expect(parseWarning("lib/util.py:3: llama a eval()").file).toBe("lib/util.py");
    expect(parseWarning("a:b.py:3: importa os")).toMatchObject({ file: "a:b.py", line: 3, text: "importa os" });
  });

  it("keeps warnings without a line as text", () => {
    const raw = "allowed_hosts: el runner todavía no tiene acceso a internet; estas llamadas fallarán";
    expect(parseWarning(raw)).toEqual({ file: null, line: null, text: raw, raw });
  });
});

describe("warningsByFile", () => {
  it("groups the located warnings by file and line", () => {
    expect(warningsByFile(["handler.py:3: importa os", "handler.py:3: importa sys", "a.py:1: usa __class__", "allowed_hosts: x"])).toEqual({
      "handler.py": { 3: ["importa os", "importa sys"] },
      "a.py": { 1: ["usa __class__"] },
    });
  });
});

describe("files", () => {
  const files = { "z.py": "", "README.md": "", "handler.py": "", "tool.yaml": "", "a/b.py": "" };

  it("puts tool.yaml and handler.py first, then the rest sorted", () => {
    expect(fileOrder(files)).toEqual(["tool.yaml", "handler.py", "README.md", "a/b.py", "z.py"]);
  });

  it("opens the requested file, else handler.py, else the first", () => {
    const order = fileOrder(files);
    expect(pickFile(order, "z.py")).toBe("z.py");
    expect(pickFile(order, "nope.py")).toBe("handler.py");
    expect(pickFile(order, null)).toBe("handler.py");
    expect(pickFile(["x.py"], null)).toBe("x.py");
    expect(pickFile([], null)).toBeNull();
  });

  it("splits lines without a phantom last one", () => {
    expect(fileLines("a\nb\n")).toEqual(["a", "b"]);
    expect(fileLines("a\nb")).toEqual(["a", "b"]);
    expect(fileLines("")).toEqual([]);
    expect(fileLines("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(fileLines("a\rb")).toEqual(["a", "b"]);
  });
});

const version = (patch: Partial<CodeToolVersion>) =>
  ({ version: 2, status: "validated", uploaded_by_user: "u1", report: {}, ...patch }) as CodeToolVersion;

describe("testSummary", () => {
  it("counts passed tests, or null before they ran", () => {
    const tests = [
      { name: "a", ok: true, problem: null, duration_ms: 5 },
      { name: "b", ok: false, problem: "x", duration_ms: 7 },
    ];
    expect(testSummary({ tests })).toEqual({ passed: 1, total: 2 });
    expect(testSummary({})).toBeNull();
  });
});

describe("canReview", () => {
  const OTHER = "Otro administrador de herramientas debe revisar esta versión.";
  it("lets another admin review, not the uploader", () => {
    expect(canReview(version({}), "u2", false)).toEqual({ blocked: null, self: false, approveBlocked: null });
    expect(canReview(version({}), "u1", false)).toEqual({ blocked: OTHER, self: false, approveBlocked: null });
    expect(canReview(version({ uploaded_by_user: null }), "u2", false)).toEqual({
      blocked: OTHER,
      self: false,
      approveBlocked: null,
    });
  });
  it("lets a super admin try to review their own upload (the backend decides)", () => {
    expect(canReview(version({}), "u1", true)).toEqual({ blocked: null, self: true, approveBlocked: null });
    expect(canReview(version({}), "u2", true)).toEqual({ blocked: null, self: false, approveBlocked: null });
    expect(canReview(version({ uploaded_by_user: null }), "u1", true)).toEqual({
      blocked: OTHER,
      self: false,
      approveBlocked: null,
    });
  });
  it("blocks approving a risky version for non super admins only", () => {
    const risky = version({ report: { super_admin_required: true } });
    expect(canReview(risky, "u2", false)).toEqual({ blocked: null, self: false, approveBlocked: RISKY_NEEDS_SUPER_ADMIN });
    expect(canReview(risky, "u2", true).approveBlocked).toBeNull();
  });
});

describe("retryLabel", () => {
  it("counts the automatic retests", () => {
    expect(retryLabel(1)).toBe("1 reintento automático");
    expect(retryLabel(3)).toBe("3 reintentos automáticos");
  });
});

describe("versionActions", () => {
  it.each([
    ["pending", undefined, { retest: true, approve: false, reject: true, rollback: false }],
    ["failed", undefined, { retest: false, approve: false, reject: true, rollback: false }],
    ["validated", 1, { retest: false, approve: true, reject: true, rollback: false }],
    ["approved", 3, { retest: false, approve: false, reject: false, rollback: true }],
    ["approved", 2, { retest: false, approve: false, reject: false, rollback: false }],
    ["rejected", 1, { retest: false, approve: false, reject: false, rollback: false }],
  ] as const)("%s (active v%s)", (status, active, expected) => {
    expect(versionActions(version({ status }), active)).toEqual(expected);
  });
});
