import type {
  AuthType,
  CapabilityGuard,
  CapabilityKind,
  ConnectionStatus,
  DataClass,
  DiscoverReport,
  Operation,
  Risk,
  SyncReport,
} from "../../utils/api/capabilities";
import type { AdminArea } from "../areas";
import type { BadgeTone } from "../components/StatusBadge";
import { sqlOperationType } from "./sqlOperations";

export const KIND_LABELS: Record<CapabilityKind, string> = {
  tool: "Nativa",
  skill: "Skill",
  cli: "CLI",
  mcp: "MCP",
  prompt_tool: "Herramienta de prompt",
  code_tool: "Herramienta de código",
  sql: "Base de datos",
};

export type KindFilter = CapabilityKind | "all";

/** Spec §6.1, in this order. */
export const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "mcp", label: "MCP" },
  { id: "cli", label: "CLI" },
  { id: "sql", label: "Bases de datos" },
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
export const editableOperationFields = (kind: CapabilityKind, operation?: Operation): ReadonlySet<OperationField> => {
  const fields = new Set<OperationField>(["enabled", "limits"]);
  if (kind === "mcp" || kind === "cli") fields.add("read_only");
  if (kind === "cli") {
    fields.add("description");
    fields.add("arg_schema");
  }
  if (kind === "sql" && operation) {
    const type = sqlOperationType(operation);
    if (type !== "builtin") {
      fields.add("description");
      fields.add("arg_schema");
    }
    if (type === "procedure" || type === "function") fields.add("read_only");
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

export interface GuardOption {
  id: string;
  label: string;
  disabled: boolean;
}

/** The guard select's options (besides «Ninguno»). guards null: the list failed to load. A guard that
 * didn't load is disabled (naming it refuses every call) unless it is the saved one. */
export const guardOptions = (
  guards: readonly CapabilityGuard[] | null,
  saved: string | undefined,
  chosen: string,
): GuardOption[] => {
  const list = guards ?? [];
  const options: GuardOption[] = list.map((guard) => ({
    id: guard.id,
    label: `${guard.label} (${guard.id})${guard.loaded ? "" : " (no disponible)"}`,
    disabled: !guard.loaded && guard.id !== saved,
  }));
  for (const id of new Set([saved, chosen])) {
    if (id && !list.some((guard) => guard.id === id)) {
      options.push({ id, label: guards === null ? id : `${id} (no reconocido)`, disabled: false });
    }
  }
  return options;
};

export const GUARD_LOCKED = "Solo un super admin puede cambiar o quitar el guard.";

/** Changing or removing a saved guard is super_admin-only (the backend refuses it too) */
export const guardLocked = (saved: string | undefined, superAdmin: boolean): string | null =>
  saved && !superAdmin ? GUARD_LOCKED : null;

export const guardHint = (guards: readonly CapabilityGuard[] | null, chosen: string): string => {
  if (!chosen) return "Sin guard, las herramientas nuevas llegan sin marcar como lectura.";
  return guards?.find((guard) => guard.id === chosen)?.classifies_tools
    ? "Comprueba los argumentos de cada llamada y deja que el descubrimiento marque como lectura las herramientas que reconoce."
    : "Comprueba los argumentos de cada llamada. No marca herramientas como lectura al descubrirlas.";
};

/** A database needs exactly one connection that isn't disabled (app/capabilities/sql/service.py) */
export const sqlConnectionWarning = (connections: readonly { status: ConnectionStatus }[]): boolean =>
  connections.filter((c) => c.status !== "disabled").length !== 1;
