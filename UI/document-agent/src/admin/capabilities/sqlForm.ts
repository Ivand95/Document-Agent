/** The form of a `sql` capability's config (app/capabilities/sql/service.py SQLConfig). */

export type Dialect = "mssql" | "postgres";
export type Encryption = "off" | "request" | "require" | "verify_full";
export type Isolation = "read_uncommitted" | "read_committed" | "snapshot";

export interface NoteRow {
  /** Stable React key */
  rowKey: string;
  key: string;
  text: string;
}

export interface SqlForm {
  dialect: Dialect;
  host: string;
  /** "" = the dialect's default */
  port: string;
  database: string;
  /** One per line */
  schemas: string;
  encryption: Encryption;
  readOnlyIntent: boolean;
  isolation: Isolation;
  timeout: string;
  lockTimeout: string;
  maxRows: string;
  /** One per line */
  maskedColumns: string;
  notes: NoteRow[];
}

export type SqlField = Exclude<keyof SqlForm, "notes"> | "notes";
export type SqlErrors = Partial<Record<SqlField, string>> & { noteRows?: Record<string, string> };

export const DIALECTS: Dialect[] = ["mssql", "postgres"];
export const DIALECT_LABELS: Record<Dialect, string> = { mssql: "SQL Server", postgres: "PostgreSQL" };
export const ENCRYPTION_LABELS: Record<Encryption, string> = {
  off: "Sin cifrar",
  request: "Si el servidor lo admite",
  require: "Obligatorio",
  verify_full: "Obligatorio y verificar certificado",
};
export const ISOLATIONS: Isolation[] = ["read_uncommitted", "read_committed", "snapshot"];
export const ISOLATION_LABELS: Record<Isolation, string> = {
  read_uncommitted: "Lectura no confirmada",
  read_committed: "Lectura confirmada",
  snapshot: "Instantánea",
};

const DEFAULT_PORTS: Record<Dialect, number> = { mssql: 1433, postgres: 5432 };
export const defaultPort = (dialect: Dialect) => DEFAULT_PORTS[dialect];

export const encryptionOptions = (dialect: Dialect): Encryption[] =>
  dialect === "postgres" ? ["off", "request", "require", "verify_full"] : ["off", "request", "require"];

// app/capabilities/sql/service.py and guard.py
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(\\[A-Za-z0-9_$-]{1,16})?$/;
const DATABASE = /^[A-Za-z0-9_][A-Za-z0-9_ .$-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const NOTE_KEY = /^[A-Za-z_][A-Za-z0-9_ ]{0,127}(\.[A-Za-z_][A-Za-z0-9_ ]{0,127}){1,2}$/;
export const MAX_SCHEMAS = 50;
export const MAX_MASKED = 200;
export const MAX_NOTES = 500;
export const MAX_NOTE_TEXT = 1000;

let rowCounter = 0;
export const newNoteRow = (key = "", text = ""): NoteRow => ({ rowKey: `note-${++rowCounter}`, key, text });

export const emptySqlForm = (): SqlForm => ({
  dialect: "mssql",
  host: "",
  port: "",
  database: "",
  schemas: "",
  encryption: "require",
  readOnlyIntent: false,
  isolation: "read_uncommitted",
  timeout: "30",
  lockTimeout: "5000",
  maxRows: "5000",
  maskedColumns: "",
  notes: [],
});

const str = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback: string) => (typeof value === "number" ? String(value) : fallback);
const list = (value: unknown) => (Array.isArray(value) ? value.map(String).join("\n") : "");
const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T =>
  options.includes(value as T) ? (value as T) : fallback;

export const sqlFormFromConfig = (config: Record<string, unknown>): SqlForm => {
  const empty = emptySqlForm();
  const notes =
    config.notes && typeof config.notes === "object" && !Array.isArray(config.notes)
      ? Object.entries(config.notes as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, text]) => newNoteRow(key, String(text)))
      : [];
  return {
    dialect: oneOf(config.dialect, DIALECTS, empty.dialect),
    host: str(config.host, ""),
    port: num(config.port, ""),
    database: str(config.database, ""),
    schemas: list(config.schemas),
    encryption: oneOf(config.encryption, ["off", "request", "require", "verify_full"] as const, empty.encryption),
    readOnlyIntent: config.read_only_intent === true,
    isolation: oneOf(config.isolation, ISOLATIONS, empty.isolation),
    timeout: num(config.timeout_seconds, empty.timeout),
    lockTimeout: num(config.lock_timeout_ms, empty.lockTimeout),
    maxRows: num(config.max_rows, empty.maxRows),
    maskedColumns: list(config.masked_columns),
    notes,
  };
};

export const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const intIn = (value: string, min: number, max: number) => {
  if (!/^\d+$/.test(value.trim())) return false;
  const n = Number(value);
  return n >= min && n <= max;
};

