import { describe, expect, it } from "vitest";
import { IMPLEMENTED, firstAreaPath, scopeLabel, visibleAreas, visibleGroups, type AdminArea } from "./areas";

const ALL: ReadonlySet<AdminArea> = new Set<AdminArea>([
  "users", "rbac", "audit", "capabilities", "prompt_tools", "code_tools", "skills", "models", "ingestion",
]);

describe("visibleAreas", () => {
  it("shows the Prompts de agentes area in this build, after Skills", () => {
    expect(IMPLEMENTED.has("agent_prompts")).toBe(true);
    expect(visibleAreas(["models", "agent_prompts", "skills"]).map((a) => a.path)).toEqual([
      "skills",
      "agent-prompts",
      "models",
    ]);
  });

  it("shows the Herramientas de prompt area in this build", () => {
    expect(IMPLEMENTED.has("prompt_tools")).toBe(true);
    expect(visibleAreas(["prompt_tools"]).map((a) => a.path)).toEqual(["prompt-tools"]);
  });

  it("shows the Modelos area in this build", () => {
    expect(IMPLEMENTED.has("models")).toBe(true);
    expect(visibleAreas(["models"]).map((a) => a.path)).toEqual(["models"]);
  });

  it("keeps only areas that are both granted and implemented, in sidebar order", () => {
    const implemented = new Set<AdminArea>(["ingestion", "users"]);
    expect(visibleAreas(["ingestion", "rbac", "users"], implemented).map((a) => a.id)).toEqual([
      "users",
      "ingestion",
    ]);
  });

  it("ignores admin areas the UI does not know", () => {
    expect(visibleAreas(["unknown_area"], ALL)).toEqual([]);
  });

  it("shows the Herramientas de código area in this build, after Herramientas de prompt", () => {
    expect(IMPLEMENTED.has("code_tools")).toBe(true);
    expect(visibleAreas(["code_tools", "prompt_tools"]).map((a) => a.path)).toEqual(["prompt-tools", "code-tools"]);
  });

  it("shows the Skills area in this build, after Herramientas de código in Herramientas e IA", () => {
    expect(IMPLEMENTED.has("skills")).toBe(true);
    expect(visibleAreas(["models", "skills", "code_tools"]).map((a) => a.path)).toEqual(["code-tools", "skills", "models"]);
    expect(visibleGroups(["skills"]).map((g) => g.label)).toEqual(["Herramientas e IA"]);
  });
});

describe("visibleGroups", () => {
  it("drops groups with no visible area", () => {
    const groups = visibleGroups(["users"], ALL);
    expect(groups.map((g) => g.label)).toEqual(["Personas"]);
    expect(groups[0].areas.map((a) => a.id)).toEqual(["users"]);
  });

  it("orders groups Personas, Herramientas e IA, Datos", () => {
    const groups = visibleGroups(["ingestion", "models", "audit"], ALL);
    expect(groups.map((g) => g.label)).toEqual(["Personas", "Herramientas e IA", "Datos"]);
  });
});

describe("firstAreaPath", () => {
  it("returns the path of the first visible area", () => {
    expect(firstAreaPath(["ingestion", "prompt_tools"], ALL)).toBe("/admin/prompt-tools");
  });

  it("returns null when nothing is visible", () => {
    expect(firstAreaPath(["users"], new Set<AdminArea>(["ingestion"]))).toBeNull();
  });
});

describe("scopeLabel", () => {
  it("names super admins first", () => {
    expect(scopeLabel(["super_admin", "admin"], { limited: false, departments: [] })).toBe("Super admin · Global");
  });

  it("lists a department admin's departments", () => {
    expect(scopeLabel(["department_admin"], { limited: true, departments: ["Marketing", "Comercial"] })).toBe(
      "Gerente · Marketing, Comercial",
    );
  });

  it("says when a department admin has no department", () => {
    expect(scopeLabel(["department_admin"], { limited: true, departments: [] })).toBe("Gerente · sin departamento");
  });

  it("is global for everyone else, including admins without the users area", () => {
    expect(scopeLabel(["admin"], { limited: false, departments: [] })).toBe("Admin · Global");
    expect(scopeLabel(["tool_admin"], null)).toBe("Admin · Global");
  });
});
