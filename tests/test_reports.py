"""The report agent (WP12): plan → act over the user's own tools → verify figures and periods → answer with
sources; skills, limits, the render hook and the /ws/chat/reports socket."""
import asyncio
import copy
import json
import os
import re
import sys
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from langchain_core.messages import HumanMessage  # noqa: E402

import main  # noqa: E402
from agents.reports import graph, limits, render, results  # noqa: E402
from capabilities import native, periods, registry  # noqa: E402
from capabilities.skills import package as skill_package  # noqa: E402
from capabilities.skills import service as skill_service  # noqa: E402
from core import llm, security  # noqa: E402
from rbac import service as rbac_service  # noqa: E402
from rbac_fixtures import rule  # noqa: E402
from test_models import ModelsCase, response  # noqa: E402
from test_skills import SKILL_MD, make_zip  # noqa: E402

MODEL = "openrouter:vendor/fast"
TOOL = "demo_ads__stats"
PERIOD_SCHEMA = {"type": "object", "properties": {"period": periods.SCHEMA}, "additionalProperties": False}


def _stats(args, ctx):
    period = periods.resolve(args.get("period"))
    return {"since": period.since.isoformat(), "until": period.until.isoformat(), "spend": 1234.5,
            "clicks": 987, "ctr": 0.0312, "rows": [{"campaign": f"C{i}", "spend": i} for i in range(3)]}


DEMO_ADS = native.NativeTool(
    key="demo_ads", name="Anuncios demo", description="Métricas de anuncios", data_class="internal",
    operations=(native.NativeOperation("stats", "Gasto y clics del periodo", _stats, PERIOD_SCHEMA),),
)


def plan_reply(intent="report", reply="", skill="", preset="last_month", fmt="", since="", until=""):
    return response(json.dumps({"intent": intent, "reply": reply, "skill": skill, "period_preset": preset,
                                "since": since, "until": until, "metrics": ["gasto", "clics"], "format": fmt}))


def tool_call(name=TOOL, args=None, call_id="call_1"):
    function = SimpleNamespace(name=name, arguments=json.dumps(args if args is not None else {"period": {"preset": "last_month"}}))
    return SimpleNamespace(id=call_id, type="function", function=function)


def result_id(kwargs) -> str:
    for message in kwargs["messages"]:
        found = re.search(r'result_id="(r\d+)"', str(message.get("content")))
        if found:
            return found.group(1)
    return ""


def draft(spend="1,234.50", clicks="987", answer="Gasto: RD$1,234.50 y 987 clics (Anuncios demo, mes pasado)."):
    def build(kwargs):
        rid = result_id(kwargs)
        return response(json.dumps({"answer": answer, "title": "Informe de anuncios", "figures": [
            {"label": "Gasto", "value": spend, "result_id": rid, "calculated": False},
            {"label": "Clics", "value": clicks, "result_id": rid, "calculated": False},
            {"label": "Costo por clic", "value": "1.25", "result_id": "", "calculated": True},
        ]}))
    return build


class ReportCase(ModelsCase):
    def setUp(self):
        super().setUp()
        os.environ[graph.MODEL_ENV] = MODEL
        native.register(DEMO_ADS)
        self.addCleanup(native.unregister, DEMO_ADS.key)
        registry.sync_native_tools()
        cap = next(c for c in registry.list_capabilities() if c["key"] == "demo_ads")
        registry.update_capability(cap, {"enabled": True}, "t")
        registry.update_operation(cap["id"], "stats", {"enabled": True}, "t")
        results.clear()
        limits.reset()
        render.register(None)
        self.addCleanup(render.register, None)
        skill_service.version_content.cache_clear()
        self.calls, self.script = [], []
        patcher = mock.patch.object(llm, "_create", self.fake_create)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.progress = []

    def fake_create(self, provider, model, **kwargs):
        kwargs = copy.deepcopy(kwargs)
        self.calls.append(kwargs)
        step = self.script.pop(0)
        return step(kwargs) if callable(step) else step

    def member(self, tools=("demo_ads",), models=(MODEL,), extra=()):
        rules = [rule("capability", k) for k in tools] + [rule("model", m) for m in models] + list(extra)
        claims = self.rbac.claims("Marketing", rules=rules)
        return rbac_service.access_for(claims["user_id"]), claims

    async def _progress(self, stage, content):
        self.progress.append(stage)

    def run_report(self, question="Gasto y clics de anuncios del mes pasado", access=None, claims=None,
                   max_tool_calls=12, thread=None):
        if access is None:
            access, claims = self.member()
        config = {"configurable": {"thread_id": thread or str(uuid.uuid4()), "access": access, "claims": claims,
                                   "max_tool_calls": max_tool_calls, "progress": self._progress}}
        state = asyncio.run(graph.app_reports_graph.ainvoke({"messages": [HumanMessage(content=question)]}, config))
        return state["report"]

    def tool_audits(self):
        return [a for a in self.rbac.audit if a[0] == "capability.call"]


