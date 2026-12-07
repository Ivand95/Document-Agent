import { describe, expect, it } from "vitest";
import type { Operation } from "../../utils/api/capabilities";
import {
  addMissingParameters,
  definitionLines,
  discoverSqlSummary,
  isRoutine,
  isVolatile,
  parameterMismatch,
  queryName,
  queryNameError,
  queryParameters,
  schemaProperties,
  sortSqlOperations,
  sqlOperationType,
  toggleBlock,
} from "./sqlOperations";

const op = (operation: string, over: Partial<Operation> = {}): Operation => ({
  capability_id: "c1",
  operation,
  description: "",
  enabled: false,
  read_only: false,
  arg_schema: { type: "object", properties: {} },
  limits: {},
  ...over,
});

const proc = (over: Partial<Operation> = {}) =>
  op("proc.dbo.ventas", {
    sql: { type: "procedure", schema: "dbo", name: "ventas", params: [{ name: "desde", type: "date" }], signature: "x" },
    ...over,
  });

const func = (volatility: string) =>
  op("func.public.f", {
    sql: { type: "function", schema: "public", name: "f", params: [], signature: "y", volatility, returns_set: true },
  });

describe("sqlOperationType", () => {
  it("reads the definition", () => {
    expect(sqlOperationType(op("x", { sql: { type: "run_query" } }))).toBe("builtin");
    expect(sqlOperationType(op("x", { sql: { type: "query", text: "", params: {}, tables: [] } }))).toBe("query");
    expect(sqlOperationType(proc())).toBe("procedure");
    expect(sqlOperationType(func("stable"))).toBe("function");
  });

  it("falls back to the name", () => {
    expect(sqlOperationType(op("list_tables"))).toBe("builtin");
    expect(sqlOperationType(op("query.ventas"))).toBe("query");
    expect(sqlOperationType(op("proc.dbo.x"))).toBe("procedure");
    expect(sqlOperationType(op("func.public.x"))).toBe("function");
    expect(sqlOperationType(op("otra"))).toBe("builtin");
  });
});

describe("sortSqlOperations", () => {
  it("orders built-ins, queries, then routines", () => {
    const sorted = sortSqlOperations([
      op("proc.dbo.b"),
      op("query.z"),
      op("run_query"),
      op("func.public.a"),
      op("list_tables"),
      op("query.a"),
      op("describe_table"),
    ]).map((o) => o.operation);
    expect(sorted).toEqual([
      "list_tables",
      "describe_table",
      "run_query",
      "query.a",
      "query.z",
      "func.public.a",
      "proc.dbo.b",
    ]);
  });
});

describe("routines", () => {
  it("knows routines and volatile functions", () => {
    expect(isRoutine(proc())).toBe(true);
    expect(isRoutine(op("query.a"))).toBe(false);
    expect(isVolatile(func("volatile"))).toBe(true);
    expect(isVolatile(func("stable"))).toBe(false);
    expect(isVolatile(proc())).toBe(false);
  });

  it("blocks enabling an unconfirmed routine", () => {
    const reason = "Un super administrador debe confirmar antes que es de solo lectura.";
    expect(toggleBlock(proc())).toBe(reason);
    expect(toggleBlock(proc({ enabled: true }))).toBeNull();
    expect(toggleBlock(proc({ read_only: true }))).toBeNull();
    expect(toggleBlock(op("query.a"))).toBeNull();
  });
});

describe("queryParameters", () => {
  it("finds SQL Server parameters", () => {
    expect(
      queryParameters("SELECT * FROM dbo.v WHERE a = @desde AND b = @hasta AND c = @desde AND @@ROWCOUNT > 0", "mssql"),
    ).toEqual(["desde", "hasta"]);
  });

  it("ignores literals and comments", () => {
    const sql = "SELECT '@no', 'it''s @no' -- @no\nFROM dbo.t /* @no */ WHERE x = @si";
    expect(queryParameters(sql, "mssql")).toEqual(["si"]);
  });

  it("finds PostgreSQL parameters, not casts", () => {
    expect(queryParameters("SELECT a::text FROM public.t WHERE d >= :desde AND e = :hasta", "postgres")).toEqual([
      "desde",
      "hasta",
    ]);
  });
});

