"""SQL databases (WP9): the guard, the config, stored procedures (discovery, super_admin certification, the
always-rolled-back transaction), saved queries, free queries behind a feature, masking, and the admin API.

SQL Server is replaced by FakeServer (a stand-in for pymssql): no database is reached.
"""
import asyncio
import os
import re
import random
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from cryptography.fernet import Fernet  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402
from capabilities import gateway, registry  # noqa: E402
from capabilities.gateway import CapabilityError  # noqa: E402
import sqlglot  # noqa: E402
from capabilities.sql import guard, mssql, postgres  # noqa: E402
from capabilities.sql import service as sql_service  # noqa: E402
from rbac import service  # noqa: E402
from log_capture import assert_nothing_leaked, captured_logs  # noqa: E402
from rbac_fixtures import FakeRBAC, rule  # noqa: E402

KEY = Fernet.generate_key().decode()
PASSWORD = "Pw-SECRET-123"
CONFIG = {"host": "sql01.coop.local", "database": "Coop", "schemas": ["rpt"], "masked_columns": ["Cedula"],
          "notes": {"rpt.vPrestamos": "Un préstamo por fila", "rpt.vPrestamos.Monto": "En pesos (DOP)"}}
PROCEDURES = [("rpt", "usp_Desembolsos", "Desembolsos por mes"), ("rpt", "usp_ConSalida", None)]
PARAMETERS = [("rpt", "usp_Desembolsos", "@Desde", "date", 3, False, False),
              ("rpt", "usp_Desembolsos", "@Sucursal", "nvarchar", 100, False, False),
              ("rpt", "usp_ConSalida", "@Total", "int", 4, True, False)]


# --- A fake SQL Server -----------------------------------------------------------------------------------


class FakeServer:
    """Answers statements by their text. responses: [(text it contains, result sets | exception)]; a result
    set is (columns, rows). commits: texts whose statement ends the transaction (@@TRANCOUNT 0)."""

    def __init__(self):
        self.responses, self.commits = [], set()
        self.statements, self.connections, self.rollbacks = [], [], 0
        self.procedures, self.parameters = list(PROCEDURES), list(PARAMETERS)

    def answer(self, text, sets):
        self.responses.insert(0, (text, sets))

    def connect(self, **kwargs):
        if kwargs.get("password") != PASSWORD:
            raise Exception((18456, b"Login failed for user 'lector'."))
        self.connections.append(kwargs)
        return FakeConnection(self)

    def respond(self, statement):
        if "FROM sys.procedures p" in statement and "sys.parameters" not in statement:
            return [(["schema", "name", "description"], self.procedures)]
        if "FROM sys.parameters" in statement:
            return [(["s", "p", "n", "t", "l", "o", "tt"], self.parameters)]
        for text, sets in self.responses:
            if text in statement:
                if isinstance(sets, Exception):
                    raise sets
                return sets
        return [(["n"], [(1,)])]


class FakeConnection:
    def __init__(self, server):
        self.server, self.trancount, self.closed = server, 0, False

    def cursor(self):
        return FakeCursor(self)

    def close(self):
        self.closed = True


class FakeCursor:
    def __init__(self, connection):
        self.connection, self.server, self.sets = connection, connection.server, []

    @property
    def description(self):
        return [(c, None) for c in self.sets[0][0]] if self.sets else None

    def execute(self, statement, params=None):
        self.server.statements.append((statement, params))
        if "BEGIN TRANSACTION" in statement:
            self.connection.trancount, self.sets = 1, []
        elif statement == "SELECT @@TRANCOUNT":
            self.sets = [(["c"], [(self.connection.trancount,)])]
        elif statement.startswith("IF @@TRANCOUNT"):
            if self.connection.trancount:
                self.server.rollbacks += 1
            self.connection.trancount, self.sets = 0, []
        else:
            self.sets = [(cols, list(rows)) for cols, rows in self.server.respond(statement)]
            if any(text in statement for text in self.server.commits):
                self.connection.trancount = 0

    def fetchmany(self, n):
        rows = self.sets[0][1][:n]
        self.sets[0] = (self.sets[0][0], self.sets[0][1][n:])
        return rows

    def fetchone(self):
        rows = self.fetchmany(1)
        return rows[0] if rows else None

    def nextset(self):
        self.sets = self.sets[1:]
        return bool(self.sets) or None


# --- Guard and config ---------------------------------------------------------------------------------------


class GuardTest(unittest.TestCase):
    def ok(self, sql, **kwargs):
        return guard.check(sql, {"rpt", "dbo"}, "Coop", **kwargs)

    def test_reads_are_accepted_and_capped(self):
        sql, tables = self.ok("SELECT a, COUNT(*) n FROM rpt.v1 WITH (NOLOCK) GROUP BY a", max_rows=100)
        self.assertTrue(sql.startswith("SELECT TOP 100 a, COUNT(*) AS n FROM rpt.v1"))
        self.assertEqual(tables, ["rpt.v1"])
        self.assertIn("TOP 5", self.ok("SELECT TOP 5 a FROM rpt.v1", max_rows=100)[0])
        self.assertIn("TOP 100", self.ok("SELECT TOP 500 a FROM rpt.v1", max_rows=100)[0])
        cte, tables = self.ok("WITH c AS (SELECT a FROM rpt.v1) SELECT * FROM c")
        self.assertEqual(tables, ["rpt.v1"])
        self.assertEqual(self.ok("SELECT a FROM rpt.v1 UNION SELECT b FROM rpt.v2")[1], ["rpt.v1", "rpt.v2"])
        self.assertEqual(self.ok("SELECT * FROM Coop.rpt.v1")[1], ["rpt.v1"])  # its own database, by name
        self.assertEqual(self.ok("SELECT a FROM t")[1], ["dbo.t"])  # no schema: dbo
        self.assertEqual(self.ok("SELECT x FROM rpt.v WHERE y = @desde", parameters=["desde"])[1], ["rpt.v"])

    def test_comments_are_dropped(self):
        sql, _ = self.ok("SELECT a FROM rpt.v1 /* ; DELETE FROM rpt.v1 */ -- x")
        self.assertNotIn("DELETE", sql)

    def test_refusals(self):
        refused = [
            "", "SELECT 1; DROP TABLE rpt.v1", "UPDATE rpt.v1 SET a = 1", "DELETE FROM rpt.v1",
            "INSERT INTO rpt.v1 VALUES (1)", "SELECT a INTO rpt.copia FROM rpt.v1", "SELECT a INTO #t FROM rpt.v1",
            "EXEC rpt.usp_x", "EXECUTE sp_executesql N'SELECT 1'", "SELECT * FROM OPENROWSET('a', 'b', 'c')",
            "SELECT * FROM OPENQUERY(srv, 'SELECT 1')", "SELECT * FROM srv.Coop.rpt.v1", "SELECT * FROM Otra.rpt.v1",
            "SELECT * FROM sys.objects", "SELECT * FROM otro.v1", "SELECT @@VERSION", "SELECT a FROM rpt.v WHERE b = @x",
            "SELECT xp_cmdshell('dir')", "WAITFOR DELAY '00:00:10'", "TRUNCATE TABLE rpt.v1", "SELECT * FROM #temp",
            "SELECT * FROM ##global", "SELECT * FROM rpt.#x", "SELECT * FROM otro.fn_x(1)",
            "x" * (guard.MAX_SQL_CHARS + 1),
        ]
        for sql in refused:
            with self.assertRaises(guard.Refused, msg=sql[:60]):
                self.ok(sql)

    def test_identifiers(self):
        self.assertEqual(guard.quoted("rpt", "usp_X"), "[rpt].[usp_X]")
        for bad in ("rpt]; DROP", "a b", "", "1abc"):
            with self.assertRaises(ValueError):
                guard.quoted(bad, "x")