class ReportFlowTest(ReportCase):
    def test_report_with_verified_figures_and_sources(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        access, claims = self.member()
        report = self.run_report(access=access, claims=claims)
        last_month = periods.resolve({"preset": "last_month"})
        self.assertEqual(report["unverified"], [])
        self.assertIn("**Fuentes**", report["answer"])
        self.assertIn(f"Anuncios demo (stats) · {last_month.since} a {last_month.until}", report["answer"])
        self.assertEqual(report["sources"][0]["period"],
                         {"since": last_month.since.isoformat(), "until": last_month.until.isoformat()})
        self.assertEqual(len(self.tool_audits()), 1)
        self.assertEqual(self.progress, ["plan", "tool", "write"])
        # The model was offered only this user's tool, and saw the output with its result_id
        act = self.calls[1]
        self.assertEqual([t["function"]["name"] for t in act["tools"]], [TOOL])
        self.assertEqual(self.calls[2]["messages"][-1]["role"], "tool")
        self.assertIn("result_id=", self.calls[2]["messages"][-1]["content"])
        # The whole output is kept for the file, for this user only
        rid = report["sources"][0]["result_id"]
        self.assertIsNotNone(results.get(access.user_id, rid))
        self.assertIsNone(results.get(str(uuid.uuid4()), rid))

    def test_wrong_figure_is_corrected_once(self):
        fixed = draft()
        self.script = [plan_reply(), response(None, tool_calls=[tool_call()]), response("Listo"),
                       draft(spend="1,500.00"), fixed]
        report = self.run_report()
        self.assertEqual(report["unverified"], [])
        self.assertIn("verify", self.progress)
        self.assertTrue(self.calls[-1]["messages"][0]["content"].startswith("Corriges informes"))

    def test_figure_still_wrong_is_flagged(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call()]), response("Listo"),
                       draft(spend="1,500.00"), draft(spend="1,600.00")]
        report = self.run_report()
        self.assertEqual(len(report["unverified"]), 1)
        self.assertIn("\"Gasto\" (1,600.00): no aparece", report["unverified"][0])
        self.assertIn("**Atención:**", report["answer"])

    def test_query_of_another_period_is_flagged(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call(args={"period": {"preset": "last_7_days"}})]),
                       response("Listo"), draft()]
        report = self.run_report()
        self.assertTrue(any("usó el periodo" in p for p in report["unverified"]))

    def test_clarifying_question_and_chat_use_no_tools(self):
        self.script = [plan_reply(intent="clarify", reply="¿De qué cuenta de anuncios?")]
        report = self.run_report("Dame el informe")
        self.assertEqual(report["answer"], "¿De qué cuenta de anuncios?")
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.tool_audits(), [])

    def test_follow_up_keeps_the_conversation(self):
        access, claims = self.member()
        thread = str(uuid.uuid4())
        self.script = [plan_reply(intent="chat", reply="Hola, ¿qué informe necesitas?")]
        self.run_report("Hola", access, claims, thread=thread)
        self.script = [plan_reply(intent="chat", reply="Claro.")]
        self.run_report("¿Y qué puedes hacer?", access, claims, thread=thread)
        contents = [m["content"] for m in self.calls[-1]["messages"][1:]]
        self.assertEqual(contents, ["Hola", "Hola, ¿qué informe necesitas?", "¿Y qué puedes hacer?"])

    def test_without_the_model_or_tools(self):
        access, claims = self.member(models=())
        report = self.run_report(access=access, claims=claims)
        self.assertEqual(report["answer"], graph.NO_MODEL)
        self.assertEqual(self.calls, [])

        access, claims = self.member(tools=())
        self.script = [plan_reply()]
        report = self.run_report(access=access, claims=claims)
        self.assertEqual(report["answer"], graph.NO_TOOLS)
        self.assertIn("(ninguna)", self.calls[-1]["messages"][0]["content"])

    def test_sensitive_tools_never_reach_an_internal_model(self):
        cap = next(c for c in registry.list_capabilities() if c["key"] == "demo_ads")
        registry.update_capability(cap, {"data_class": "sensitive"}, "t")
        self.script = [plan_reply()]
        report = self.run_report()
        self.assertEqual(report["answer"], graph.NO_TOOLS)

    def test_tool_call_limit_and_forged_tools(self):
        self.script = [plan_reply(),
                       response(None, tool_calls=[tool_call(), tool_call(call_id="call_2"),
                                                  tool_call(name="other__delete", call_id="call_3")]),
                       response("Listo"), draft()]
        self.run_report(max_tool_calls=1)
        self.assertEqual(len(self.tool_audits()), 1)
        tool_messages = [m["content"] for m in self.calls[2]["messages"] if m["role"] == "tool"]
        self.assertIn("Límite de llamadas alcanzado", tool_messages[1])
        self.assertIn("no existe", tool_messages[2])
        self.assertNotIn("tools", self.calls[2])  # past the limit no tools are offered

    def test_refused_call_is_told_to_the_model(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call(args={"period": {"preset": "nope"}})]),
                       response("No pude"), draft()]
        self.run_report()
        self.assertEqual(self.tool_audits()[0][3], "denied")


