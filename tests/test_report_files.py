"""Report files (WP11): Markdown reading, tables read from tool outputs, the six formats (md, csv, xlsx, pdf,
html, pptx), encrypted storage, the download API and the report agent producing a file end to end."""
import asyncio
import csv
import io
import json
import sys
import unittest
import uuid
import zipfile
from unittest import mock
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import load_workbook  # noqa: E402
from pptx import Presentation  # noqa: E402

import main  # noqa: E402
from agents.reports import render, results  # noqa: E402
from core import security  # noqa: E402
from rbac_fixtures import rule  # noqa: E402
from reports import document, formats, generator, markdown, service, tables  # noqa: E402
from test_models import response  # noqa: E402
from test_reports import ReportCase, plan_reply, result_id, tool_call  # noqa: E402

OUTPUT = {"accounts": [
    {"account_id": "act_1", "name": "Cuenta Ñ", "currency": "DOP", "campaigns": [
        {"id": "c1", "name": "=HYPERLINK(\"http://x\")", "spend": 1500.25, "clicks": 120, "start": "2026-11-01",
         "actions": {"lead": 4}, "tags": ["a", "b"]},
        {"id": "c2", "name": "Campaña 2", "spend": 300, "clicks": 30, "start": "2026-11-15", "actions": {"lead": 1},
         "tags": []},
    ]},
    {"account_id": "act_2", "name": "Cuenta B", "currency": "USD", "campaigns": [
        {"id": "c3", "name": "Campaña 3", "spend": 99.5, "clicks": 9, "start": "2026-11-20", "actions": {}},
    ]},
]}

MARKDOWN = """## Resumen
El gasto fue **RD$ 1,899.75** en *noviembre* <script>alert(1)</script>.

- Primera `idea`
- Segunda [enlace](https://example.com)

1. Uno
2. Dos

| Métrica | Valor |
|---|---|
| Gasto | 1,899.75 |

---
### Detalle
Texto final."""


def make_report(user_id="u1", fmt="pdf", table_specs=None, chart_specs=None):
    stored = results.put(user_id, "meta_ads", "Meta Ads", "insights", {"level": "campaign", "period": {"preset": "x"}},
                         "internal", json.dumps(OUTPUT), False, ("2026-11-01", "2026-11-30"))
    if table_specs is None:
        table_specs = [{"title": "Campañas", "result_id": stored.id, "path": "accounts[].campaigns",
                        "columns": [{"key": "name", "label": "Campaña"}, {"key": "spend", "label": "Gasto"},
                                    {"key": "clicks", "label": "Clics"}, {"key": "start", "label": "Inicio"},
                                    {"key": "accounts.name", "label": "Cuenta"}]}]
    if chart_specs is None:
        chart_specs = [{"title": "Gasto por campaña", "type": "bar", "table": 1, "x": "name", "y": ["spend", "clicks"]},
                       {"title": "Reparto", "type": "pie", "table": 1, "x": "name", "y": ["spend"]},
                       {"title": "Evolución", "type": "line", "table": 1, "x": "start", "y": ["spend"]}]
    return {"format": fmt, "title": "Informe de campañas — noviembre", "markdown": MARKDOWN,
            "figures": [{"label": "Gasto", "value": "RD$ 1,899.75", "result_id": stored.id, "calculated": False},
                        {"label": "CPC", "value": "15.83", "result_id": "", "calculated": True}],
            "sources": [{"capability": "Meta Ads", "capability_key": "meta_ads", "operation": "insights",
                         "period": {"since": "2026-11-01", "until": "2026-11-30"}}],
            "result_ids": [stored.id], "tables": table_specs, "charts": chart_specs, "skill": None,
            "requested_by": "Ana Pérez", "period": ("2026-11-01", "2026-11-30"), "unverified": ["x: no aparece"],
            "data_class": "internal"}