describe("argument schema helpers", () => {
  it("lists properties", () => {
    expect(schemaProperties({ type: "object", properties: { a: {}, b: {} } })).toEqual(["a", "b"]);
    expect(schemaProperties({})).toEqual([]);
  });

  it("adds missing parameters as text", () => {
    const schema = { type: "object", properties: { desde: { type: "string", format: "date" } }, required: ["desde"] };
    expect(addMissingParameters(schema, ["desde", "tienda"])).toEqual({
      type: "object",
      properties: { desde: { type: "string", format: "date" }, tienda: { type: "string", maxLength: 4000 } },
      required: ["desde"],
    });
    expect(addMissingParameters({}, ["a"])).toEqual({
      type: "object",
      properties: { a: { type: "string", maxLength: 4000 } },
    });
  });

  it("compares the SQL and the schema", () => {
    expect(parameterMismatch(["a", "b"], { type: "object", properties: { b: {}, c: {} } })).toEqual({
      missing: ["a"],
      unused: ["c"],
    });
  });
});

describe("query names", () => {
  it("builds and checks the name", () => {
    expect(queryName(" ventas_mes ")).toBe("query.ventas_mes");
    expect(queryNameError("")).toBe("Escribe un nombre.");
    expect(queryNameError("ventas mes")).toBe(
      "Empieza por una letra o un número; hasta 128 caracteres: letras, números, _ . : o -.",
    );
    expect(queryNameError("ventas_mes")).toBeNull();
  });
});

describe("discoverSqlSummary", () => {
  it("summarises a procedure import", () => {
    expect(
      discoverSqlSummary(
        { added: ["proc.dbo.a", "proc.dbo.b"], changed: ["proc.dbo.c"], disabled: [], skipped: [{ procedure: "dbo.x", reason: "tiene parámetros de salida (OUTPUT)" }] },
        "mssql",
      ),
    ).toBe(
      "2 procedimientos nuevos (desactivados, sin confirmar), 1 cambiados (desactivados y sin confirmar de nuevo), 0 desactivados porque ya no existen. Omitidos: dbo.x (tiene parámetros de salida (OUTPUT)).",
    );
  });

  it("names functions and volatile ones", () => {
    expect(
      discoverSqlSummary({ added: ["func.public.f"], changed: [], disabled: ["func.public.g"], skipped: [], volatile: ["func.public.f"] }, "postgres"),
    ).toBe(
      "1 funciones nuevas (desactivadas, sin confirmar), 0 cambiadas (desactivadas y sin confirmar de nuevo), 1 desactivadas porque ya no existen. Volátiles (revisa antes de confirmar): func.public.f.",
    );
  });

  it("says when nothing changed", () => {
    expect(discoverSqlSummary({ added: [], changed: [], disabled: [], skipped: [] }, "mssql")).toBe("Sin cambios.");
    expect(
      discoverSqlSummary({ added: [], changed: [], disabled: [], skipped: [{ procedure: "dbo.x", reason: "r" }] }, "mssql"),
    ).toBe("Sin cambios. Omitidos: dbo.x (r).");
  });
});

describe("definitionLines", () => {
  it("describes a procedure", () => {
    expect(
      definitionLines({
        type: "procedure",
        schema: "dbo",
        name: "ventas",
        params: [{ name: "desde", type: "date" }, { name: "tienda", type: "nvarchar", max_length: 100 }],
        signature: "x",
      }),
    ).toEqual(["dbo.ventas", "desde: date", "tienda: nvarchar(100)"]);
  });

  it("describes a function", () => {
    expect(
      definitionLines({ type: "function", schema: "public", name: "f", params: [], signature: "y", volatility: "stable", returns_set: false }),
    ).toEqual(["public.f", "Sin parámetros", "Volatilidad: stable", "Devuelve filas: no"]);
  });

  it("is empty for other definitions", () => {
    expect(definitionLines({ type: "run_query" })).toEqual([]);
  });
});