class ReportSkillTest(ReportCase):
    def test_plan_picks_a_skill_and_its_instructions_drive_the_run(self):
        md = SKILL_MD.replace("[demo_reader]", "[demo_ads]")
        result = skill_service.upload(skill_package.read_zip(make_zip(md)), None, "t")
        registry.update_capability(result["capability"], {"enabled": True}, "t")
        access, claims = self.member(tools=("demo_ads", "informe_campanas"))
        self.script = [plan_reply(skill="informe_campanas"), response(None, tool_calls=[
            tool_call(name="read_skill_file", args={"path": "templates/informe.md"}, call_id="s1")]),
            response("Listo"), draft()]
        report = self.run_report(access=access, claims=claims)
        self.assertEqual(report["skill"], "informe_campanas")
        self.assertIn("informe_campanas", self.calls[0]["messages"][0]["content"])  # listed in the plan
        self.assertIn("<skill>", self.calls[1]["messages"][0]["content"])
        self.assertIn("1. Lee las métricas", self.calls[1]["messages"][0]["content"])
        self.assertIn("# Informe de {{mes}}", self.calls[2]["messages"][-1]["content"])
        self.assertIn(("skill.load", "capability", "informe_campanas"), [a[:3] for a in self.rbac.audit])

    def test_a_skill_the_user_cannot_use_is_ignored(self):
        self.script = [plan_reply(skill="informe_campanas"), response("Sin datos"), draft()]
        report = self.run_report()
        self.assertIsNone(report["skill"])
        self.assertNotIn("<skill>", self.calls[1]["messages"][0]["content"])