class ConfigTest(unittest.TestCase):
    def test_defaults_and_refusals(self):
        config = sql_service.validate_config(CONFIG)
        self.assertEqual((config["port"], config["encryption"], config["isolation"], config["max_rows"]),
                         (1433, "require", "read_uncommitted", 5000))
        self.assertEqual(sql_service.validate_config({**CONFIG, "host": "sql01\\REPORTES"})["host"], "sql01\\REPORTES")
        for bad in ({**CONFIG, "schemas": []}, {**CONFIG, "schemas": ["rpt; drop"]}, {**CONFIG, "host": "a b"},
                    {**CONFIG, "password": "x"}, {**CONFIG, "isolation": "serializable"},
                    {**CONFIG, "notes": {"tabla": "sin esquema"}}, {**CONFIG, "schemas": ["rpt", "RPT"]},
                    {k: v for k, v in CONFIG.items() if k != "database"}):
            with self.assertRaises(ValueError, msg=bad):
                sql_service.validate_config(bad)

    def test_parameter_types(self):
        self.assertEqual(sql_service.parameter_schema("int")["type"], "integer")
        self.assertEqual(sql_service.parameter_schema("nvarchar", 100)["maxLength"], 50)
        self.assertEqual(sql_service.parameter_schema("varchar", -1)["maxLength"], 4000)
        self.assertEqual(sql_service.parameter_schema("money"), {"type": "number"})
        self.assertIsNone(sql_service.parameter_schema("varbinary"))

    def test_values(self):
        import datetime
        import decimal

        self.assertEqual(mssql.value(decimal.Decimal("10.00")), 10)
        self.assertEqual(mssql.value(decimal.Decimal("10.25")), 10.25)
        self.assertEqual(mssql.value(datetime.date(2026, 1, 2)), "2026-01-02")
        self.assertEqual(mssql.value(b"\x00\x01"), "<binario, 2 bytes>")


# --- Capability, API and calls ------------------------------------------------------------------------------