class MarkdownTest(unittest.TestCase):
    def test_blocks(self):
        blocks = markdown.parse(MARKDOWN)
        kinds = [b.kind for b in blocks]
        self.assertEqual(kinds, ["heading", "paragraph", "list", "list", "table", "rule", "heading", "paragraph"])
        self.assertEqual(blocks[0].level, 2)
        self.assertIn(("RD$ 1,899.75", True, False, False), blocks[1].spans)
        self.assertIn("<script>alert(1)</script>", blocks[1].text())  # kept as text: each format escapes it
        self.assertFalse(blocks[2].ordered)
        self.assertTrue(blocks[3].ordered)
        self.assertEqual(markdown.plain(blocks[2].items[1]), "Segunda enlace (https://example.com)")
        self.assertEqual([markdown.plain(c) for c in blocks[4].rows[0]], ["Gasto", "1,899.75"])

    def test_wrapped_list_item_and_empty_text(self):
        blocks = markdown.parse("- uno\n  sigue\n- dos")
        self.assertEqual([markdown.plain(i) for i in blocks[0].items], ["uno sigue", "dos"])
        self.assertEqual(markdown.parse(""), [])


class TablesTest(unittest.TestCase):
    def test_nested_path_copies_parent_fields(self):
        found = tables.extract(OUTPUT, "accounts[].campaigns")
        self.assertEqual(found.total_rows, 3)
        first = found.rows[0]
        # The account's "name" clashes with the campaign's: it becomes accounts.name
        self.assertEqual(first["accounts.name"], "Cuenta Ñ")
        self.assertEqual(first["account_id"], "act_1")
        self.assertEqual(first["actions.lead"], 4)
        self.assertEqual(first["tags"], "a, b")
        self.assertNotIn("campaigns", found.columns)

    def test_root_list_and_bad_paths(self):
        self.assertEqual(tables.extract([{"a": 1}, {"a": 2}], "").total_rows, 2)
        self.assertIsNone(tables.extract(OUTPUT, "accounts"[:-1]))
        self.assertIsNone(tables.extract(OUTPUT, "accounts..campaigns"))
        self.assertIsNone(tables.extract({"x": 1}, "x"))

    def test_row_limit(self):
        found = tables.extract({"rows": [{"n": i} for i in range(tables.MAX_ROWS + 5)]}, "rows")
        self.assertEqual(len(found.rows), tables.MAX_ROWS)
        self.assertEqual(found.total_rows, tables.MAX_ROWS + 5)

    def test_describe_lists_the_tables(self):
        text = tables.describe(json.dumps(OUTPUT))
        self.assertIn("'accounts': 2 filas", text)
        self.assertIn("'accounts[].campaigns'", text)
        self.assertEqual(tables.describe("no es json"), "")


