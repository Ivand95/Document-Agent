// src/admin/agent-prompts/agentPromptLogic.ts
import type {
  AgentPromptCreate,
  AgentPromptSummary,
  AgentPromptVersion,
  PromptAgentKey,
  PromptSource,
  StarterPrompt,
} from "../../utils/api/agentPrompts";

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Line diff (longest common subsequence) from `before` to `after` */
export const diffLines = (before: string, after: string): DiffLine[] => {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "removed", text: a[i++] });
    } else {
      out.push({ kind: "added", text: b[j++] });
    }
  }
  while (i < n) out.push({ kind: "removed", text: a[i++] });
  while (j < m) out.push({ kind: "added", text: b[j++] });
  return out;
};

export type AddendumStatus = "new" | "changed" | "removed" | "same";

export const ADDENDUM_STATUS_LABELS: Record<
  Exclude<AddendumStatus, "same">,
  string
> = {
  new: "nuevo",
  changed: "cambiado",
  removed: "quitado",
};

export interface AddendumDiff {
  role: string;
  status: AddendumStatus;
  /** The version's text (the active one's for a removed role) */
  text: string;
}

export const diffAddenda = (
  active: Record<string, string>,
  version: Record<string, string>,
): AddendumDiff[] =>
  [...new Set([...Object.keys(active), ...Object.keys(version)])]
    .sort()
    .map((role): AddendumDiff => {
      const before = Object.hasOwn(active, role) ? active[role] : null;
      const after = Object.hasOwn(version, role) ? version[role] : null;
      if (after === null)
        return { role, status: "removed", text: before ?? "" };
      if (before === null) return { role, status: "new", text: after };
      return {
        role,
        status: before === after ? "same" : "changed",
        text: after,
      };
    });

const starterKey = (starter: StarterPrompt) =>
  `${starter.text}\u0000${[...starter.roles].sort().join(",")}`;

export const diffStarters = (
  active: readonly StarterPrompt[],
  version: readonly StarterPrompt[],
): { added: StarterPrompt[]; removed: StarterPrompt[] } => {
  const before = new Set(active.map(starterKey));
  const after = new Set(version.map(starterKey));
  return {
    added: version.filter((starter) => !before.has(starterKey(starter))),
    removed: active.filter((starter) => !after.has(starterKey(starter))),
  };
};

/** app/agents/common/prompts.py limits */
export const LIMITS = {
  minInstructions: 20,
  maxInstructions: 20_000,
  maxAddendum: 4_000,
  maxAddenda: 30,
  maxStarters: 20,
  minStarter: 3,
  maxStarter: 200,
  maxNotes: 2_000,
} as const;

export interface AddendumRow {
  /** React key, stable while rows move */
  key: string;
  role: string;
  text: string;
}

export interface StarterRow {
  key: string;
  text: string;
  roles: string[];
}

export interface VersionForm {
  instructions: string;
  addenda: AddendumRow[];
  starters: StarterRow[];
  notes: string;
}

export type VersionContentFields = Pick<
  AgentPromptVersion,
  "instructions" | "role_addenda" | "starter_prompts"
>;

export const EMPTY_CONTENT: VersionContentFields = {
  instructions: "",
  role_addenda: {},
  starter_prompts: [],
};

let rowCounter = 0;
export const newRowKey = () => `row-${++rowCounter}`;

/** The editor's starting point: a version's content (roles sorted; notes describe the new version, so empty) */
export const formFromVersion = (
  version: VersionContentFields | null,
): VersionForm => ({
  instructions: version?.instructions ?? "",
  addenda: Object.entries(version?.role_addenda ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, text]) => ({ key: newRowKey(), role, text })),
  starters: (version?.starter_prompts ?? []).map((starter) => ({
    key: newRowKey(),
    text: starter.text,
    roles: [...starter.roles],
  })),
  notes: "",
});

const cleanRoles = (roles: readonly string[]) =>
  [...new Set(roles.map((role) => role.trim()).filter(Boolean))].sort();

export const bodyFromForm = (
  form: VersionForm,
  activate: boolean,
): AgentPromptCreate => ({
  instructions: form.instructions.trim(),
  role_addenda: Object.fromEntries(
    form.addenda.map((row) => [row.role.trim(), row.text.trim()]),
  ),
  starter_prompts: form.starters.map((row) => ({
    text: row.text.trim(),
    roles: cleanRoles(row.roles),
  })),
  notes: form.notes.trim() || null,
  activate,
});

const contentKey = (content: VersionContentFields) =>
  JSON.stringify([
    content.instructions.trim(),
    Object.entries(content.role_addenda)
      .map(([role, text]) => [role.trim(), text.trim()])
      .sort(([a], [b]) => a.localeCompare(b)),
    content.starter_prompts.map((starter) => [
      starter.text.trim(),
      cleanRoles(starter.roles),
    ]),
  ]);