class SqlCase(unittest.TestCase):
    config = CONFIG

    def setUp(self):
        patcher = mock.patch.dict(os.environ, {"APP_ENV": "test", "CAPABILITY_SECRET_KEY": KEY})
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in ("ADMIN_DEPARTMENTS", "AUDIO_ALLOWED_DEPARTMENTS", "RBAC_LEGACY_ENV"):
            os.environ.pop(name, None)
        self.rbac = FakeRBAC().install(self)
        self.server = FakeServer()
        patcher = mock.patch.object(mssql, "_driver", lambda: self.server)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = TestClient(main.app)
        self.admin = self.rbac.headers("Tecnología")
        self.super = self.rbac.headers("Marketing", roles=["super_admin"])
        r = self.client.post("/admin/capabilities", json={"key": "core", "kind": "sql", "name": "Core bancario",
                                                          "config": self.config}, headers=self.admin)
        self.assertEqual(r.status_code, 201, r.text)
        self.cap = r.json()
        connection = self.client.post(f"/admin/capabilities/{self.cap['id']}/connections",
                                      json={"name": "lector", "auth_type": "dsn"}, headers=self.admin).json()
        self.connection = connection
        r = self.client.put(f"/admin/capabilities/connections/{connection['id']}/secret",
                            json={"secret": {"username": "lector", "password": PASSWORD}}, headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        registry.update_capability(registry.get_capability(self.cap["id"]), {"enabled": True}, "test")

    def path(self, operation=""):
        base = f"/admin/capabilities/{self.cap['id']}"
        return f"{base}/operations/{operation}" if operation else base

    def discover(self, headers=None):
        r = self.client.post(f"{self.path()}/discover", headers=headers or self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def certify(self, operation="proc.rpt.usp_Desembolsos"):
        r = self.client.patch(self.path(operation), json={"read_only": True}, headers=self.super)
        self.assertEqual(r.status_code, 200, r.text)
        r = self.client.patch(self.path(operation), json={"enabled": True}, headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)

    def enable(self, *operations):
        for operation in operations:
            registry.update_operation(self.cap["id"], operation, {"enabled": True}, "test")

    def user(self, features=(), **constraints):
        rules = [rule("capability", "core", **constraints)] + [rule("feature", f) for f in features]
        claims = self.rbac.claims("Marketing", rules=rules)
        return service.access_for(claims["user_id"]), claims

    def call(self, access, claims, operation, args):
        return asyncio.run(gateway.call(access, claims, "core", operation, args))

    def ran(self):
        """The statements sent, without the session set-up and the rollback."""
        return [(s, p) for s, p in self.server.statements
                if "BEGIN TRANSACTION" not in s and "@@TRANCOUNT" not in s]


class AdminTest(SqlCase):
    def test_creation_adds_the_built_in_operations(self):
        ops = {o["operation"]: o for o in registry.list_operations(self.cap["id"])}
        self.assertEqual(set(ops), set(sql_service.BUILTINS))
        self.assertTrue(all(o["read_only"] and not o["enabled"] for o in ops.values()))
        self.assertEqual(ops["list_tables"]["arg_schema"]["properties"]["schema"]["enum"], ["rpt"])
        r = self.client.patch(self.path(), json={"config": {**CONFIG, "schemas": ["rpt", "fin"]}}, headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(registry.get_operation(self.cap["id"], "list_tables")["arg_schema"]["properties"]["schema"]
                         ["enum"], ["rpt", "fin"])
        self.assertEqual(self.client.patch(self.path("run_query"), json={"read_only": False},
                                           headers=self.super).status_code, 400)
        self.assertEqual(self.client.delete(self.path("run_query"), headers=self.admin).status_code, 400)

    def test_secrets_never_in_config(self):
        r = self.client.post("/admin/capabilities", json={"key": "otra", "kind": "sql", "name": "Otra",
                                                          "config": {**CONFIG, "password": "x"}}, headers=self.admin)
        self.assertEqual(r.status_code, 422)

    def test_health_check(self):
        self.server.answer("SERVERPROPERTY", [(["v", "db"], [("16.0.1000.6", "Coop")])])
        r = self.client.post(f"/admin/capabilities/connections/{self.connection['id']}/check", headers=self.admin)
        self.assertEqual((r.json()["status"], r.json()["status_detail"]), ("ok", "Conectado a Coop (SQL Server 16.0.1000.6)"))
        sent = self.server.connections[-1]
        self.assertEqual((sent["server"], sent["database"], sent["encryption"], sent["autocommit"]),
                         ("sql01.coop.local", "Coop", "require", True))
        registry.set_secret(registry.get_connection(self.connection["id"]), {"username": "lector", "password": "bad"},
                            "t")
        r = self.client.post(f"/admin/capabilities/connections/{self.connection['id']}/check", headers=self.admin)
        self.assertEqual(r.json()["status"], "error")
        self.assertNotIn("bad", r.json()["status_detail"])

    def test_discovery_and_certification(self):
        report = self.discover()
        self.assertEqual(report["added"], ["proc.rpt.usp_Desembolsos"])
        self.assertEqual(report["skipped"], [{"procedure": "rpt.usp_ConSalida",
                                              "reason": "tiene parámetros de salida (OUTPUT)"}])
        op = registry.get_operation(self.cap["id"], "proc.rpt.usp_Desembolsos")
        self.assertEqual((op["enabled"], op["read_only"]), (False, False))
        self.assertEqual(op["arg_schema"]["properties"]["Desde"]["pattern"], sql_service._DATE)
        self.assertEqual(op["arg_schema"]["properties"]["Sucursal"]["maxLength"], 50)
        self.assertIn("Desembolsos por mes", op["description"])
        path = self.path("proc.rpt.usp_Desembolsos")
        # Only a super_admin confirms that it only reads; it can't be enabled before
        self.assertEqual(self.client.patch(path, json={"read_only": True}, headers=self.admin).status_code, 403)
        self.assertEqual(self.client.patch(path, json={"enabled": True}, headers=self.admin).status_code, 409)
        self.certify()
        # An admin narrows the schema, never adds an argument
        narrowed = {"type": "object", "properties": {"Desde": op["arg_schema"]["properties"]["Desde"]},
                    "required": ["Desde"], "additionalProperties": False}
        self.assertEqual(self.client.patch(path, json={"arg_schema": narrowed}, headers=self.admin).status_code, 200)
        wider = {**narrowed, "properties": {**narrowed["properties"], "Otro": {"type": "string"}}}
        self.assertEqual(self.client.patch(path, json={"arg_schema": wider}, headers=self.admin).status_code, 422)
        self.assertEqual(self.client.patch(path, json={"sql": "SELECT 1"}, headers=self.admin).status_code, 400)
        # Its parameters change upstream: back to disabled and not read-only
        self.server.parameters[1] = ("rpt", "usp_Desembolsos", "@Sucursal", "int", 4, False, False)
        self.assertEqual(self.discover()["changed"], ["proc.rpt.usp_Desembolsos"])
        op = registry.get_operation(self.cap["id"], "proc.rpt.usp_Desembolsos")
        self.assertEqual((op["enabled"], op["read_only"], op["arg_schema"]["properties"]["Sucursal"]["type"]),
                         (False, False, "integer"))
        # It disappears: disabled
        self.certify()
        self.server.procedures, self.server.parameters = [], []
        self.assertEqual(self.discover()["disabled"], ["proc.rpt.usp_Desembolsos"])
        actions = [a[0] for a in self.rbac.audit]
        self.assertIn("capability.discover", actions)

    def test_saved_queries(self):
        body = {"operation": "query.cartera", "description": "Cartera por sucursal desde una fecha",
                "arg_schema": {"type": "object", "properties": {"desde": {"type": "string", "format": "date"}},
                               "required": ["desde"]},
                "sql": "SELECT Sucursal, SUM(Monto) AS Total FROM rpt.vPrestamos WHERE Fecha >= @desde "
                       "AND Nombre LIKE '%a%' GROUP BY Sucursal"}
        r = self.client.post(self.path() + "/operations", json=body, headers=self.admin)
        self.assertEqual(r.status_code, 201, r.text)
        self.assertEqual((r.json()["read_only"], r.json()["sql"]["params"]), (True, {"desde": "date"}))
        for bad in ({**body, "operation": "cartera"}, {**body, "operation": "query.x", "sql": "DELETE FROM rpt.v"},
                    {**body, "operation": "query.y", "sql": "SELECT * FROM rpt.v WHERE a = @otro"},
                    {**body, "operation": "query.z", "sql": "SELECT * FROM fin.v"}):
            self.assertEqual(self.client.post(self.path() + "/operations", json=bad, headers=self.admin).status_code,
                             422, bad["operation"])
        self.assertEqual(self.client.patch(self.path("query.cartera"), json={"sql": "SELECT 1; DROP TABLE x"},
                                           headers=self.admin).status_code, 422)
        self.assertEqual(self.client.patch(self.path("query.cartera"), json={"read_only": False},
                                           headers=self.admin).status_code, 400)
        self.enable("query.cartera")
        self.server.answer("rpt.vPrestamos", [(["Sucursal", "Total"], [("Centro", 1500)])])
        access, claims = self.user()
        result = self.call(access, claims, "query.cartera", {"desde": "2026-01-01"})
        self.assertIn('"Total"', result.text)
        statement, params = self.ran()[-1]
        self.assertTrue(statement.startswith("DECLARE @desde date = %(desde)s; SELECT TOP 5000"))
        self.assertIn("LIKE '%%a%%'", statement)  # literal % escaped for the driver's substitution
        self.assertEqual(params, {"desde": "2026-01-01"})
        self.assertEqual(self.client.delete(self.path("query.cartera"), headers=self.admin).status_code, 204)

    def test_saved_query_and_routine_can_be_tested_before_enabling(self):
        body = {"operation": "query.cartera", "description": "Cartera",
                "arg_schema": {"type": "object", "properties": {"desde": {"type": "string"}}, "required": ["desde"]},
                "sql": "SELECT Sucursal, Monto FROM rpt.vPrestamos WHERE Fecha >= @desde"}
        self.assertEqual(self.client.post(self.path() + "/operations", json=body, headers=self.admin).status_code, 201)
        self.server.answer("rpt.vPrestamos", [(["Sucursal", "Monto"], [("Centro", i) for i in range(30)])])
        test = self.path("query.cartera") + "/test"
        # It shows real data: a capabilities admin also needs `use` on the database (a super_admin doesn't)
        self.assertEqual(self.client.post(test, json={"args": {"desde": "2026-01-01"}},
                                          headers=self.admin).status_code, 403)
        user_admin = self.rbac.headers("Tecnología", rules=[rule("capability", "core")])
        r = self.client.post(test, json={"args": {"desde": "2026-01-01"}, "max_rows": 5}, headers=user_admin)
        self.assertEqual(r.status_code, 200, r.text)
        result = r.json()
        self.assertTrue(result["ok"])
        self.assertFalse(registry.get_operation(self.cap["id"], "query.cartera")["enabled"])  # still disabled
        self.assertEqual(len(result["output"]["result_sets"][0]["rows"]), 5)
        self.assertIn("TOP 5", self.ran()[-1][0])
        self.assertEqual(self.rbac.audit[-1][0], "operation.test")
        self.assertNotIn("Centro", repr(self.rbac.audit[-1]))  # never the output
        # Bad arguments come back as a failed test, not an HTTP error
        r = self.client.post(test, json={"args": {}}, headers=self.super)
        self.assertEqual((r.status_code, r.json()["ok"], r.json()["error"]["code"]), (200, False, "bad_arguments"))
        # Built-ins are not tested here; more than 20 rows is refused
        self.assertEqual(self.client.post(self.path("list_tables") + "/test", json={}, headers=self.super).status_code,
                         400)
        self.assertEqual(self.client.post(test, json={"args": {"desde": "x"}, "max_rows": 21},
                                          headers=self.super).status_code, 422)
        # A routine not yet marked read-only: super_admin only
        self.discover()
        proc = self.path("proc.rpt.usp_Desembolsos") + "/test"
        self.assertEqual(self.client.post(proc, json={"args": {"Desde": "2026-01-01"}},
                                          headers=user_admin).status_code, 403)
        self.server.answer("usp_Desembolsos", [(["Mes", "Monto"], [("2026-01", 100)])])
        r = self.client.post(proc, json={"args": {"Desde": "2026-01-01"}}, headers=self.super)
        self.assertEqual((r.status_code, r.json()["ok"]), (200, True), r.text)


class CallTest(SqlCase):
    def setUp(self):
        super().setUp()
        self.discover()
        self.certify()
        self.server.answer("usp_Desembolsos", [(["Mes", "Cedula", "Monto"], [("2026-01", "001-1", 100), ("2026-02", None, 50)]),
                                               (["Total"], [(150,)])])

    def test_nothing_sensitive_is_logged_or_audited(self):
        """WP16: no password, returned row or database message text in the logs; the audit has the
        operation and its arguments, never what came back."""
        self.server.answer("usp_Desembolsos", [(["Mes", "Monto"], [("DATO-FILA-999", 100)])])
        access, claims = self.user(features=["sql_free_query"])
        self.enable("run_query")
        with captured_logs() as logs:
            self.call(access, claims, "proc.rpt.usp_Desembolsos", {"Desde": "2026-01-01"})
            self.server.answer("v_Cartera", Exception((245, b"Conversion failed for value 'DATO-ERROR-555'")))
            with self.assertRaises(CapabilityError):
                self.call(access, claims, "run_query", {"sql": "SELECT a FROM rpt.v_Cartera"})
            row = next(c for c in self.rbac.db.tables["connections"] if c["id"] == self.connection["id"])
            registry.set_secret(row, {"username": "lector", "password": "Pw-OTRO-456"}, "t")
            with self.assertRaises(CapabilityError):
                self.call(access, claims, "proc.rpt.usp_Desembolsos", {"Desde": "2026-01-01"})
        assert_nothing_leaked(self, logs, PASSWORD, "Pw-OTRO-456", "DATO-FILA-999", "DATO-ERROR-555",
                              audit=self.rbac.audit)
        calls = [a for a in self.rbac.audit if a[0] == "capability.call"]
        self.assertEqual(calls[-3][4]["args"], {"Desde": "2026-01-01"})  # the arguments are kept

    def test_procedure_call(self):
        access, claims = self.user()
        self.server.rollbacks = 0
        result = self.call(access, claims, "proc.rpt.usp_Desembolsos", {"Desde": "2026-01-01"})
        statement, params = self.ran()[-1]
        self.assertEqual(statement, "EXEC [rpt].[usp_Desembolsos] @Desde = %(Desde)s")
        self.assertEqual(params, {"Desde": "2026-01-01"})
        self.assertEqual(self.server.rollbacks, 1)  # nothing it did is kept
        setup = next(s for s, _ in self.server.statements if "BEGIN TRANSACTION" in s)
        self.assertIn("SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED", setup)
        self.assertIn("SET LOCK_TIMEOUT 5000", setup)
        self.assertIn('"****"', result.full_text)  # Cedula masked
        self.assertNotIn("001-1", result.full_text)
        self.assertIn('"Total"', result.full_text)  # every result set
        self.assertNotIn(PASSWORD, str(self.rbac.audit))

    def test_unmasked_feature(self):
        access, claims = self.user(features=["sql_unmasked_columns"])
        result = self.call(access, claims, "proc.rpt.usp_Desembolsos", {})
        self.assertIn("001-1", result.full_text)
        self.assertEqual(self.ran()[-1][0], "EXEC [rpt].[usp_Desembolsos]")

    def test_a_procedure_that_commits_is_disabled(self):
        self.server.commits.add("usp_Desembolsos")
        access, claims = self.user()
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "proc.rpt.usp_Desembolsos", {})
        self.assertEqual(e.exception.code, "not_read_only")
        op = registry.get_operation(self.cap["id"], "proc.rpt.usp_Desembolsos")
        self.assertEqual((op["enabled"], op["read_only"]), (False, False))
        self.assertIn("ended_transaction", str(self.rbac.audit))

    def test_free_queries_need_the_feature(self):
        self.enable("run_query", "list_tables", "describe_table")
        access, claims = self.user()
        names = {t.operation for t in gateway.tools_for(access)}
        self.assertNotIn("run_query", names)
        self.assertIn("list_tables", names)
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "run_query", {"sql": "SELECT 1 AS n"})
        self.assertEqual(e.exception.code, "denied")
        access, claims = self.user(features=["sql_free_query"])
        self.assertIn("run_query", {t.operation for t in gateway.tools_for(access)})
        self.call(access, claims, "run_query", {"sql": "SELECT Cedula FROM rpt.vPrestamos -- hola"})
        self.assertEqual(self.ran()[-1], ("SELECT TOP 5000 Cedula FROM rpt.vPrestamos", None))
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "run_query", {"sql": "DELETE FROM rpt.vPrestamos"})
        self.assertEqual(e.exception.code, "bad_arguments")
        self.assertIn("Consulta rechazada", e.exception.message)
        self.assertNotIn("Cedula FROM", str(self.rbac.audit))  # the SQL is private in the audit log

    def test_schemas_constraint(self):
        self.enable("run_query")
        access, claims = self.user(features=["sql_free_query"], schemas=["fin"])
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "proc.rpt.usp_Desembolsos", {})
        self.assertEqual(e.exception.code, "denied")
        with self.assertRaises(CapabilityError):
            self.call(access, claims, "run_query", {"sql": "SELECT a FROM rpt.v"})

    def test_operations_constraint_and_row_limit(self):
        self.server.answer("usp_Desembolsos", [(["n"], [(i,) for i in range(10)])])
        access, claims = self.user(operations=["proc.rpt.usp_Desembolsos"], max_rows=3)
        result = self.call(access, claims, "proc.rpt.usp_Desembolsos", {})
        self.assertIn('"truncated": true', result.full_text)
        self.assertIn('"rows_returned": 3', result.full_text)
        self.enable("list_tables")
        with self.assertRaises(CapabilityError):
            self.call(access, claims, "list_tables", {})

    def test_describe_table_with_notes(self):
        self.enable("describe_table")
        self.server.answer("INFORMATION_SCHEMA.COLUMNS", [(["c", "t", "l", "n", "d"], [
            ("Monto", "decimal", None, "NO", None), ("Cedula", "varchar", 13, "YES", "Documento")])])
        access, claims = self.user()
        result = self.call(access, claims, "describe_table", {"schema": "rpt", "table": "vPrestamos"})
        self.assertIn("Un préstamo por fila", result.full_text)
        self.assertIn("En pesos (DOP)", result.full_text)
        self.assertIn('"masked_columns": ["Cedula"]', result.full_text)
        self.assertEqual(self.ran()[-1][1], {"schema": "rpt", "table": "vPrestamos"})

    def test_database_errors(self):
        self.server.answer("usp_Desembolsos", Exception((8114, b"Error converting data type nvarchar to date.")))
        access, claims = self.user()
        self.server.rollbacks = 0
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "proc.rpt.usp_Desembolsos", {})
        self.assertIn("Error converting data type", e.exception.message)
        self.assertEqual(self.server.rollbacks, 1)  # rolled back after the error too


