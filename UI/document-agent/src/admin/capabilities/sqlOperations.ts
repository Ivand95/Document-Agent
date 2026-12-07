import type { Operation, SqlDefinition, SqlDiscoverReport } from "../../utils/api/capabilities";
import { operationNameError } from "./operationForm";
import type { Dialect } from "./sqlForm";

export type SqlOperationType = "builtin" | "query" | "procedure" | "function";

export const SQL_TYPE_LABELS: Record<SqlOperationType, string> = {
  builtin: "Integrada",
  query: "Consulta",
  procedure: "Procedimiento",
  function: "Función",
};

/** app/capabilities/sql/service.py BUILTINS, in this order */
export const SQL_BUILTINS = ["list_tables", "describe_table", "run_query"];
export const QUERY_PREFIX = "query.";

export const sqlOperationType = (op: Operation): SqlOperationType => {
  const type = op.sql?.type;
  if (type === "query" || type === "procedure" || type === "function") return type;
  if (type) return "builtin";
  if (op.operation.startsWith(QUERY_PREFIX)) return "query";
  if (op.operation.startsWith("proc.")) return "procedure";
  if (op.operation.startsWith("func.")) return "function";
  return "builtin";
};

const GROUP: Record<SqlOperationType, number> = { builtin: 0, query: 1, procedure: 2, function: 2 };

export const sortSqlOperations = (ops: readonly Operation[]): Operation[] =>
  [...ops].sort((a, b) => {
    const ga = GROUP[sqlOperationType(a)];
    const gb = GROUP[sqlOperationType(b)];
    if (ga !== gb) return ga - gb;
    if (ga === 0) {
      const ia = SQL_BUILTINS.indexOf(a.operation);
      const ib = SQL_BUILTINS.indexOf(b.operation);
      if (ia !== ib) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    }
    return a.operation.localeCompare(b.operation);
  });

export const isRoutine = (op: Operation) => {
  const type = sqlOperationType(op);
  return type === "procedure" || type === "function";
};

export const isVolatile = (op: Operation) => op.sql?.type === "function" && op.sql.volatility === "volatile";

/** Why the admin can't switch this operation on (switching off is always allowed), or null */
export const toggleBlock = (op: Operation): string | null =>
  isRoutine(op) && !op.read_only && !op.enabled
    ? "Un super administrador debe confirmar antes que es de solo lectura."
    : null;

/** Removes string literals and comments, so their text isn't read as parameters */
const stripLiteralsAndComments = (sql: string) =>
  sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");

/** The parameters a saved query uses (@name in SQL Server, :name in PostgreSQL), first appearance first */
export const queryParameters = (sql: string, dialect: Dialect): string[] => {
  const text = stripLiteralsAndComments(sql);
  const pattern = dialect === "postgres" ? /(?<![:\w]):([A-Za-z_][A-Za-z0-9_]*)/g : /(?<![@\w])@([A-Za-z_][A-Za-z0-9_]*)/g;
  const names: string[] = [];
  for (const match of text.matchAll(pattern)) if (!names.includes(match[1])) names.push(match[1]);
  return names;
};

const propertiesOf = (schema: Record<string, unknown>): Record<string, unknown> => {
  const properties = schema.properties;
  return properties && typeof properties === "object" && !Array.isArray(properties)
    ? (properties as Record<string, unknown>)
    : {};
};

export const schemaProperties = (schema: Record<string, unknown>): string[] => Object.keys(propertiesOf(schema));

export const addMissingParameters = (schema: Record<string, unknown>, names: readonly string[]): Record<string, unknown> => {
  const properties = { ...propertiesOf(schema) };
  for (const name of names) if (!(name in properties)) properties[name] = { type: "string", maxLength: 4000 };
  return { ...schema, type: "object", properties };
};

export const parameterMismatch = (names: readonly string[], schema: Record<string, unknown>) => {
  const declared = schemaProperties(schema);
  return {
    missing: names.filter((name) => !declared.includes(name)),
    unused: declared.filter((name) => !names.includes(name)),
  };
};

export const queryName = (suffix: string) => QUERY_PREFIX + suffix.trim();

export const queryNameError = (suffix: string): string | null =>
  suffix.trim() ? operationNameError(queryName(suffix)) : "Escribe un nombre.";

export const discoverSqlSummary = (report: SqlDiscoverReport, dialect: Dialect): string => {
  const extras: string[] = [];
  if (report.skipped.length) {
    extras.push(`Omitidos: ${report.skipped.map((s) => `${s.procedure} (${s.reason})`).join(", ")}.`);
  }
  if (report.volatile?.length) extras.push(`Volátiles (revisa antes de confirmar): ${report.volatile.join(", ")}.`);
  if (!report.added.length && !report.changed.length && !report.disabled.length) {
    return ["Sin cambios.", ...extras].join(" ");
  }
  const counts =
    dialect === "postgres"
      ? `${report.added.length} funciones nuevas (desactivadas, sin confirmar), ${report.changed.length} cambiadas ` +
        `(desactivadas y sin confirmar de nuevo), ${report.disabled.length} desactivadas porque ya no existen.`
      : `${report.added.length} procedimientos nuevos (desactivados, sin confirmar), ${report.changed.length} cambiados ` +
        `(desactivados y sin confirmar de nuevo), ${report.disabled.length} desactivados porque ya no existen.`;
  return [counts, ...extras].join(" ");
};

/** The read-only "Definición" block of a procedure or function */
export const definitionLines = (definition: SqlDefinition): string[] => {
  if (definition.type !== "procedure" && definition.type !== "function") return [];
  const params = definition.params.map((p) => `${p.name}: ${p.type}${p.max_length ? `(${p.max_length})` : ""}`);
  const lines = [`${definition.schema}.${definition.name}`, ...(params.length ? params : ["Sin parámetros"])];
  if (definition.type === "function") {
    lines.push(`Volatilidad: ${definition.volatility}`, `Devuelve filas: ${definition.returns_set ? "sí" : "no"}`);
  }
  return lines;
};