class RenderTest(ReportCase):
    def test_file_asked_without_a_renderer_stays_in_the_chat(self):
        self.script = [plan_reply(fmt="xlsx"), response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        report = self.run_report()
        self.assertIsNone(report["file"])
        self.assertIn("generación de archivos (xlsx) aún no está disponible", report["answer"])

    def test_renderer_gets_the_whole_outputs(self):
        seen = {}

        async def renderer(access, report):
            seen["report"] = report
            seen["full"] = results.get(access.user_id, report["result_ids"][0]).text
            return {"file_id": "f1", "filename": "informe.xlsx", "format": "xlsx", "url": "/files/f1"}

        render.register(renderer)
        self.script = [plan_reply(fmt="xlsx"), response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        report = self.run_report()
        self.assertEqual(report["file"]["filename"], "informe.xlsx")
        self.assertEqual(seen["report"]["title"], "Informe de anuncios")
        self.assertIn('"campaign": "C2"', seen["full"])
        self.assertIn("render", self.progress)


class NumberCheckTest(unittest.TestCase):
    def test_values_found_after_rounding(self):
        found = graph.numbers_in('{"spend": 1234.5, "ctr": 0.0312, "clicks": 987, "big": 1234567}')
        for value in ("1,234.50", "1234.5", "1.234,50", "RD$ 1,234.5", "1,235", "987", "3.12%", "3%", "0.03",
                      "1,234,567", "1.234.567"):
            self.assertTrue(graph.value_in(value, found), value)
        for value in ("1,300", "988", "4%", "sin número", "1,234.6"):
            self.assertFalse(graph.value_in(value, found), value)

    def test_rate_limit(self):
        limits.reset()
        self.assertTrue(limits.take_request("u", 2))
        self.assertTrue(limits.take_request("u", 2))
        self.assertFalse(limits.take_request("u", 2))
        self.assertTrue(limits.take_request("v", 2))


class ReportSocketTest(ReportCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)

    def token(self, extra=()):
        rules = [rule("capability", "demo_ads"), rule("model", MODEL), *extra]
        return security.create_access_token(self.rbac.claims("Marketing", rules=rules))

    def converse(self, token, *messages):
        frames = []
        with self.client.websocket_connect("/ws/chat/reports") as ws:
            ws.send_text(json.dumps({"type": "auth", "token": token}))
            frames.append(json.loads(ws.receive_text()))
            for message in messages:
                ws.send_text(json.dumps({"message": message}))
                while True:
                    frame = json.loads(ws.receive_text())
                    frames.append(frame)
                    if frame["type"] in ("answer", "error"):
                        break
        return frames

    def test_needs_the_agent(self):
        frames = self.converse(self.token())
        self.assertEqual(frames[0]["type"], "error")

    def test_progress_and_answer_frames(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        frames = self.converse(self.token(extra=[rule("agent", "reports")]), "Gasto del mes pasado")
        self.assertEqual(frames[0]["type"], "ready")
        self.assertEqual([f["stage"] for f in frames if f["type"] == "progress"], ["plan", "tool", "write"])
        answer = frames[-1]
        self.assertEqual(answer["type"], "answer")
        self.assertEqual(answer["sources"][0]["capability_key"], "demo_ads")
        self.assertEqual((answer["unverified"], answer["file"]), ([], None))

    def test_conversation_state_is_dropped_when_the_socket_closes(self):
        storage = graph.app_reports_graph.checkpointer.storage
        before = set(storage)
        self.script = [plan_reply(intent="chat", reply="Hola"), plan_reply(intent="chat", reply="Claro")]
        token = self.token(extra=[rule("agent", "reports")])

        def ask(ws, message):
            ws.send_text(json.dumps({"message": message}))
            while json.loads(ws.receive_text())["type"] == "progress":
                pass

        with self.client.websocket_connect("/ws/chat/reports") as ws:
            ws.send_text(json.dumps({"type": "auth", "token": token}))
            ws.receive_text()
            ask(ws, "Hola")
            self.assertEqual(len(set(storage) - before), 1)  # kept while the conversation is open
            ask(ws, "Y del mes pasado")
            self.assertEqual(len(self.calls[-1]["messages"]), 4)  # the follow-up saw the first turn
        self.assertEqual(set(storage) - before, set())

    def test_reports_per_hour(self):
        self.script = [plan_reply(intent="chat", reply="Hola")]
        frames = self.converse(self.token(extra=[rule("agent", "reports", reports_per_hour=1)]), "Hola", "Hola")
        self.assertEqual(frames[-1]["type"], "error")
        self.assertIn("1 informes por hora", frames[-1]["content"])

    def test_no_attachments(self):
        with self.client.websocket_connect("/ws/chat/reports") as ws:
            ws.send_text(json.dumps({"type": "auth", "token": self.token(extra=[rule("agent", "reports")])}))
            ws.receive_text()
            ws.send_text(json.dumps({"message": "Hola", "attachments": ["x"]}))
            self.assertEqual(json.loads(ws.receive_text())["type"], "error")


if __name__ == "__main__":
    unittest.main()