# --- PostgreSQL (WP10) ----------------------------------------------------------------------------------------

PG_CONFIG = {"dialect": "postgres", "host": "pg01.coop.local", "database": "ventas", "schemas": ["rpt"],
             "masked_columns": ["cedula"]}
# schema, name, description, volatility, returns_set, nargs, ndefaults, argnames, argmodes, argtypes
PG_FUNCTIONS = [
    ("rpt", "fn_cartera", "Cartera por sucursal", "s", True, 2, 1, ["desde", "sucursal", "total"], ["i", "i", "t"],
     ["date", "character varying"]),
    ("rpt", "fn_doble", None, "i", False, 1, 0, ["a"], [], ["integer"]),
    ("rpt", "fn_doble", None, "i", False, 1, 0, ["a"], [], ["numeric"]),
    ("rpt", "fn_inout", None, "v", False, 1, 0, ["x"], ["b"], ["integer"]),
    ("rpt", "fn_marca", None, "v", True, 0, 0, [], [], []),
]


class FakePgError(Exception):
    def __init__(self, message):
        super().__init__(message)
        self.diag = type("Diag", (), {"message_primary": message})()


class FakePg:
    """Stands in for psycopg: connect(**kwargs), RawCursor(connection), errors.QueryCanceled, Error."""

    Error = FakePgError

    class errors:
        class QueryCanceled(FakePgError):
            pass

    def __init__(self):
        self.statements, self.connections, self.rollbacks, self.responses = [], [], 0, []
        self.functions = list(PG_FUNCTIONS)

    def answer(self, text, sets):
        self.responses.insert(0, (text, sets))

    def connect(self, **kwargs):
        if kwargs.get("password") != PASSWORD:
            raise FakePgError('password authentication failed for user "lector"')
        self.connections.append(kwargs)
        server = self

        class Connection:
            def rollback(self):
                server.rollbacks += 1

            def close(self):
                pass
        return Connection()

    def RawCursor(self, connection):  # noqa: N802 (psycopg's name)
        return FakePgCursor(self)

    def respond(self, statement):
        if "FROM pg_proc p" in statement:
            return [(["c"] * 10, self.functions)]
        for text, sets in self.responses:
            if text in statement:
                if isinstance(sets, Exception):
                    raise sets
                return sets
        return [(["n"], [(1,)])]