const identifierListError = (
  values: string[],
  max: number,
  words: { many: string; invalid: string; repeated: string },
): string | null => {
  if (values.length > max) return words.many;
  const bad = values.find((v) => !IDENTIFIER.test(v));
  if (bad !== undefined) return `${words.invalid}: ${bad}.`;
  if (new Set(values.map((v) => v.toLowerCase())).size !== values.length) return words.repeated;
  return null;
};

export const validateSqlForm = (form: SqlForm): SqlErrors => {
  const errors: SqlErrors = {};
  const host = form.host.trim();
  if (!host) errors.host = "Escribe el servidor.";
  else if (!HOST.test(host) || host.length > 270) errors.host = "Nombre o dirección, opcionalmente con \\instancia.";
  else if (form.dialect === "postgres" && host.includes("\\")) {
    errors.host = "PostgreSQL no usa \\instancia: indica el servidor y el puerto.";
  }
  if (form.port.trim() && !intIn(form.port, 1, 65535)) {
    errors.port = "Entre 1 y 65535 (vacío: el del tipo de base de datos).";
  }
  if (!DATABASE.test(form.database.trim())) errors.database = "Nombre de base de datos no válido.";
  const schemas = lines(form.schemas);
  if (!schemas.length) errors.schemas = "Indica al menos un esquema.";
  else {
    const problem = identifierListError(schemas, MAX_SCHEMAS, {
      many: `Como máximo ${MAX_SCHEMAS} esquemas.`,
      invalid: "Esquema no válido",
      repeated: "Hay esquemas repetidos.",
    });
    if (problem) errors.schemas = problem;
  }
  if (form.dialect === "mssql" && form.encryption === "verify_full") {
    errors.encryption = "verify_full solo está disponible para PostgreSQL.";
  }
  if (!intIn(form.timeout, 1, 300)) errors.timeout = "Entre 1 y 300 segundos.";
  if (!intIn(form.lockTimeout, 0, 60000)) errors.lockTimeout = "Entre 0 y 60.000 ms.";
  if (!intIn(form.maxRows, 1, 100000)) errors.maxRows = "Entre 1 y 100.000 filas.";
  const masked = identifierListError(lines(form.maskedColumns), MAX_MASKED, {
    many: `Como máximo ${MAX_MASKED} columnas.`,
    invalid: "Columna no válida",
    repeated: "Hay columnas repetidas.",
  });
  if (masked) errors.maskedColumns = masked;
  if (form.notes.length > MAX_NOTES) errors.notes = `Como máximo ${MAX_NOTES} notas.`;
  const noteRows: Record<string, string> = {};
  const seen = new Set<string>();
  for (const row of form.notes) {
    const key = row.key.trim();
    if (!NOTE_KEY.test(key)) noteRows[row.rowKey] = "Usa esquema.tabla o esquema.tabla.columna.";
    else if (seen.has(key)) noteRows[row.rowKey] = "Clave repetida.";
    else if (!row.text.trim()) noteRows[row.rowKey] = "Escribe la nota.";
    else if (row.text.trim().length > MAX_NOTE_TEXT) noteRows[row.rowKey] = "Máximo 1.000 caracteres.";
    seen.add(key);
  }
  if (Object.keys(noteRows).length) errors.noteRows = noteRows;
  return errors;
};

/** The config to send: every SQLConfig key (the backend forbids unknown keys). */
export const sqlConfig = (form: SqlForm): Record<string, unknown> => ({
  dialect: form.dialect,
  host: form.host.trim(),
  port: form.port.trim() ? Number(form.port) : null,
  database: form.database.trim(),
  schemas: lines(form.schemas),
  encryption: form.encryption,
  read_only_intent: form.readOnlyIntent,
  isolation: form.isolation,
  timeout_seconds: Number(form.timeout),
  lock_timeout_ms: Number(form.lockTimeout),
  max_rows: Number(form.maxRows),
  masked_columns: lines(form.maskedColumns),
  notes: Object.fromEntries(form.notes.map((row) => [row.key.trim(), row.text.trim()])),
});

const FIELD_PATTERNS: [RegExp, SqlField][] = [
  [/^host\b/, "host"],
  [/^port\b/, "port"],
  [/^database\b/, "database"],
  [/^schemas\b/, "schemas"],
  [/^encryption\b|verify_full/, "encryption"],
  [/^timeout_seconds\b/, "timeout"],
  [/^lock_timeout_ms\b/, "lockTimeout"],
  [/^max_rows\b/, "maxRows"],
  [/^masked_columns\b/, "maskedColumns"],
  [/^notes\b/, "notes"],
  [/\\instancia/, "host"],
];

/** The SQL field a backend 422 ("config: <loc>: <msg>") is about; null: show it above the form. */
export const sqlErrorField = (detail: string): SqlField | null => {
  const text = detail.replace(/^config:\s*/, "");
  return FIELD_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
};