/** Whether the form's content (notes aside) is the same as the version's */
export const sameContent = (form: VersionForm, version: VersionContentFields) =>
  contentKey(bodyFromForm(form, false)) === contentKey(version);

export interface VersionFormErrors {
  instructions?: string;
  addenda?: string;
  addendaRows: Record<number, string>;
  starters?: string;
  starterRows: Record<number, string>;
  notes?: string;
}

export const NO_ERRORS: VersionFormErrors = {
  addendaRows: {},
  starterRows: {},
};

export const hasErrors = (errors: VersionFormErrors) =>
  !!(
    errors.instructions ||
    errors.addenda ||
    errors.starters ||
    errors.notes
  ) ||
  Object.keys(errors.addendaRows).length > 0 ||
  Object.keys(errors.starterRows).length > 0;

/** The backend's checks (prompts.py validate), so most problems show before saving */
export const validateVersionForm = (form: VersionForm): VersionFormErrors => {
  const errors: VersionFormErrors = { addendaRows: {}, starterRows: {} };
  const instructions = form.instructions.trim().length;
  if (
    instructions < LIMITS.minInstructions ||
    instructions > LIMITS.maxInstructions
  ) {
    errors.instructions = "Entre 20 y 20.000 caracteres.";
  }
  if (form.addenda.length > LIMITS.maxAddenda)
    errors.addenda = "Como máximo 30 roles.";
  const seen = new Set<string>();
  form.addenda.forEach((row, index) => {
    const role = row.role.trim();
    const text = row.text.trim().length;
    if (!role) errors.addendaRows[index] = "Elige un rol.";
    else if (seen.has(role))
      errors.addendaRows[index] = "Este rol ya tiene indicaciones.";
    else if (text < 1 || text > LIMITS.maxAddendum)
      errors.addendaRows[index] = "Entre 1 y 4.000 caracteres.";
    if (role) seen.add(role);
  });
  if (form.starters.length > LIMITS.maxStarters)
    errors.starters = "Como máximo 20 preguntas.";
  form.starters.forEach((row, index) => {
    const text = row.text.trim();
    if (
      text.length < LIMITS.minStarter ||
      text.length > LIMITS.maxStarter ||
      text.includes("\n")
    ) {
      errors.starterRows[index] = "Una línea de 3 a 200 caracteres.";
    }
  });
  if (form.notes.length > LIMITS.maxNotes)
    errors.notes = "Como máximo 2.000 caracteres.";
  return errors;
};

export const moveItem = <T>(
  list: readonly T[],
  index: number,
  delta: number,
): T[] => {
  const target = index + delta;
  const next = [...list];
  if (index < 0 || index >= list.length || target < 0 || target >= list.length)
    return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
};

/** "b, a ,, b" → ["a", "b"] (role keys typed by hand when the role list isn't available) */
export const parseRoleKeys = (text: string) => cleanRoles(text.split(","));

export const sourceLabel = (source: PromptSource) =>
  source === "builtin" ? "código" : "admin";

export const activeVersionLabel = (
  row: Pick<AgentPromptSummary, "active_version" | "active_source">,
) =>
  row.active_version === null
    ? "—"
    : `v${row.active_version} · ${sourceLabel(row.active_source ?? "admin")}`;

export const newVersionPath = (agent: PromptAgentKey, fromId: string | null) =>
  `/admin/agent-prompts/${agent}/new${fromId ? `?from=${encodeURIComponent(fromId)}` : ""}`;

/** activate: newer than the active one (or none is active); rollback: older */
export const versionAction = (
  version: Pick<AgentPromptVersion, "version" | "active">,
  activeVersion: number | null,
): "activate" | "rollback" | null => {
  if (version.active) return null;
  if (activeVersion === null || version.version > activeVersion)
    return "activate";
  return "rollback";
};

/** The answer text of a try, whatever the agent's shape */
export const tryAnswerText = (result: Record<string, unknown>): string => {
  if (typeof result.answer === "string") return result.answer;
  if (
    typeof result.answer === "object" &&
    result.answer !== null &&
    typeof (result.answer as { answer?: unknown }).answer === "string"
  ) {
    return (result.answer as { answer: string }).answer;
  }
  if (typeof result.content === "string") return result.content;
  const content = result.content;
  if (
    content !== null &&
    typeof content === "object" &&
    typeof (content as { answer?: unknown }).answer === "string"
  ) {
    return (content as { answer: string }).answer;
  }
  return "(sin texto)";
};

/** Everything but the text already shown (and agent/version, in the header) */
export const tryDetails = (
  result: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(result).filter(
      ([key, value]) =>
        key !== "agent_key" &&
        key !== "version" &&
        key !== "answer" &&
        !(key === "content" && typeof value === "string"),
    ),
  );

export const tryLimitNote = (agent: PromptAgentKey): string | null =>
  agent === "reports"
    ? "Cuenta para tu límite de informes por hora."
    : agent === "assistant"
      ? "Si responde con un informe, cuenta para tu límite por hora."
      : null;