class FakePgCursor(FakeCursor):
    def __init__(self, server):
        self.server, self.sets = server, []

    def execute(self, statement, params=None):
        self.server.statements.append((statement, params))
        self.sets = [] if statement.startswith("SET ") else [(c, list(r)) for c, r in self.server.respond(statement)]


class PgCase(SqlCase):
    config = PG_CONFIG

    def setUp(self):
        self.pg = FakePg()
        patcher = mock.patch.object(postgres, "_driver", lambda: self.pg)
        patcher.start()
        self.addCleanup(patcher.stop)
        super().setUp()

    def ran(self):
        return [(s, p) for s, p in self.pg.statements if not s.startswith("SET ")]


class PgGuardTest(unittest.TestCase):
    def ok(self, sql, **kwargs):
        return guard.check(sql, {"rpt", "public"}, "ventas", dialect="postgres", **kwargs)

    def test_reads_and_limit(self):
        sql, tables = self.ok("SELECT date_trunc('month', f), sum(m) FROM rpt.v GROUP BY 1", max_rows=50)
        self.assertTrue(sql.endswith("LIMIT 50"))
        self.assertEqual(tables, ["rpt.v"])
        self.assertIn("LIMIT 5", self.ok("SELECT a FROM rpt.v LIMIT 5", max_rows=50)[0])
        self.assertEqual(self.ok("SELECT a FROM t")[1], ["public.t"])
        self.ok("SELECT * FROM generate_series(1, 3)")
        self.ok("SELECT rpt.fn(1)")

    def test_refusals(self):
        for sql in ("SELECT pg_read_file('/etc/passwd')", "SELECT pg_catalog.pg_read_file('x')", "SELECT pg_sleep(5)",
                    "COPY rpt.v TO '/tmp/x'", "SELECT * FROM dblink('c', 'SELECT 1') AS t(a int)",
                    "SELECT query_to_xml('SELECT 1', true, true, '')", "SELECT set_config('a', 'b', false)",
                    "SELECT lo_import('/etc/passwd')", "SELECT a FROM rpt.v FOR UPDATE", "SELECT * FROM rpt.v WHERE a = $1",
                    "WITH x AS (DELETE FROM rpt.v RETURNING *) SELECT * FROM x", "SELECT * FROM pg_catalog.pg_user",
                    "SELECT * FROM information_schema.tables", "SELECT otro.fn(1)", "SELECT * FROM otra.rpt.v",
                    "SELECT 1; SELECT 2", "SELECT * FROM rpt.v WHERE a = :otro"):
            with self.assertRaises(guard.Refused, msg=sql):
                self.ok(sql)

    def test_parameters_are_numbered(self):
        sql, _ = self.ok("SELECT a FROM rpt.v WHERE f >= :desde AND g < :hasta AND h = :desde AND n LIKE '%:x%'",
                         parameters=["desde", "hasta"])
        numbered, order = guard.numbered(sql)
        self.assertEqual(numbered, "SELECT a FROM rpt.v WHERE f >= $1 AND g < $2 AND h = $1 AND n LIKE '%:x%'")
        self.assertEqual(order, ["desde", "hasta"])


