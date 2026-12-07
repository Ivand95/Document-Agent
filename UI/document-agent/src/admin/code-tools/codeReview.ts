// src/admin/code-tools/codeReview.ts
import type { CodeToolVersion, VersionReport } from "../../utils/api/codeTools";

export interface ParsedWarning {
  /** null: the warning is not about a line (e.g. allowed_hosts) */
  file: string | null;
  line: number | null;
  text: string;
  raw: string;
}

const LOCATED = /^(\S.*?):(\d+): (.+)$/;

/** "handler.py:12: importa os" → handler.py, 12, "importa os" (app/capabilities/code_tools/package.py _review) */
export const parseWarning = (raw: string): ParsedWarning => {
  const match = LOCATED.exec(raw);
  return match ? { file: match[1], line: Number(match[2]), text: match[3], raw } : { file: null, line: null, text: raw, raw };
};

/** file → line → warning texts, for the viewer's marks */
export const warningsByFile = (warnings: string[]): Record<string, Record<number, string[]>> => {
  const result: Record<string, Record<number, string[]>> = {};
  for (const warning of warnings.map(parseWarning)) {
    if (warning.file === null || warning.line === null) continue;
    const lines = (result[warning.file] ??= {});
    (lines[warning.line] ??= []).push(warning.text);
  }
  return result;
};

// The file a package is read from first: a code tool's manifest and handler, a skill's SKILL.md
const FIRST = ["tool.yaml", "handler.py", "SKILL.md"];

export const fileOrder = (files: Record<string, string>): string[] => {
  const names = Object.keys(files);
  return [...FIRST.filter((name) => names.includes(name)), ...names.filter((name) => !FIRST.includes(name)).sort()];
};

/** The file to show: the requested one if it exists, else handler.py, else the first */
export const pickFile = (order: string[], requested: string | null): string | null => {
  if (requested !== null && order.includes(requested)) return requested;
  if (order.includes("handler.py")) return "handler.py";
  return order[0] ?? null;
};

export const fileLines = (text: string): string[] => {
  if (text === "") return [];
  // Python counts \r\n, \r and \n as line ends: warnings' line numbers follow it
  const lines = text.split(/\r\n|\r|\n/);
  if (/(\r\n|\r|\n)$/.test(text)) lines.pop();
  return lines;
};

export const testSummary = (report: VersionReport): { passed: number; total: number } | null =>
  report.tests ? { passed: report.tests.filter((test) => test.ok).length, total: report.tests.length } : null;

const OTHER_ADMIN = "Otro administrador de herramientas debe revisar esta versión.";

export const RISKY_NEEDS_SUPER_ADMIN =
  "Esta versión usa importaciones o llamadas de riesgo: solo un super admin puede aprobarla.";

export interface ReviewAccess {
  /** Why this admin can't approve or reject the version, or null */
  blocked: string | null;
  /** A super admin reviewing their own upload: only where the backend allows self-approval (testing
   * environments, ALLOW_SUPER_ADMIN_SELF_APPROVAL). The UI can't know: the backend answers 403 otherwise. */
  self: boolean;
  /** Why this admin can't approve it (rejecting is still allowed), or null */
  approveBlocked: string | null;
}

/** Two people review a version (the backend and the database enforce it too), except a super admin's
 * self-review in testing environments. A version with risky imports needs a super admin to approve. */
export const canReview = (
  version: Pick<CodeToolVersion, "uploaded_by_user" | "report">,
  userId: string,
  superAdmin: boolean,
): ReviewAccess => {
  const approveBlocked = version.report.super_admin_required && !superAdmin ? RISKY_NEEDS_SUPER_ADMIN : null;
  if (!version.uploaded_by_user) return { blocked: OTHER_ADMIN, self: false, approveBlocked };
  if (version.uploaded_by_user !== userId) return { blocked: null, self: false, approveBlocked };
  return superAdmin ? { blocked: null, self: true, approveBlocked } : { blocked: OTHER_ADMIN, self: false, approveBlocked };
};

export const retryLabel = (attempts: number) =>
  attempts === 1 ? "1 reintento automático" : `${attempts} reintentos automáticos`;

export interface VersionActions {
  retest: boolean;
  approve: boolean;
  reject: boolean;
  rollback: boolean;
}

/** What the version's state allows (app/capabilities/code_tools/service.py) */
export const versionActions = (version: Pick<CodeToolVersion, "status" | "version">, activeVersion: number | undefined): VersionActions => ({
  retest: version.status === "pending",
  approve: version.status === "validated",
  reject: version.status === "pending" || version.status === "failed" || version.status === "validated",
  rollback: version.status === "approved" && version.version !== activeVersion,
});
