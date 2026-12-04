import { describe, expect, it } from "vitest";
import {
  ACTION_LABELS,
  CATEGORIES,
  actionLabel,
  actorLabel,
  categoryPrefix,
  detailsView,
  isCategoryId,
  isHighlighted,
  outcomeLabel,
  outcomeTone,
  reportOwnerLink,
  resourceLink,
  resourceTypeLabel,
  skillLink,
} from "./auditLabels";

describe("actionLabel", () => {
  it("translates known actions and shows unknown ones as they are", () => {
    expect(actionLabel("role.assign")).toBe("Rol asignado");
    expect(actionLabel("access.denied")).toBe("Acceso denegado");
    expect(actionLabel("something.new")).toBe("something.new");
    expect(actionLabel("constructor")).toBe("constructor");
  });

  it("labels the MCP actions", () => {
    expect(actionLabel("capability.discover")).toBe("Operaciones descubiertas");
    expect(actionLabel("connection.oauth_start")).toBe("Autorización OAuth iniciada");
    expect(actionLabel("connection.oauth_connect")).toBe("Autorización OAuth completada");
  });
});

describe("CATEGORIES", () => {
  it("has a category for code tools", () => {
    expect(categoryPrefix("code_tools")).toBe("code_tool.");
  });

  it("puts every labelled action in exactly one category", () => {
    for (const action of Object.keys(ACTION_LABELS)) {
      const matching = CATEGORIES.filter((category) => category.prefixes.some((prefix) => action.startsWith(prefix)));
      expect(matching.map((category) => category.id), action).toHaveLength(1);
    }
  });

  it("joins a category's prefixes for action_prefix", () => {
    expect(categoryPrefix("rbac")).toBe("role.,permission.,mapping.");
    expect(categoryPrefix("access")).toBe("access.");
  });

  it("recognises category ids", () => {
    expect(isCategoryId("models")).toBe(true);
    expect(isCategoryId("nope")).toBe(false);
    expect(isCategoryId(null)).toBe(false);
  });
});

describe("outcome", () => {
  it("labels and colours the outcome", () => {
    expect(outcomeLabel("ok")).toBe("Correcto");
    expect(outcomeLabel("denied")).toBe("Denegado");
    expect(outcomeLabel("weird")).toBe("weird");
    expect(outcomeTone("ok")).toBe("ok");
    expect(outcomeTone("denied")).toBe("error");
    expect(outcomeTone("error")).toBe("error");
    expect(outcomeTone("weird")).toBe("warn");
  });

  it("highlights failures and denied accesses", () => {
    expect(isHighlighted({ action: "role.create", outcome: "ok" })).toBe(false);
    expect(isHighlighted({ action: "provider.check", outcome: "error" })).toBe(true);
    expect(isHighlighted({ action: "access.denied", outcome: "ok" })).toBe(true);
  });
});

describe("actorLabel", () => {
  it("prefers the stored actor, then the id, then 'Sistema'", () => {
    expect(actorLabel({ actor: "ana@x.com", user_id: "u1" })).toBe("ana@x.com");
    expect(actorLabel({ actor: null, user_id: "u1" })).toBe("u1");
    expect(actorLabel({ actor: null, user_id: null })).toBe("Sistema");
  });
});

describe("resources", () => {
  it("labels resource types", () => {
    expect(resourceTypeLabel("user")).toBe("Usuario");
    expect(resourceTypeLabel("admin_area")).toBe("Área de administración");
    expect(resourceTypeLabel("other")).toBe("other");
    expect(resourceTypeLabel(null)).toBe("—");
  });

  it("links only to screens that exist and the admin can open", () => {
    expect(resourceLink("user", "u 1", ["users"])).toBe("/admin/users/u%201");
    expect(resourceLink("user", "u1", ["audit"])).toBeNull();
    expect(resourceLink("role", "r1", ["users"])).toBeNull();
    expect(resourceLink("role", "r1", ["rbac"])).toBe("/admin/rbac/roles/r1");
    expect(resourceLink("model", "gpt", [])).toBeNull();
    expect(resourceLink(null, "u1", ["users"])).toBeNull();
    expect(resourceLink("user", null, ["users"])).toBeNull();
  });

  it("links a capability by its key once the area is open", () => {
    expect(resourceLink("capability", "github_mcp", ["capabilities"])).toBe("/admin/capabilities/github_mcp");
    expect(resourceLink("capability", "github_mcp", [])).toBeNull();
  });

  it("links a model by its ref and a provider to the providers screen", () => {
    expect(resourceLink("model", "openrouter:vendor/m", ["models"])).toBe("/admin/models/openrouter%3Avendor%2Fm");
    expect(resourceLink("provider", "openrouter", ["models"])).toBe("/admin/models/providers");
    expect(resourceLink("provider", "openrouter", [])).toBeNull();
  });
});

describe("detailsView", () => {
  it("is empty without details", () => {
    expect(detailsView({})).toEqual({ kind: "empty" });
    expect(detailsView(null)).toEqual({ kind: "empty" });
  });

  it("lists flat details as key-value pairs", () => {
    expect(detailsView({ role: "audio_user", enabled: true, count: 3, note: null })).toEqual({
      kind: "pairs",
      pairs: [
        ["role", "audio_user"],
        ["enabled", "sí"],
        ["count", "3"],
        ["note", "—"],
      ],
    });
  });

  it("shows nested details as JSON", () => {
    const details = { changes: { enabled: false } };
    expect(detailsView(details)).toEqual({ kind: "json", text: JSON.stringify(details, null, 2) });
  });
});

describe("report downloads", () => {
  it("are labelled", () => {
    expect(actionLabel("report.download")).toBe("Descarga de informe");
    expect(resourceTypeLabel("report")).toBe("Informe");
  });

  it("link to the owner's reports tab when the admin can open it", () => {
    const entry = { action: "report.download", details: { owner: "u 1" } };
    expect(reportOwnerLink(entry, ["users"], ["users", "reports"])).toBe("/admin/users/u%201?tab=reports");
    expect(reportOwnerLink(entry, ["audit"], ["audit", "reports"])).toBeNull();
    expect(reportOwnerLink(entry, ["users"], ["users"])).toBeNull();
    expect(reportOwnerLink({ action: "report.download", details: {} }, ["users"], ["users", "reports"])).toBeNull();
    expect(reportOwnerLink({ action: "user.update", details: { owner: "u1" } }, ["users"], ["users", "reports"])).toBeNull();
  });
});

describe("skill actions", () => {
  it("are labelled", () => {
    expect(actionLabel("skill.upload")).toBe("Versión de skill subida");
    expect(actionLabel("skill.activate")).toBe("Versión de skill activada");
    expect(actionLabel("skill.rollback")).toBe("Skill restaurado a una versión anterior");
    expect(actionLabel("skill.load")).toBe("Skill cargado por el agente");
  });
});

describe("skillLink", () => {
  it("opens the skill by key with the skills area", () => {
    expect(skillLink({ action: "skill.activate", resource_id: "informe mensual" }, ["skills"])).toBe(
      "/admin/skills/informe%20mensual",
    );
    expect(skillLink({ action: "skill.activate", resource_id: "x" }, ["capabilities"])).toBeNull();
    expect(skillLink({ action: "capability.update", resource_id: "x" }, ["skills"])).toBeNull();
    expect(skillLink({ action: "skill.upload", resource_id: null }, ["skills"])).toBeNull();
  });
});