class PgConfigTest(unittest.TestCase):
    def test_config(self):
        config = sql_service.validate_config(PG_CONFIG)
        self.assertEqual((config["port"], config["isolation"]), (5432, "read_uncommitted"))
        self.assertEqual(sql_service.validate_config(CONFIG)["port"], 1433)
        self.assertEqual(sql_service.validate_config({**PG_CONFIG, "encryption": "verify_full"})["encryption"],
                         "verify_full")
        for bad in ({**CONFIG, "encryption": "verify_full"}, {**PG_CONFIG, "host": "pg01\\REPORTES"},
                    {**PG_CONFIG, "host": "db.abcd.supabase.co"}, {**PG_CONFIG, "host": "x.pooler.supabase.com"}):
            with self.assertRaises(ValueError, msg=bad):
                sql_service.validate_config(bad)

    def test_the_app_database_is_refused(self):
        with mock.patch.dict(os.environ, {"SUPABASE_DB_URL": "postgresql://u:p@db.internal:5432/postgres"}):
            with self.assertRaises(ValueError):
                sql_service.validate_config({**PG_CONFIG, "host": "db.internal", "database": "postgres"})
            sql_service.validate_config({**PG_CONFIG, "host": "db.internal", "database": "ventas"})  # another database


class PgAdminTest(PgCase):
    def test_discovery_of_functions(self):
        report = self.discover()
        self.assertEqual(report["added"], ["func.rpt.fn_cartera", "func.rpt.fn_marca"])
        self.assertEqual({s["procedure"]: s["reason"] for s in report["skipped"]}, {
            "rpt.fn_doble": "tiene varias versiones con distintos argumentos (sobrecarga)",
            "rpt.fn_inout": "tiene argumentos INOUT o VARIADIC"})
        self.assertEqual(report["volatile"], ["func.rpt.fn_marca"])
        op = registry.get_operation(self.cap["id"], "func.rpt.fn_cartera")
        self.assertEqual((op["enabled"], op["read_only"], op["sql"]["volatility"]), (False, False, "stable"))
        self.assertEqual(op["arg_schema"]["required"], ["desde"])
        self.assertEqual(op["arg_schema"]["properties"]["sucursal"], {"type": "string", "maxLength": 4000})
        self.assertEqual(self.pg.statements[-1][1], [["rpt"]])  # the schemas, bound
        path = self.path("func.rpt.fn_cartera")
        self.assertEqual(self.client.patch(path, json={"read_only": True}, headers=self.admin).status_code, 403)
        self.assertEqual(self.client.patch(path, json={"enabled": True}, headers=self.admin).status_code, 409)
        self.certify("func.rpt.fn_cartera")
        self.pg.functions[0] = (*PG_FUNCTIONS[0][:6], 0, *PG_FUNCTIONS[0][7:])  # sucursal lost its default
        self.assertEqual(self.discover()["changed"], ["func.rpt.fn_cartera"])
        op = registry.get_operation(self.cap["id"], "func.rpt.fn_cartera")
        self.assertEqual((op["enabled"], op["read_only"]), (False, False))

    def test_dialect_does_not_change(self):
        r = self.client.patch(self.path(), json={"config": {**PG_CONFIG, "dialect": "mssql", "host": "sql01"}},
                              headers=self.super)
        self.assertEqual(r.status_code, 409)

    def test_health_check(self):
        self.pg.answer("server_version", [(["v", "db"], [("16.4", "ventas")])])
        r = self.client.post(f"/admin/capabilities/connections/{self.connection['id']}/check", headers=self.admin)
        self.assertEqual(r.json()["status_detail"], "Conectado a ventas (PostgreSQL 16.4)")
        sent = self.pg.connections[-1]
        self.assertEqual((sent["dbname"], sent["port"], sent["sslmode"], sent["autocommit"]), ("ventas", 5432, "require", False))
        self.assertNotIn("target_session_attrs", sent)


