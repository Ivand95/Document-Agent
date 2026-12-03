import type { Permission, PermissionAction, ResourceType, Role } from "../../../utils/api/rbac";
import { WILDCARD, roleLock, type CellValue } from "./matrixModel";

export interface MatrixResource {
  type: ResourceType;
  id: string;
  action: PermissionAction;
}

export interface ResourceRow {
  role: Role;
  /** The role's rule on this resource */
  rule: Permission | null;
  value: CellValue;
  /** The role's "*" rule on the type, if any (shown, edited in the role's own matrix) */
  wildcard: Permission | null;
  /** Why the admin can't change this role, or null */
  lockReason: string | null;
}

const onResource = (rule: Permission, resource: MatrixResource) =>
  rule.resource_type === resource.type && rule.action === resource.action;

/** One row per role, in the roles' order. */
export const buildResourceRows = (
  roles: readonly Role[],
  rules: readonly Permission[],
  resource: MatrixResource,
  superAdmin: boolean,
): ResourceRow[] =>
  roles.map((role) => {
    const mine = rules.filter(
      (rule) => rule.subject_type === "role" && rule.subject_id === role.id && onResource(rule, resource),
    );
    const rule = mine.find((r) => r.resource_id === resource.id) ?? null;
    return {
      role,
      rule,
      value: rule ? rule.effect : "none",
      wildcard: mine.find((r) => r.resource_id === WILDCARD) ?? null,
      lockReason: roleLock(role, superAdmin),
    };
  });

/** Users with a direct rule on the resource (or on every resource of its type). */
export const directUserCount = (rules: readonly Permission[], resource: MatrixResource): number =>
  new Set(
    rules
      .filter(
        (rule) =>
          rule.subject_type === "user" &&
          onResource(rule, resource) &&
          (rule.resource_id === resource.id || rule.resource_id === WILDCARD),
      )
      .map((rule) => rule.subject_id),
  ).size;

/** Runs `change` on one subject's rules and keeps everyone else's as they are. */
export const withSubject = (
  rules: readonly Permission[],
  subjectId: string,
  change: (mine: Permission[]) => Permission[],
): Permission[] => [
  ...rules.filter((rule) => rule.subject_id !== subjectId),
  ...change(rules.filter((rule) => rule.subject_id === subjectId)),
];
