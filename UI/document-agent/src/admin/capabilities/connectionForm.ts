import type { AuthType, CapabilityKind } from "../../utils/api/capabilities";

/** app/capabilities/catalog.py SECRET_FIELDS: the secret must have at least one of these */
export const SECRET_FIELDS: Record<AuthType, string[]> = {
  none: [],
  token: ["token"],
  oauth: ["refresh_token", "access_token"],
  dsn: ["dsn", "password"],
};

export const MAX_SECRET_FIELDS = 10;
const MAX_SCOPES = 50;

export interface SecretRow {
  key: string;
  value: string;
}

/** app/capabilities/sql/service.py settings(): a database connection's secret */
const SQL_SECRET_FIELDS = ["username", "password"];

/** The fields proposed for a new secret */
const proposed = (authType: AuthType, kind?: CapabilityKind) =>
  kind === "sql" && authType === "dsn" ? SQL_SECRET_FIELDS : SECRET_FIELDS[authType];

export const initialSecretRows = (authType: AuthType, kind?: CapabilityKind): SecretRow[] =>
  proposed(authType, kind).map((key) => ({ key, value: "" }));

/** The secret to PUT. Rows with neither key nor value are ignored; a proposed field left empty too. */
export const secretPayload = (
  authType: AuthType,
  rows: readonly SecretRow[],
  kind?: CapabilityKind,
): { ok: true; secret: Record<string, string> } | { ok: false; error: string } => {
  const filled = rows.filter((row) => row.value !== "" || (row.key.trim() !== "" && !proposed(authType, kind).includes(row.key.trim())));
  if (filled.some((row) => !row.key.trim())) return { ok: false, error: "Cada valor necesita un nombre de campo." };
  if (filled.some((row) => row.value === "")) return { ok: false, error: "Cada campo necesita un valor." };
  const keys = filled.map((row) => row.key.trim());
  if (new Set(keys).size !== keys.length) return { ok: false, error: "Hay campos repetidos." };
  if (kind === "sql" && (!keys.some((k) => k === "username" || k === "user") || !keys.includes("password"))) {
    return { ok: false, error: "La base de datos necesita usuario (username) y contraseña (password)." };
  }
  if (!filled.length) return { ok: false, error: "Escribe al menos un valor." };
  if (filled.length > MAX_SECRET_FIELDS) return { ok: false, error: `Como máximo ${MAX_SECRET_FIELDS} campos.` };
  const needed = SECRET_FIELDS[authType];
  if (needed.length && !keys.some((key) => needed.includes(key))) {
    return { ok: false, error: `Este tipo necesita al menos uno de: ${needed.join(", ")}.` };
  }
  return { ok: true, secret: Object.fromEntries(filled.map((row) => [row.key.trim(), row.value])) };
};

/** Adds the scopes typed (separated by spaces or commas), without duplicates, up to 50. */
export const addScopes = (scopes: readonly string[], typed: string): string[] => {
  const next = [...scopes];
  for (const scope of typed.split(/[\s,]+/).filter(Boolean)) {
    if (!next.includes(scope) && next.length < MAX_SCOPES) next.push(scope);
  }
  return next;
};