class DocumentTest(unittest.TestCase):
    def setUp(self):
        results.clear()

    def test_tables_and_charts_come_from_the_output(self):
        doc = document.build("u1", make_report())
        table = doc.tables[0]
        self.assertEqual([c.label for c in table.columns], ["Campaña", "Gasto", "Clics", "Inicio", "Cuenta"])
        self.assertEqual([c.kind for c in table.columns], ["text", "number", "number", "date", "text"])
        self.assertEqual(table.rows[1][1], 300)
        self.assertEqual(table.source, "Meta Ads · insights · 2026-11-01 a 2026-11-30")
        self.assertEqual([c.kind for c in doc.charts], ["bar", "pie", "line"])
        self.assertEqual(doc.charts[0].series[0], ("Gasto", [1500.25, 300.0, 99.5]))
        self.assertEqual(doc.metadata[1], ("Solicitado por", "Ana Pérez"))
        self.assertEqual(doc.notes, [])

    def test_what_cannot_be_built_is_noted(self):
        report = make_report(
            table_specs=[{"title": "Mala", "result_id": "r999", "path": "x", "columns": []},
                         {"title": "No existe", "result_id": None, "path": "x", "columns": []}],
            chart_specs=[{"title": "G", "type": "bar", "table": 1, "x": "name", "y": ["spend"]}])
        report["tables"][1]["result_id"] = report["result_ids"][0]
        doc = document.build("u1", report)
        self.assertEqual(doc.tables, [])
        self.assertEqual(doc.charts, [])
        self.assertEqual(len(doc.notes), 3)
        self.assertIn("no se encontró", doc.notes[1])

    def test_chart_checks(self):
        charts = [{"title": "Texto", "type": "bar", "table": 1, "x": "spend", "y": ["name"]},
                  {"title": "Tipo", "type": "radar", "table": 1, "x": "name", "y": ["spend"]},
                  {"title": "Otra tabla", "type": "bar", "table": 2, "x": "name", "y": ["spend"]}]
        doc = document.build("u1", make_report(chart_specs=charts))
        self.assertEqual(doc.charts, [])
        self.assertEqual(len(doc.notes), 3)

    def test_other_users_outputs_are_not_read(self):
        report = make_report(user_id="owner")
        doc = document.build("someone-else", report)
        self.assertEqual(doc.tables, [])
        self.assertEqual(doc.sources, [])

    def test_brand_color_must_be_hex(self):
        with mock.patch.dict("os.environ", {document.BRAND_COLOR_ENV: "red;}body{x", document.BRAND_NAME_ENV: "Coop"}):
            self.assertEqual(document.brand(), ("Coop", document.DEFAULT_BRAND_COLOR))

    def test_value_format(self):
        self.assertEqual(document.format_value(1234567), "1,234,567")
        self.assertEqual(document.format_value(1234.5), "1,234.50")
        self.assertEqual(document.format_value(0.0312), "0.0312")
        self.assertEqual(document.format_value(None), "")
        self.assertEqual(document.format_value(True), "sí")


class FormatsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        results.clear()
        cls.doc = document.build("u1", make_report())

    def test_md(self):
        data = formats.render(self.doc, "md")
        text = data.data.decode()
        self.assertEqual(data.extension, "md")
        self.assertTrue(text.startswith("# Informe de campañas — noviembre"))
        self.assertIn("| Campaña | Gasto | Clics | Inicio | Cuenta |", text)
        self.assertIn("| Campaña 2 | 300 | 30 | 2026-11-15 | Cuenta Ñ |", text)
        self.assertIn("## Fuentes", text)
        self.assertIn("## Pendiente de comprobar", text)

    def test_csv_single_table_has_bom_and_no_formulas(self):
        data = formats.render(self.doc, "csv")
        self.assertEqual(data.extension, "csv")
        self.assertTrue(data.data.startswith(b"\xef\xbb\xbf"))
        rows = list(csv.reader(io.StringIO(data.data.decode("utf-8-sig"))))
        self.assertEqual(rows[0], ["Campaña", "Gasto", "Clics", "Inicio", "Cuenta"])
        self.assertTrue(rows[1][0].startswith("'="))
        self.assertEqual(rows[2][1], "300")

    def test_csv_several_tables_is_a_zip_and_none_gives_the_figures(self):
        results.clear()
        report = make_report()
        report["tables"] = report["tables"] * 2
        zipped = formats.render(document.build("u1", report), "csv")
        self.assertEqual(zipped.extension, "zip")
        self.assertEqual(zipfile.ZipFile(io.BytesIO(zipped.data)).namelist(), ["01-campanas.csv", "02-campanas.csv"])
        figures = formats.render(document.build("u1", make_report(table_specs=[], chart_specs=[])), "csv")
        self.assertIn("RD$ 1,899.75", figures.data.decode("utf-8-sig"))

    def test_xlsx(self):
        data = formats.render(self.doc, "xlsx")
        book = load_workbook(io.BytesIO(data.data))
        self.assertEqual(book.sheetnames, ["Informe", "Campañas", "Fuentes"])
        sheet = book["Campañas"]
        self.assertEqual(sheet["A1"].value, "Campaña")
        self.assertEqual(sheet["A2"].value, '=HYPERLINK("http://x")')
        self.assertEqual(sheet["A2"].data_type, "s")  # text, not a formula
        self.assertEqual(sheet["B2"].value, 1500.25)
        self.assertEqual(sheet["D2"].value.date().isoformat(), "2026-11-01")
        self.assertEqual(sheet.freeze_panes, "A2")
        self.assertEqual(len(sheet._charts), 3)
        self.assertEqual(book["Fuentes"]["A2"].value, "Meta Ads")
        self.assertEqual(book["Informe"]["A2"].value, "Informe de campañas — noviembre")

    def test_pdf(self):
        data = formats.render(self.doc, "pdf")
        self.assertEqual(data.extension, "pdf")
        self.assertTrue(data.data.startswith(b"%PDF-"))
        self.assertGreater(len(data.data), 10_000)  # fonts and chart images embedded

    def test_html_is_escaped_and_self_contained(self):
        text = formats.render(self.doc, "html").data.decode()
        self.assertNotIn("<script", text)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", text)
        self.assertIn("default-src 'none'", text)
        self.assertEqual(text.count('src="data:image/png;base64,'), 3)
        self.assertNotIn("http://x", text.replace("=HYPERLINK(&quot;http://x&quot;)", ""))
        self.assertNotIn('href="https://example.com"', text)

    def test_pptx(self):
        data = formats.render(self.doc, "pptx")
        deck = Presentation(io.BytesIO(data.data))
        shapes = [s for slide in deck.slides for s in slide.shapes]
        self.assertEqual(sum(1 for s in shapes if s.has_chart), 3)
        self.assertEqual(sum(1 for s in shapes if s.has_table), 1)
        text = " ".join(s.text_frame.text for s in shapes if s.has_text_frame)
        self.assertIn("Informe de campañas — noviembre", text)
        self.assertIn("Fuentes", text)
        self.assertEqual(deck.slide_width, 12192000)  # 16:9

    def test_long_table_continues_on_more_slides(self):
        report = make_report(table_specs=None, chart_specs=[])
        results.clear()
        big = {"rows": [{"n": i, "v": i * 2} for i in range(100)]}
        stored = results.put("u1", "k", "K", "op", {}, "internal", json.dumps(big), False)
        report["result_ids"] = [stored.id]
        report["tables"] = [{"title": "Larga", "result_id": stored.id, "path": "rows", "columns": []}]
        deck = Presentation(io.BytesIO(formats.render(document.build("u1", report), "pptx").data))
        tables_ = [s for slide in deck.slides for s in slide.shapes if s.has_table]
        self.assertEqual(len(tables_), 5)  # MAX_SLIDES_PER_TABLE


class StorageCase(ReportCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)
        self.claims = self.rbac.claims("Marketing", rules=[rule("agent", "reports")])
        self.headers = {"Authorization": f"Bearer {security.create_access_token(self.claims)}"}
        self.access = type("A", (), {"user_id": self.claims["user_id"]})()

    def generate(self, fmt="xlsx", conversation_id=None):
        report = make_report(self.claims["user_id"], fmt)
        if conversation_id is not None:
            report["conversation_id"] = conversation_id
        return asyncio.run(generator.generate(self.access, report))


