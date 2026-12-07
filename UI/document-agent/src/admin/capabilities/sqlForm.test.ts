import { describe, expect, it } from "vitest";
import {
  defaultPort,
  emptySqlForm,
  encryptionOptions,
  lines,
  sqlConfig,
  sqlErrorField,
  sqlFormFromConfig,
  validateSqlForm,
  type SqlForm,
} from "./sqlForm";

const valid = (over: Partial<SqlForm> = {}): SqlForm => ({
  ...emptySqlForm(),
  host: "sql01.empresa.local",
  database: "ERP",
  schemas: "dbo\nventas",
  ...over,
});

describe("emptySqlForm", () => {
  it("has the backend defaults", () => {
    expect(emptySqlForm()).toEqual({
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
  });
});

describe("sqlFormFromConfig", () => {
  it("reads a saved config", () => {
    const form = sqlFormFromConfig({
      dialect: "postgres",
      host: "pg",
      port: 5433,
      database: "app",
      schemas: ["public", "rrhh"],
      encryption: "verify_full",
      read_only_intent: true,
      isolation: "snapshot",
      timeout_seconds: 60,
      lock_timeout_ms: 0,
      max_rows: 100,
      masked_columns: ["cedula"],
      notes: { "rrhh.empleado": "Uno por persona", "public.a": "x" },
    });
    expect(form).toMatchObject({
      dialect: "postgres",
      host: "pg",
      port: "5433",
      database: "app",
      schemas: "public\nrrhh",
      encryption: "verify_full",
      readOnlyIntent: true,
      isolation: "snapshot",
      timeout: "60",
      lockTimeout: "0",
      maxRows: "100",
      maskedColumns: "cedula",
    });
    expect(form.notes.map((n) => [n.key, n.text])).toEqual([
      ["public.a", "x"],
      ["rrhh.empleado", "Uno por persona"],
    ]);
    expect(new Set(form.notes.map((n) => n.rowKey)).size).toBe(2);
  });

  it("falls back to the defaults", () => {
    const form = sqlFormFromConfig({});
    expect({ ...form, notes: [] }).toEqual(emptySqlForm());
  });
});

describe("lines", () => {
  it("trims and drops empty lines", () => {
    expect(lines(" a \n\n b\n")).toEqual(["a", "b"]);
  });
});

describe("validateSqlForm", () => {
  it("accepts a valid form", () => {
    expect(validateSqlForm(valid())).toEqual({});
  });

  it("checks the host", () => {
    expect(validateSqlForm(valid({ host: "" })).host).toBe("Escribe el servidor.");
    expect(validateSqlForm(valid({ host: "a b" })).host).toBe("Nombre o dirección, opcionalmente con \\instancia.");
    expect(validateSqlForm(valid({ host: "sql01\\PROD" })).host).toBeUndefined();
    expect(validateSqlForm(valid({ dialect: "postgres", host: "pg\\x" })).host).toBe(
      "PostgreSQL no usa \\instancia: indica el servidor y el puerto.",
    );
  });

  it("checks the port", () => {
    expect(validateSqlForm(valid({ port: "1433" })).port).toBeUndefined();
    expect(validateSqlForm(valid({ port: "0" })).port).toBe("Entre 1 y 65535 (vacío: el del tipo de base de datos).");
    expect(validateSqlForm(valid({ port: "70000" })).port).toBeDefined();
    expect(validateSqlForm(valid({ port: "1.5" })).port).toBeDefined();
  });

  it("checks the database", () => {
    expect(validateSqlForm(valid({ database: "" })).database).toBe("Nombre de base de datos no válido.");
    expect(validateSqlForm(valid({ database: "Mi BD.1$" })).database).toBeUndefined();
    expect(validateSqlForm(valid({ database: "-x" })).database).toBeDefined();
  });

  it("checks the schemas", () => {
    expect(validateSqlForm(valid({ schemas: "" })).schemas).toBe("Indica al menos un esquema.");
    expect(validateSqlForm(valid({ schemas: "dbo\n1x" })).schemas).toBe("Esquema no válido: 1x.");
    expect(validateSqlForm(valid({ schemas: "dbo\nDBO" })).schemas).toBe("Hay esquemas repetidos.");
    const many = Array.from({ length: 51 }, (_, i) => `s${i}`).join("\n");
    expect(validateSqlForm(valid({ schemas: many })).schemas).toBe("Como máximo 50 esquemas.");
  });

  it("rejects verify_full on SQL Server", () => {
    expect(validateSqlForm(valid({ encryption: "verify_full" })).encryption).toBe(
      "verify_full solo está disponible para PostgreSQL.",
    );
    expect(validateSqlForm(valid({ dialect: "postgres", encryption: "verify_full" })).encryption).toBeUndefined();
  });

  it("checks the ranges", () => {
    expect(validateSqlForm(valid({ timeout: "0" })).timeout).toBe("Entre 1 y 300 segundos.");
    expect(validateSqlForm(valid({ timeout: "301" })).timeout).toBeDefined();
    expect(validateSqlForm(valid({ lockTimeout: "0" })).lockTimeout).toBeUndefined();
    expect(validateSqlForm(valid({ lockTimeout: "60001" })).lockTimeout).toBe("Entre 0 y 60.000 ms.");
    expect(validateSqlForm(valid({ maxRows: "" })).maxRows).toBe("Entre 1 y 100.000 filas.");
    expect(validateSqlForm(valid({ maxRows: "100000" })).maxRows).toBeUndefined();
  });

  it("checks the masked columns", () => {
    expect(validateSqlForm(valid({ maskedColumns: "cedula\ntelefono" })).maskedColumns).toBeUndefined();
    expect(validateSqlForm(valid({ maskedColumns: "a-b" })).maskedColumns).toBe("Columna no válida: a-b.");
    expect(validateSqlForm(valid({ maskedColumns: "a\nA" })).maskedColumns).toBe("Hay columnas repetidas.");
    const many = Array.from({ length: 201 }, (_, i) => `c${i}`).join("\n");
    expect(validateSqlForm(valid({ maskedColumns: many })).maskedColumns).toBe("Como máximo 200 columnas.");
  });

  it("checks each note", () => {
    const errors = validateSqlForm(
      valid({
        notes: [
          { rowKey: "a", key: "dbo.cliente", text: "ok" },
          { rowKey: "b", key: "cliente", text: "x" },
          { rowKey: "c", key: "dbo.cliente.nif", text: "" },
          { rowKey: "d", key: "dbo.cliente", text: "y" },
          { rowKey: "e", key: "dbo.t", text: "z".repeat(1001) },
        ],
      }),
    );
    expect(errors.noteRows).toEqual({
      b: "Usa esquema.tabla o esquema.tabla.columna.",
      c: "Escribe la nota.",
      d: "Clave repetida.",
      e: "Máximo 1.000 caracteres.",
    });
    expect(errors.notes).toBeUndefined();
  });

  it("limits the number of notes", () => {
    const notes = Array.from({ length: 501 }, (_, i) => ({ rowKey: `r${i}`, key: `dbo.t${i}`, text: "x" }));
    expect(validateSqlForm(valid({ notes })).notes).toBe("Como máximo 500 notas.");
  });
});

describe("sqlConfig", () => {
  it("builds the whole config", () => {
    expect(
      sqlConfig(
        valid({
          schemas: " dbo \n\nventas",
          maskedColumns: "cedula\n",
          notes: [{ rowKey: "a", key: " dbo.cliente ", text: " Clientes " }],
        }),
      ),
    ).toEqual({
      dialect: "mssql",
      host: "sql01.empresa.local",
      port: null,
      database: "ERP",
      schemas: ["dbo", "ventas"],
      encryption: "require",
      read_only_intent: false,
      isolation: "read_uncommitted",
      timeout_seconds: 30,
      lock_timeout_ms: 5000,
      max_rows: 5000,
      masked_columns: ["cedula"],
      notes: { "dbo.cliente": "Clientes" },
    });
  });

  it("sends a typed port as a number", () => {
    expect(sqlConfig(valid({ port: "1500" })).port).toBe(1500);
  });
});

describe("sqlErrorField", () => {
  it("maps backend messages to fields", () => {
    expect(sqlErrorField("config: host: servidor no válido")).toBe("host");
    expect(sqlErrorField("config: schemas.0: nombre no válido: '1x'")).toBe("schemas");
    expect(sqlErrorField("config: timeout_seconds: Input should be less than or equal to 300")).toBe("timeout");
    expect(sqlErrorField("config: lock_timeout_ms: x")).toBe("lockTimeout");
    expect(sqlErrorField("config: max_rows: x")).toBe("maxRows");
    expect(sqlErrorField("config: masked_columns: hay nombres repetidos")).toBe("maskedColumns");
    expect(sqlErrorField("config: notes: nota no válida")).toBe("notes");
    expect(sqlErrorField("config: port: x")).toBe("port");
    expect(sqlErrorField("config: database: x")).toBe("database");
    expect(sqlErrorField("config: verify_full solo está disponible para PostgreSQL")).toBe("encryption");
    expect(sqlErrorField("config: PostgreSQL no usa instancias con nombre (\\instancia): indica el servidor")).toBe("host");
    expect(sqlErrorField("config: No se puede registrar la base de datos de la propia aplicación (Supabase)")).toBeNull();
  });
});

describe("options", () => {
  it("offers verify_full only on PostgreSQL", () => {
    expect(encryptionOptions("mssql")).toEqual(["off", "request", "require"]);
    expect(encryptionOptions("postgres")).toEqual(["off", "request", "require", "verify_full"]);
  });

  it("knows the default ports", () => {
    expect(defaultPort("mssql")).toBe(1433);
    expect(defaultPort("postgres")).toBe(5432);
  });
});
