import { describe, expect, it } from "vitest";
import type { Permission, Role } from "../../../utils/api/rbac";
import { buildResourceRows, directUserCount, withSubject } from "./resourceModel";

const role = (id: string, key = id): Role => ({
  id,
  key,
  name: key,
  description: null,
  is_system: false,
  manager_assignable: false,
  created_at: "",
  created_by: "",
  updated_at: null,
  updated_by: null,
});

const rule = (over: Partial<Permission>): Permission => ({
  id: "p1",
  subject_type: "role",
  subject_id: "r1",
  resource_type: "capability",
  resource_id: "github",
  action: "use",
  effect: "allow",
  constraints: {},
  ...over,
});

const resource = { type: "capability" as const, id: "github", action: "use" as const };

describe("buildResourceRows", () => {
  it("gives each role its rule on the resource and its wildcard rule", () => {
    const rules = [
      rule({}),
      rule({ id: "p2", subject_id: "r2", resource_id: "*", effect: "deny" }),
      rule({ id: "p3", subject_id: "r2", resource_id: "other" }),
      rule({ id: "p4", subject_id: "r2", action: "configure" }),
    ];
    const rows = buildResourceRows([role("r1"), role("r2")], rules, resource, false);
    expect(rows.map((r) => [r.role.id, r.value, r.wildcard?.effect ?? null])).toEqual([
      ["r1", "allow", null],
      ["r2", "none", "deny"],
    ]);
  });

  it("locks the super_admin role for everyone but a super admin", () => {
    expect(buildResourceRows([role("s", "super_admin")], [], resource, false)[0].lockReason).not.toBeNull();
    expect(buildResourceRows([role("s", "super_admin")], [], resource, true)[0].lockReason).toBeNull();
  });
});

describe("directUserCount", () => {
  it("counts users with a direct rule on the resource or its wildcard", () => {
    const rules = [
      rule({ subject_type: "user", subject_id: "u1" }),
      rule({ subject_type: "user", subject_id: "u1", resource_id: "*" }),
      rule({ subject_type: "user", subject_id: "u2", resource_id: "*" }),
      rule({ subject_type: "user", subject_id: "u3", resource_id: "other" }),
    ];
    expect(directUserCount(rules, resource)).toBe(2);
  });
});

describe("withSubject", () => {
  it("applies a change to one subject's rules only", () => {
    const rules = [rule({}), rule({ id: "p2", subject_id: "r2" })];
    const next = withSubject(rules, "r2", (mine) => mine.map((r) => ({ ...r, effect: "deny" as const })));
    expect(next.find((r) => r.id === "p1")?.effect).toBe("allow");
    expect(next.find((r) => r.id === "p2")?.effect).toBe("deny");
  });
});