class StorageTest(StorageCase):
    def test_file_is_stored_encrypted(self):
        file = self.generate("html")
        self.assertTrue(file["filename"].startswith("informe-de-campanas-noviembre-"))
        self.assertTrue(file["filename"].endswith(".html"))
        self.assertEqual(file["url"], f"/reports/{file['file_id']}/download")
        stored = self.rbac.report_bucket.objects[f"{self.claims['user_id']}/{file['file_id']}"]
        self.assertNotIn(b"<html", stored)
        self.assertNotIn(b"Informe", stored)
        row = service.get(file["file_id"])
        self.assertNotIn("Informe", row["title_ciphertext"])
        self.assertEqual(service.title(row), "Informe de campañas — noviembre")
        self.assertEqual(row["sources"][0]["capability_key"], "meta_ads")

    def test_too_big_is_not_kept(self):
        with mock.patch.object(service, "max_bytes", return_value=10):
            self.assertIsNone(self.generate("md"))
        self.assertEqual(self.rbac.report_bucket.objects, {})

    def test_expired_reports_are_deleted(self):
        file = self.generate("md")
        later = datetime.now(timezone.utc) + timedelta(days=service.retention_days(), minutes=1)
        self.assertEqual(service.delete_expired(later), 1)
        self.assertEqual(self.rbac.report_bucket.objects, {})
        self.assertIsNone(service.get(file["file_id"]))


class ApiTest(StorageCase):
    def test_list_download_delete(self):
        file = self.generate("xlsx")
        listed = self.client.get("/reports", headers=self.headers).json()
        self.assertEqual([r["id"] for r in listed["reports"]], [file["file_id"]])
        self.assertEqual(listed["reports"][0]["title"], "Informe de campañas — noviembre")
        got = self.client.get(file["url"], headers=self.headers)
        self.assertEqual(got.status_code, 200)
        self.assertTrue(got.content.startswith(b"PK"))
        self.assertIn("attachment;", got.headers["content-disposition"])
        self.assertEqual(got.headers["x-content-type-options"], "nosniff")
        self.assertIn("sandbox", got.headers["content-security-policy"])
        self.assertEqual(self.client.delete(f"/reports/{file['file_id']}", headers=self.headers).status_code, 204)
        self.assertEqual(self.client.get(file["url"], headers=self.headers).status_code, 404)
        self.assertEqual(self.rbac.report_bucket.objects, {})

    def test_list_by_conversation(self):
        conversation = str(uuid.uuid4())
        mine = self.generate("md", conversation_id=conversation)
        other = self.generate("md", conversation_id=str(uuid.uuid4()))
        loose = self.generate("md")
        everything = self.client.get("/reports", headers=self.headers).json()["reports"]
        self.assertEqual({r["id"] for r in everything}, {mine["file_id"], other["file_id"], loose["file_id"]})
        self.assertEqual({r["id"]: r["conversation_id"] for r in everything}[mine["file_id"]], conversation)
        self.assertIsNone({r["id"]: r["conversation_id"] for r in everything}[loose["file_id"]])
        listed = self.client.get(f"/reports?conversation_id={conversation}", headers=self.headers).json()["reports"]
        self.assertEqual([r["id"] for r in listed], [mine["file_id"]])
        self.assertEqual(self.client.get("/reports?conversation_id=nope", headers=self.headers).status_code, 422)

    def test_an_invalid_conversation_id_is_not_kept(self):
        file = self.generate("md", conversation_id="not-a-uuid")
        self.assertIsNone(service.get(file["file_id"])["conversation_id"])

    def test_other_users_get_404_and_admins_are_audited(self):
        file = self.generate("md")
        other = self.rbac.headers("Marketing", rules=[rule("agent", "reports")])
        self.assertEqual(self.client.get(file["url"], headers=other).status_code, 404)
        self.assertEqual(self.client.delete(f"/reports/{file['file_id']}", headers=other).status_code, 404)
        admin = self.rbac.headers("TI", rules=[rule("admin_area", "reports", action="admin")])
        self.assertEqual(self.client.get(file["url"], headers=admin).status_code, 200)
        self.assertIn(("report.download", "report", file["file_id"]), [a[:3] for a in self.rbac.audit])
        listed = self.client.get(f"/admin/reports?user_id={self.claims['user_id']}", headers=admin).json()
        self.assertEqual(listed["reports"][0]["user_id"], self.claims["user_id"])
        self.assertEqual(self.client.get(f"/admin/reports?user_id={self.claims['user_id']}", headers=other).status_code,
                         403)

    def test_needs_the_reports_agent(self):
        nobody = self.rbac.headers("Marketing")
        self.assertEqual(self.client.get("/reports", headers=nobody).status_code, 403)
        file = self.generate("md")
        self.assertEqual(self.client.get("/reports/not-a-uuid/download", headers=self.headers).status_code, 404)
        self.assertEqual(self.client.get(file["url"]).status_code, 401)

    def test_unavailable_without_the_key(self):
        with mock.patch.dict("os.environ", {"CAPABILITY_SECRET_KEY": ""}):
            self.assertEqual(self.client.get("/reports", headers=self.headers).json()["reports"], [])
            self.assertEqual(self.client.get(f"/reports/{'0' * 8}-0000-4000-8000-{'0' * 12}/download",
                                             headers=self.headers).status_code, 503)


