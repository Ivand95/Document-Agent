import type {
  AuthType,
  CapabilityKind,
  ConnectionStatus,
  DataClass,
  DiscoverReport,
  Risk,
  SyncReport,
} from "../../utils/api/capabilities";
import type { AdminArea } from "../areas";
import type { BadgeTone } from "../components/StatusBadge";

export const KIND_LABELS: Record<CapabilityKind, string> = {
  tool: "Nativa",
  skill: "Skill",
  cli: "CLI",
  mcp: "MCP",
  prompt_tool: "Herramienta de prompt",
  code_tool: "Herramienta de código",
};

export type KindFilter = CapabilityKind | "all";

/** Spec §6.1, in this order. */
export const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "mcp", label: "MCP" },
  { id: "cli", label: "CLI" },
  { id: "tool", label: "Nativas" },
  { id: "prompt_tool", label: "Herramientas de prompt" },
  { id: "skill", label: "Skills" },
];

export const parseKindFilter = (value: string | null): KindFilter =>
  KIND_FILTERS.find((filter) => filter.id === value)?.id ?? "all";

export const RISKS: Risk[] = ["read", "write", "financial"];

export const RISK_LABELS: Record<Risk, string> = {
  read: "🟢 Lectura",
  write: "🟡 Escritura",
  financial: "🔴 Financiero",
};

/** From least to most restricted, like the backend's DATA_CLASSES */
export const DATA_CLASSES: DataClass[] = ["public", "internal", "sensitive"];

export const DATA_CLASS_LABELS: Record<DataClass, string> = {
  public: "Pública",
  internal: "Interna",
  sensitive: "Sensible",
};

export const dataClassLowered = (next: DataClass, current: DataClass) =>
  DATA_CLASSES.indexOf(next) < DATA_CLASSES.indexOf(current);

export const AUTH_TYPES: AuthType[] = ["none", "token", "oauth", "dsn"];

export const AUTH_TYPE_LABELS: Record<AuthType, string> = {
  none: "Sin autenticación",
  token: "Token",
  oauth: "OAuth",
  dsn: "Cadena de conexión (DSN)",
};

export const CONNECTION_STATUS: Record<ConnectionStatus, { label: string; tone: BadgeTone }> = {
  unchecked: { label: "Sin comprobar", tone: "muted" },
  ok: { label: "Correcta", tone: "ok" },
  error: { label: "Error", tone: "error" },
  disabled: { label: "Desactivada", tone: "muted" },
};

export type OperationField = "enabled" | "limits" | "read_only" | "description" | "arg_schema";

/** What the backend lets an admin change on an operation of this kind. */
export const editableOperationFields = (kind: CapabilityKind): ReadonlySet<OperationField> => {
  const fields = new Set<OperationField>(["enabled", "limits"]);
  if (kind === "mcp" || kind === "cli") fields.add("read_only");
  if (kind === "cli") {
    fields.add("description");
    fields.add("arg_schema");
  }
  return fields;
};

/** Why the admin can't mark this operation read-only, or null. */
export const readOnlyLock = (risk: Risk, operation: { read_only: boolean }, superAdmin: boolean): string | null =>
  !operation.read_only && risk !== "read" && !superAdmin
    ? "Solo un super administrador puede marcar como de solo lectura una operación de una capacidad de escritura o financiera."
    : null;

/** Where a row of the list leads: the detail (skills too), or a prompt / code tool's own screen when that
 * area is open (a prompt tool without it: nowhere). */
export const capabilityLink = (
  capability: { id: string; kind: CapabilityKind },
  openAreas: readonly AdminArea[],
): string | null => {
  if (capability.kind === "prompt_tool") {
    return openAreas.includes("prompt_tools") ? `/admin/prompt-tools/${capability.id}` : null;
  }
  if (capability.kind === "code_tool" && openAreas.includes("code_tools")) return `/admin/code-tools/${capability.id}`;
  return `/admin/capabilities/${capability.id}`;
};

export const syncSummary = (report: SyncReport): string => {
  const base = `${report.added.length} nuevas, ${report.updated.length} actualizadas.`;
  return report.missing.length ? `${base} Ya no están en el código: ${report.missing.join(", ")}.` : base;
};

export const discoverSummary = (report: DiscoverReport): string => {
  const parts = [
    `${report.found} herramientas encontradas: ${report.added.length} nuevas (desactivadas), ` +
      `${report.changed.length} cambiadas, ${report.missing.length} ya no existen en el servidor.`,
  ];
  if (report.disabled.length) {
    parts.push(`Se desactivaron porque cambiaron o desaparecieron: ${report.disabled.join(", ")}.`);
  }
  if (report.skipped.length) {
    parts.push(`Omitidas: ${report.skipped.map((s) => `${s.tool} (${s.reason})`).join(", ")}.`);
  }
  return parts.join(" ");
};

/** The server's own hints about a tool, for the admin to judge (never trusted by the backend). */
export const hintText = (hint: { read_only_hint?: boolean; destructive_hint?: boolean }): string =>
  [
    hint.read_only_hint ? "el servidor la declara de solo lectura" : null,
    hint.destructive_hint ? "el servidor avisa de que puede modificar datos" : null,
  ]
    .filter(Boolean)
    .join("; ");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string) => UUID.test(value);

/** app/capabilities/guards.py BUILTIN. Fija hasta que el backend la exponga. */
export const GUARD_OPTIONS: { id: string; label: string }[] = [
  { id: "meta_ads", label: "Meta Ads" },
  { id: "gohighlevel", label: "GoHighLevel" },
];