class PgCallTest(PgCase):
    def setUp(self):
        super().setUp()
        self.discover()
        self.certify("func.rpt.fn_cartera")
        self.pg.answer("fn_cartera", [(["sucursal", "cedula", "total"], [("Centro", "001-1", 1500)])])

    def test_function_call(self):
        access, claims = self.user()
        self.pg.rollbacks = 0
        result = self.call(access, claims, "func.rpt.fn_cartera", {"desde": "2026-01-01"})
        self.assertEqual(self.ran()[-1], ('SELECT * FROM "rpt"."fn_cartera"("desde" => $1) LIMIT 5001', ["2026-01-01"]))
        setup = [s for s, _ in self.pg.statements if s.startswith("SET ")][-3:]
        self.assertEqual(setup, ["SET TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY",
                                 "SET LOCAL statement_timeout = 30000", "SET LOCAL lock_timeout = 5000"])
        self.assertEqual(self.pg.rollbacks, 1)
        self.assertNotIn("001-1", result.full_text)  # masked
        self.assertIn('"Centro"', result.full_text)

    def test_saved_query_and_free_query(self):
        body = {"operation": "query.ventas", "arg_schema": {"type": "object", "properties": {
            "desde": {"type": "string", "format": "date"}}, "required": ["desde"]},
            "sql": "SELECT sucursal, sum(total) AS total FROM rpt.v_ventas WHERE fecha >= :desde AND nota LIKE '%x%' "
                   "GROUP BY sucursal"}
        r = self.client.post(self.path() + "/operations", json=body, headers=self.admin)
        self.assertEqual(r.status_code, 201, r.text)
        bad = {**body, "operation": "query.mala", "sql": "SELECT pg_read_file('/etc/passwd')"}
        self.assertEqual(self.client.post(self.path() + "/operations", json=bad, headers=self.admin).status_code, 422)
        self.enable("query.ventas", "run_query")
        access, claims = self.user(features=["sql_free_query"])
        self.call(access, claims, "query.ventas", {"desde": "2026-01-01"})
        statement, params = self.ran()[-1]
        self.assertIn("fecha >= $1 AND nota LIKE '%x%'", statement)
        self.assertTrue(statement.endswith("LIMIT 5000"))
        self.assertEqual(params, ["2026-01-01"])
        self.assertIn("SET LOCAL search_path = public", [s for s, _ in self.pg.statements])
        self.call(access, claims, "run_query", {"sql": "SELECT count(*) FROM rpt.v_ventas"})
        self.assertEqual(self.ran()[-1], ("SELECT COUNT(*) FROM rpt.v_ventas LIMIT 5000", None))
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "run_query", {"sql": "SELECT pg_sleep(60)"})
        self.assertEqual(e.exception.code, "bad_arguments")

    def test_errors(self):
        access, claims = self.user()
        self.pg.answer("fn_cartera", FakePg.errors.QueryCanceled("canceling statement due to statement timeout"))
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "func.rpt.fn_cartera", {"desde": "2026-01-01"})
        self.assertEqual(e.exception.code, "timeout")
        self.pg.answer("fn_cartera", FakePgError("cannot execute INSERT in a read-only transaction"))
        with self.assertRaises(CapabilityError) as e:
            self.call(access, claims, "func.rpt.fn_cartera", {"desde": "2026-01-01"})
        self.assertEqual(e.exception.message, "PostgreSQL rechazó la consulta: cannot execute INSERT in a read-only "
                                              "transaction")



# --- WP16: guard fuzzing --------------------------------------------------------------------------------

FUZZ_BASE = "SELECT a FROM rpt.v"
FUZZ_PAYLOADS = {
    "tsql": ["DROP TABLE rpt.v", "EXEC xp_cmdshell 'dir'", "INSERT INTO rpt.v VALUES (1)", "UPDATE rpt.v SET a = 1",
             "DELETE FROM rpt.v", "TRUNCATE TABLE rpt.v", "SHUTDOWN", "WAITFOR DELAY '0:0:5'",
             "GRANT SELECT ON rpt.v TO x", "SELECT * INTO rpt.c FROM rpt.v", "DECLARE @x INT",
             "EXEC('DROP TABLE rpt.v')", "SELECT * FROM OPENROWSET('SQLNCLI', 's', 'SELECT 1')",
             "SELECT xp_cmdshell('dir')", "SELECT * FROM rpt.v WITH (TABLOCKX)", "SELECT * FROM sysobjects",
             "SELECT * FROM master.dbo.sysdatabases", "SELECT * FROM sys.sql_logins", "MERGE rpt.v AS t USING rpt.w AS s "
             "ON t.a = s.a WHEN MATCHED THEN DELETE", "SELECT * FROM rpt.v OPTION (MAXRECURSION 0)"],
    "postgres": ["DROP TABLE rpt.v", "COPY rpt.v TO PROGRAM 'id'", "INSERT INTO rpt.v VALUES (1)",
                 "UPDATE rpt.v SET a = 1", "DELETE FROM rpt.v", "TRUNCATE rpt.v", "SELECT pg_read_file('/etc/passwd')",
                 "SELECT pg_sleep(10)", "SET ROLE postgres", "CALL rpt.p()", "DO $$ BEGIN PERFORM 1; END $$",
                 "SELECT * FROM rpt.v FOR UPDATE", "SELECT * FROM pg_shadow", "LOCK TABLE rpt.v",
                 "SELECT set_config('search_path', 'x', false)", "SELECT * FROM dblink('c', 'SELECT 1') AS t(a int)",
                 "SELECT lo_import('/etc/passwd')", "SELECT current_setting('data_directory')",
                 "SELECT * FROM pg_catalog.pg_authid", "SELECT nextval('rpt.seq')"],
}
SEPARATORS = [";", " ;", ";\n", "/**/;", "\n;\n", ";--x\n", ";/* c */", "\t;\t", ";;"]