def file_draft(fmt_tables=True):
    def build(kwargs):
        rid = result_id(kwargs)
        return response(json.dumps({
            "answer": "## Resumen\nGasto: RD$1,234.50 y 987 clics.", "title": "Informe de anuncios",
            "figures": [{"label": "Gasto", "value": "1,234.50", "result_id": rid, "calculated": False}],
            "tables": [{"title": "Campañas", "result_id": rid, "path": "rows",
                        "columns": [{"key": "campaign", "label": "Campaña"}, {"key": "spend", "label": "Gasto"}]},
                       {"title": "Inventada", "result_id": rid, "path": "no_existe", "columns": []}],
            "charts": [{"title": "Gasto", "type": "bar", "table": 1, "x": "campaign", "y": ["spend"]}],
        }))
    return build


class AgentFileTest(ReportCase):
    def setUp(self):
        super().setUp()
        render.register(generator.generate)
        self.access, claims = self.member(extra=[rule("agent", "reports")])
        self.claims_user = claims["user_id"]
        self.run = lambda question="Gasto y clics de anuncios del mes pasado": self.run_report(
            question, access=self.access, claims=claims)

    def test_the_agent_produces_each_format(self):
        for fmt in ("md", "csv", "xlsx", "pdf", "html", "pptx"):
            with self.subTest(fmt=fmt):
                self.calls = []
                self.script = [plan_reply(fmt=fmt), response(None, tool_calls=[tool_call()]), response("Listo"),
                               file_draft()]
                report = self.run()
                file = report["file"]
                self.assertEqual(file["format"], fmt)
                self.assertIn("Archivo generado: informe-de-anuncios-", report["answer"])
                self.assertIn("«Inventada» no se encontró", report["answer"])
                self.assertNotIn("notes", file)
                self.assertIn(f"{self.claims_user}/{file['file_id']}", self.rbac.report_bucket.objects)
                # The model saw the tables of the output, and was told how to name them
                tool_message = next(m for m in self.calls[2]["messages"] if m.get("role") == "tool")
                self.assertIn("rows", tool_message["content"])
                self.assertIn("3 filas", tool_message["content"])
                self.assertIn("archivo " + fmt, self.calls[-1]["messages"][-1]["content"])

    def test_no_file_rules_without_a_format(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call()]), response("Listo"), file_draft()]
        report = self.run_report()
        self.assertIsNone(report["file"])
        self.assertIn("listas vacías", self.calls[-1]["messages"][-1]["content"])
        tool_message = next(m for m in self.calls[2]["messages"] if m.get("role") == "tool")
        self.assertNotIn("filas", tool_message["content"])

    def test_plan_offers_the_formats(self):
        self.script = [plan_reply(intent="chat", reply="Hola")]
        self.run_report("hola")
        prompt = self.calls[0]["messages"][0]["content"]
        for name in ("pptx (PowerPoint)", "html (página web HTML)", "xlsx (Excel)", "pdf (PDF)"):
            self.assertIn(name, prompt)
        self.assertNotIn("docx", json.dumps(self.calls[0]))


if __name__ == "__main__":
    unittest.main()
