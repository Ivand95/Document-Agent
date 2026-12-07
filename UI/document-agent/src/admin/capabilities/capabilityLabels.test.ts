import { describe, expect, it } from "vitest";
import {
  capabilityLink,
  dataClassLowered,
  discoverSummary,
  editableOperationFields,
  guardHint,
  guardLocked,
  guardOptions,
  hintText,
  isUuid,
  KIND_FILTERS,
  KIND_LABELS,
  parseKindFilter,
  readOnlyLock,
  sqlConnectionWarning,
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

describe("guards", () => {
  const guards = [
    { id: "gohighlevel", label: "GoHighLevel", loaded: true, classifies_tools: true },
    { id: "meta_ads", label: "Meta Ads", loaded: false, classifies_tools: true },
    { id: "plain", label: "plain", loaded: true, classifies_tools: false },
  ];

  it("lists the guards and disables the ones that didn't load", () => {
    expect(guardOptions(guards, undefined, "")).toEqual([
      { id: "gohighlevel", label: "GoHighLevel (gohighlevel)", disabled: false },
      { id: "meta_ads", label: "Meta Ads (meta_ads) (no disponible)", disabled: true },
      { id: "plain", label: "plain (plain)", disabled: false },
    ]);
  });

  it("keeps a saved guard selectable even if it didn't load", () => {
    expect(guardOptions(guards, "meta_ads", "meta_ads")[1]).toEqual({
      id: "meta_ads",
      label: "Meta Ads (meta_ads) (no disponible)",
      disabled: false,
    });
  });

  it("adds saved or chosen guards the backend doesn't list", () => {
    expect(guardOptions(guards, "old", "other").slice(3)).toEqual([
      { id: "old", label: "old (no reconocido)", disabled: false },
      { id: "other", label: "other (no reconocido)", disabled: false },
    ]);
  });

  it("without the list (it failed) offers only the saved guard, without judging it", () => {
    expect(guardOptions(null, "meta_ads", "meta_ads")).toEqual([{ id: "meta_ads", label: "meta_ads", disabled: false }]);
    expect(guardOptions(null, undefined, "")).toEqual([]);
  });

  it("locks a saved guard for non super admins", () => {
    expect(guardLocked("meta_ads", false)).toBe("Solo un super admin puede cambiar o quitar el guard.");
    expect(guardLocked("meta_ads", true)).toBeNull();
    expect(guardLocked("", false)).toBeNull();
    expect(guardLocked(undefined, false)).toBeNull();
  });

  it("explains what the chosen guard does", () => {
    expect(guardHint(guards, "")).toBe("Sin guard, las herramientas nuevas llegan sin marcar como lectura.");
    expect(guardHint(guards, "gohighlevel")).toBe(
      "Comprueba los argumentos de cada llamada y deja que el descubrimiento marque como lectura las herramientas que reconoce.",
    );
    expect(guardHint(guards, "plain")).toBe(
      "Comprueba los argumentos de cada llamada. No marca herramientas como lectura al descubrirlas.",
    );
    expect(guardHint(null, "x")).toBe(
      "Comprueba los argumentos de cada llamada. No marca herramientas como lectura al descubrirlas.",
    );
  });
});

describe("sql kind", () => {
  it("has a label and a filter after CLI", () => {
    expect(KIND_LABELS.sql).toBe("Base de datos");
    const ids = KIND_FILTERS.map((f) => f.id);
    expect(ids.indexOf("sql")).toBe(ids.indexOf("cli") + 1);
    expect(KIND_FILTERS.find((f) => f.id === "sql")?.label).toBe("Bases de datos");
    expect(parseKindFilter("sql")).toBe("sql");
  });
});

describe("sqlConnectionWarning", () => {
  const c = (status: string) => ({ status }) as { status: "unchecked" | "ok" | "error" | "disabled" };
  it("is fine with exactly one non-disabled connection", () => {
    expect(sqlConnectionWarning([c("ok"), c("disabled")])).toBe(false);
  });
  it("warns with zero or several", () => {
    expect(sqlConnectionWarning([])).toBe(true);
    expect(sqlConnectionWarning([c("disabled")])).toBe(true);
    expect(sqlConnectionWarning([c("ok"), c("unchecked")])).toBe(true);
  });
});

describe("editableOperationFields for sql", () => {
  const base = { capability_id: "c", description: "", enabled: false, read_only: false, arg_schema: {}, limits: {} };
  it("depends on the operation type", () => {
    expect([...editableOperationFields("sql", { ...base, operation: "run_query" })].sort()).toEqual(["enabled", "limits"]);
    expect([...editableOperationFields("sql", { ...base, operation: "query.a" })].sort()).toEqual([
      "arg_schema",
      "description",
      "enabled",
      "limits",
    ]);
    expect([...editableOperationFields("sql", { ...base, operation: "proc.dbo.a" })].sort()).toEqual([
      "arg_schema",
      "description",
      "enabled",
      "limits",
      "read_only",
    ]);
    expect([...editableOperationFields("sql")].sort()).toEqual(["enabled", "limits"]);
  });
});