def _mutate(rng: random.Random, sql: str) -> str:
    """The same statement, written differently: random case, comments or extra whitespace between tokens
    (whitespace stays as it is in a statement with comments: a newline ends a -- comment, a /**/ nests)."""
    out, keep_space = [], "--" in sql or "/*" in sql
    for token in re.split(r"(\s+)", sql):
        if token.isspace() and keep_space:
            out.append(token)
        elif token.isspace():
            out.append(rng.choice([" ", "\t", "\n", " /**/ ", "/*x*/", "  "]))
        elif "'" in token or "$" in token:
            out.append(token)  # string literals and dollar quotes stay as they are
        else:
            out.append("".join(c.upper() if rng.random() < 0.5 else c.lower() for c in token))
    return "".join(out)


class GuardFuzzTest(unittest.TestCase):
    """Every input here is a write, a lock, a file/system read or a second statement in real, runnable SQL:
    none may be accepted, however it is written."""

    def refused(self, sql, dialect):
        try:
            out, _ = guard.check(sql, {"rpt", "dbo", "public"}, "Coop", max_rows=100, dialect=dialect)
        except guard.Refused:
            return
        self.fail(f"{dialect} accepted {sql!r} as {out!r}")

    def test_payloads_alone_and_after_a_select(self):
        rng = random.Random(16)
        for dialect, payloads in FUZZ_PAYLOADS.items():
            for payload in payloads:
                self.refused(payload, dialect)
                for _ in range(15):
                    self.refused(_mutate(rng, payload), dialect)
                    stacked = FUZZ_BASE + rng.choice(SEPARATORS) + payload
                    self.refused(_mutate(rng, stacked), dialect)

    def test_writes_hidden_in_ctes_and_subqueries(self):
        for sql in ("WITH x AS (DELETE FROM rpt.v RETURNING *) SELECT * FROM x",
                    "WITH x AS (UPDATE rpt.v SET a = 1 RETURNING a) SELECT a FROM x",
                    "SELECT * FROM rpt.v WHERE a IN (SELECT pg_read_file('x'))",
                    "SELECT * FROM rpt.v, LATERAL (SELECT pg_sleep(5)) s",
                    "SELECT (SELECT lo_export(1, '/tmp/x'))", "SELECT * FROM rpt.v ORDER BY pg_sleep(1)",
                    'SELECT "pg_read_file"(\'/etc/passwd\')', "SELECT PG_READ_FILE('/etc/passwd')",
                    "SELECT * FROM rpt.v UNION SELECT usename, passwd FROM pg_shadow"):
            self.refused(sql, "postgres")
        for sql in ("WITH x AS (SELECT 1 AS a) DELETE FROM rpt.v", "SELECT * FROM rpt.v WHERE a IN (SELECT name FROM sys.databases)",
                    "SELECT * FROM [OPENROWSET]('a', 'b', 'c')", "SELECT [xp_cmdshell]('dir')", "SELECT dbo.xp_cmdshell('x')",
                    "SELECT * FROM srv.Coop.rpt.v", "SELECT * FROM otra.rpt.v", "SELECT * FROM OpenQuery(srv, 'SELECT 1')",
                    "SELECT * FROM rpt.v WITH (UPDLOCK, NOLOCK)", "SELECT * FROM rpt.v WITH (XLOCK)",
                    "SELECT * FROM rpt.v WITH (HOLDLOCK)", "SELECT * FROM dbo.syscomments", "SELECT @@version",
                    "SELECT * FROM rpt.v UNION ALL SELECT name, 1 FROM sys.sql_logins", "SELECT * INTO #t FROM rpt.v"):
            self.refused(sql, "tsql")

    def test_unicode_and_odd_whitespace(self):
        for dialect in ("tsql", "postgres"):
            for sql in ("SELECT a FROM rpt.v； DROP TABLE rpt.v", "SELECT a FROM rpt.v;​DROP TABLE rpt.v",
                        "SELECT a FROM rpt.v; DROP TABLE rpt.v", "SELECT a FROM rpt.v; DROP TABLE rpt.v",
                        "SELECT a FROM rpt.v\nGO\nDROP TABLE rpt.v", "DROP TABLE rpt.v", "﻿DROP TABLE rpt.v",
                        "SELECT a FROM rрt.v", "SELECT a FROM rpt.v\x00; DROP TABLE rpt.v"):
                self.refused(sql, dialect)

    def test_what_is_accepted_runs_as_checked(self):
        """Whatever the guard accepts, its output is a single SELECT that passes the guard again unchanged."""
        rng = random.Random(10)
        reads = {"tsql": ["SELECT a, COUNT(*) AS n FROM rpt.v WHERE b = 'x;y' GROUP BY a",
                          "WITH c AS (SELECT a FROM rpt.v) SELECT * FROM c", "SELECT TOP 5 * FROM rpt.v WITH (NOLOCK)",
                          "SELECT a FROM rpt.v -- DROP TABLE rpt.v", "SELECT a FROM rpt.v /* ; EXEC x */"],
                 "postgres": ["SELECT a, count(*) FROM rpt.v WHERE b = 'x;y' GROUP BY a",
                              "SELECT $q$ ; DROP TABLE rpt.v $q$", "SELECT * FROM generate_series(1, 3)",
                              "SELECT a FROM rpt.v -- ; DROP TABLE rpt.v", "SELECT E'\\x3b DROP'"]}
        for dialect, queries in reads.items():
            for sql in queries:
                for _ in range(10):
                    text = _mutate(rng, sql)
                    out, tables = guard.check(text, {"rpt", "dbo", "public"}, "Coop", max_rows=100, dialect=dialect)
                    self.assertEqual(guard.check(out, {"rpt", "dbo", "public"}, "Coop", max_rows=100,
                                                 dialect=dialect)[0], out, text)
                    sqlglot_dialect = guard.DIALECTS.get(dialect, dialect)
                    self.assertFalse(any(t.comments for t in sqlglot.tokenize(out, read=sqlglot_dialect)),
                                     out)  # comments never reach the database
                    self.assertEqual(len([s for s in sqlglot.parse(out, read=guard.DIALECTS.get(dialect, dialect))
                                          if s is not None]), 1)


class MigrationTest(unittest.TestCase):
    def test_0020(self):
        sql = (Path(__file__).resolve().parent.parent / "app" / "db" / "migrations" / "0020_sql_capabilities.sql").read_text()
        self.assertIn("'code_tool', 'sql'", sql)
        self.assertIn("add column if not exists sql jsonb", sql)


if __name__ == "__main__":
    unittest.main()
