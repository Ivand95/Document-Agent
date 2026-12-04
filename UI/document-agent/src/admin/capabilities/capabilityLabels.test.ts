import { describe, expect, it } from "vitest";
import {
  capabilityLink,
  dataClassLowered,
  discoverSummary,
  editableOperationFields,
  GUARD_OPTIONS,
  hintText,
  isUuid,
  parseKindFilter,
  readOnlyLock,
  syncSummary,
} from "./capabilityLabels";

describe("parseKindFilter", () => {
  it("accepts the filter ids and falls back to all", () => {
    expect(parseKindFilter("mcp")).toBe("mcp");
    expect(parseKindFilter("tool")).toBe("tool");
    expect(parseKindFilter("code_tool")).toBe("all");
    expect(parseKindFilter(null)).toBe("all");
  });
});

describe("editableOperationFields", () => {
  it("follows the backend's rules per kind", () => {
    expect([...editableOperationFields("tool")].sort()).toEqual(["enabled", "limits"]);
    expect([...editableOperationFields("mcp")].sort()).toEqual(["enabled", "limits", "read_only"]);
    expect([...editableOperationFields("cli")].sort()).toEqual([
      "arg_schema",
      "description",
      "enabled",
      "limits",
      "read_only",
    ]);
  });
});

describe("readOnlyLock", () => {
  it("only a super admin marks read-only on a write or financial capability; unmarking is free", () => {
    expect(readOnlyLock("write", { read_only: false }, false)).not.toBeNull();
    expect(readOnlyLock("financial", { read_only: false }, true)).toBeNull();
    expect(readOnlyLock("read", { read_only: false }, false)).toBeNull();
    expect(readOnlyLock("write", { read_only: true }, false)).toBeNull();
  });
});

describe("dataClassLowered", () => {
  it("compares from public (least) to sensitive (most)", () => {
    expect(dataClassLowered("internal", "sensitive")).toBe(true);
    expect(dataClassLowered("sensitive", "public")).toBe(false);
    expect(dataClassLowered("internal", "internal")).toBe(false);
  });
});

describe("capabilityLink", () => {
  it("opens the detail, a prompt tool's or code tool's own screen when that area is open", () => {
    expect(capabilityLink({ id: "c1", kind: "mcp" }, [])).toBe("/admin/capabilities/c1");
    expect(capabilityLink({ id: "c1", kind: "prompt_tool" }, ["prompt_tools"])).toBe("/admin/prompt-tools/c1");
    expect(capabilityLink({ id: "c1", kind: "prompt_tool" }, ["capabilities"])).toBeNull();
    expect(capabilityLink({ id: "c1", kind: "skill" }, ["capabilities"])).toBe("/admin/capabilities/c1");
    expect(capabilityLink({ id: "c1", kind: "code_tool" }, ["code_tools"])).toBe("/admin/code-tools/c1");
    expect(capabilityLink({ id: "c1", kind: "code_tool" }, ["capabilities"])).toBe("/admin/capabilities/c1");
  });
});

describe("summaries", () => {
  it("summarises a native sync", () => {
    expect(syncSummary({ added: ["a"], updated: ["b", "c"], missing: [] })).toBe("1 nuevas, 2 actualizadas.");
    expect(syncSummary({ added: [], updated: [], missing: ["old_tool"] })).toBe(
      "0 nuevas, 0 actualizadas. Ya no están en el código: old_tool.",
    );
  });

  it("summarises a discovery", () => {
    const text = discoverSummary({
      found: 3,
      added: ["a"],
      changed: ["b"],
      disabled: ["b"],
      missing: [],
      skipped: [{ tool: "bad name", reason: "nombre no válido" }],
      hints: {},
    });
    expect(text).toContain("3 herramientas encontradas");
    expect(text).toContain("1 nuevas (desactivadas)");
    expect(text).toContain("Se desactivaron porque cambiaron o desaparecieron: b");
    expect(text).toContain("Omitidas: bad name (nombre no válido)");
  });

  it("describes the server's hints", () => {
    expect(hintText({ read_only_hint: true, destructive_hint: false })).toBe("el servidor la declara de solo lectura");
    expect(hintText({ destructive_hint: true })).toBe("el servidor avisa de que puede modificar datos");
    expect(hintText({})).toBe("");
  });
});

describe("isUuid", () => {
  it("tells ids from keys", () => {
    expect(isUuid("0b6f2f5e-3c1a-4c55-9a2b-1d2e3f4a5b6c")).toBe(true);
    expect(isUuid("github_mcp")).toBe(false);
  });
});

describe("GUARD_OPTIONS", () => {
  it("uses ids the backend accepts", () => {
    expect(GUARD_OPTIONS.map((g) => g.id)).toEqual(["meta_ads", "gohighlevel"]);
    for (const g of GUARD_OPTIONS) expect(g.id).toMatch(/^[a-z][a-z0-9_]{1,40}$/);
  });
});
