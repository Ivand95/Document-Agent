"""Models per agent (user choice, admin defaults by department and role, environment defaults), the documents
agent on the model gateway, attachments in reports, and the assistant: documents and reports in one chat."""
import asyncio
import copy
import json
import os
import sys
import unittest
import uuid
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from langchain_core.documents import Document  # noqa: E402
from langchain_core.messages import HumanMessage  # noqa: E402

import main  # noqa: E402
from agents.assistant import graph as assistant  # noqa: E402
from agents.common import rag  # noqa: E402
from agents.documents import graph as documents  # noqa: E402
from agents.reports import graph as report_graph  # noqa: E402
from attachments import store as attachment_store  # noqa: E402
from attachments.extract import Extracted  # noqa: E402
from conversations import manager, requirements  # noqa: E402
from core import security  # noqa: E402
from providers import agent_models, gateway  # noqa: E402
from providers import registry as model_registry  # noqa: E402
from rbac import service as rbac_service  # noqa: E402
from rbac_fixtures import role_id, rule  # noqa: E402
from test_models import response  # noqa: E402
from test_reports import MODEL, ReportCase, draft, plan_reply, tool_call  # noqa: E402

OTHER = "openrouter:vendor/other"
OPENAI_EXTRA = "openai:gpt-4o-mini"


def documents_env() -> str:
    return agent_models.env_default("documents")


def doc_answer(text="Las vacaciones son 14 días.", sources=(1,)):
    return response(json.dumps({"answer": text, "used_sources": list(sources), "tags": ["vacaciones", "rrhh"]}))


def route_reply(intent, search_query="", reply="", **plan):
    fields = {"intent": intent, "reply": reply, "skill": "", "period_preset": "", "since": "", "until": "",
              "metrics": [], "format": "", "search_query": search_query}
    fields.update(plan)
    return response(json.dumps(fields))


DOCS = [Document(page_content="Las vacaciones son de 14 días laborables.",
                 metadata={"filename": "politica.pdf", "category": "rrhh", "section": "Vacaciones", "page_no": 3})]


class AssistantCase(ReportCase):
    def setUp(self):
        super().setUp()
        self.models = []
        openai = model_registry.get_provider("openai")
        openrouter = model_registry.get_provider("openrouter")
        other = model_registry.add_model(openrouter, "vendor/other", "Other", None, None, True, True, None, "t")
        model_registry.update_model(other, {"enabled": True}, "t")
        extra = model_registry.add_model(openai, "gpt-4o-mini", "Mini", None, None, True, True, None, "t",
                                         supports_vision=True)
        model_registry.update_model(extra, {"enabled": True}, "t")
        for name in ("DOCUMENTS_AGENT_MODEL", "DOC_DATA_CLASS", "DOC_CATEGORY_DATA_CLASSES", "ATTACHMENT_DATA_CLASS",
                     "RETRIEVAL_MAX_DATA_CLASS"):
            patcher = mock.patch.dict(os.environ, {})
            patcher.start()
            self.addCleanup(patcher.stop)
            os.environ.pop(name, None)
        search = mock.patch.object(documents, "search_documents", return_value=list(DOCS))
        search.start()
        self.addCleanup(search.stop)
        rerank = mock.patch.object(rag, "RERANK_ENABLED", False)
        rerank.start()
        self.addCleanup(rerank.stop)
        attachment_store.clear()
        self.addCleanup(attachment_store.clear)

    def fake_create(self, provider, model, **kwargs):
        self.models.append(f"{provider}:{model}")
        kwargs = copy.deepcopy(kwargs)
        self.calls.append(kwargs)
        step = self.script.pop(0)
        return step(kwargs) if callable(step) else step

    def person(self, models=(MODEL,), department="Marketing", roles=(), extra=(), tools=("demo_ads",)):
        rules = [rule("capability", t) for t in tools] + [rule("model", m) for m in models] + list(extra)
        claims = self.rbac.claims(department, rules=rules, roles=roles)
        return rbac_service.access_for(claims["user_id"]), claims


class AgentModelsTest(AssistantCase):
    def test_user_then_department_then_role_then_environment(self):
        access, _ = self.person(models=(MODEL, OTHER, OPENAI_EXTRA), roles=("manager",))
        agent_models.set_preference(access, "documents", MODEL)
        agent_models.set_default("documents", OPENAI_EXTRA, "admin", department="marketing")
        agent_models.set_default("documents", OTHER, "admin", role_id=role_id("manager"))
        self.assertEqual(agent_models.resolve(access, "documents", "internal"), agent_models.Choice(MODEL, "user"))
        agent_models.clear_preference(access, "documents")
        self.assertEqual(agent_models.resolve(access, "documents", "internal").source, "department")
        for row in agent_models.list_defaults("documents"):
            if row.get("department"):
                agent_models.delete_default(row["id"])
        self.assertEqual(agent_models.resolve(access, "documents", "internal"), agent_models.Choice(OTHER, "role"))
        for row in agent_models.list_defaults():
            agent_models.delete_default(row["id"])
        self.assertEqual(agent_models.resolve(access, "documents", "internal"),
                         agent_models.Choice(documents_env(), "env"))

    def test_a_model_that_cannot_read_the_data_is_skipped(self):
        access, _ = self.person(models=(MODEL, OPENAI_EXTRA))
        agent_models.set_preference(access, "documents", MODEL)
        agent_models.set_default("documents", OPENAI_EXTRA, "admin", department="Marketing")
        choice = agent_models.resolve(access, "documents", "sensitive")  # OpenRouter models read `internal`
        self.assertEqual((choice.model, choice.source, choice.preferred), (OPENAI_EXTRA, "department", MODEL))

    def test_a_default_never_grants_the_model(self):
        access, _ = self.person(models=())
        agent_models.set_default("documents", MODEL, "admin", department="Marketing")
        self.assertEqual(agent_models.resolve(access, "documents", "internal").model, documents_env())

    def test_documents_environment_default_is_open_unless_denied(self):
        access, _ = self.person(models=())
        self.assertEqual(agent_models.resolve(access, "documents", "sensitive").model, documents_env())
        denied, _ = self.person(models=(), extra=[rule("model", documents_env(), effect="deny")])
        with self.assertRaises(agent_models.NoModel):
            agent_models.resolve(denied, "documents", "internal")

    def test_reports_environment_default_needs_a_grant(self):
        access, _ = self.person(models=())
        with self.assertRaises(agent_models.NoModel):
            agent_models.resolve(access, "reports", "internal")
        allowed, _ = self.person(models=(MODEL,))
        self.assertEqual(agent_models.resolve(allowed, "reports", "internal").model, MODEL)

    def test_ungated_is_only_for_openai(self):
        access, _ = self.person(models=())
        with self.assertRaises(gateway.ModelError) as e:
            gateway.authorize(access, MODEL, "internal", ungated=True)
        self.assertEqual(e.exception.code, "denied")
        self.assertEqual(gateway.authorize(access, "openai:gpt-4.1", "sensitive", ungated=True).model.ref,
                         "openai:gpt-4.1")

    def test_only_allowed_models_can_be_picked(self):
        access, _ = self.person(models=(MODEL,))
        with self.assertRaises(ValueError):
            agent_models.set_preference(access, "documents", OTHER)
        self.assertEqual(agent_models.set_preference(access, "documents", MODEL), MODEL)
        picker = {m["model"] for m in agent_models.available(access, "documents")}
        self.assertEqual(picker, {MODEL, documents_env()})

    def test_admin_default_validation(self):
        with self.assertRaises(ValueError):
            agent_models.set_default("reports", "openrouter:vendor/plain", "admin", department="Marketing")
        with self.assertRaises(ValueError):
            agent_models.set_default("documents", "openrouter:vendor/nope", "admin", department="Marketing")
        with self.assertRaises(ValueError):
            agent_models.set_default("documents", MODEL, "admin")
        # A second default for the same department replaces the first
        agent_models.set_default("documents", MODEL, "admin", department="Marketing")
        agent_models.set_default("documents", OTHER, "admin", department=" marketing ")
        rows = agent_models.list_defaults("documents")
        self.assertEqual([(r["department"], r["model"]) for r in rows], [("Marketing", OTHER)])


class ModelApiTest(AssistantCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)

    def test_me_models(self):
        headers = self.rbac.headers("Marketing", rules=[rule("model", MODEL), rule("agent", "reports")])
        listed = self.client.get("/me/models", headers=headers).json()
        self.assertEqual(set(listed["agents"]), {"documents", "reports"})
        self.assertEqual(listed["agents"]["documents"]["effective"], {"model": documents_env(), "source": "env"})
        self.assertEqual(listed["agents"]["reports"]["effective"], {"model": MODEL, "source": "env"})
        self.assertEqual(self.client.put("/me/models/documents", json={"model": OTHER}, headers=headers).status_code,
                         422)
        self.assertEqual(self.client.put("/me/models/documents", json={"model": MODEL}, headers=headers).json(),
                         {"agent": "documents", "model": MODEL})
        documents_now = self.client.get("/me/models", headers=headers).json()["agents"]["documents"]
        self.assertEqual((documents_now["chosen"], documents_now["effective"]["source"]), (MODEL, "user"))
        self.assertEqual(self.client.delete("/me/models/documents", headers=headers).status_code, 204)
        self.assertIsNone(self.client.get("/me/models", headers=headers).json()["agents"]["documents"]["chosen"])

    def test_me_models_only_for_my_agents(self):
        headers = self.rbac.headers("Marketing", rules=[rule("model", MODEL)])
        self.assertEqual(set(self.client.get("/me/models", headers=headers).json()["agents"]), {"documents"})
        self.assertEqual(self.client.put("/me/models/reports", json={"model": MODEL}, headers=headers).status_code,
                         403)

    def test_admin_defaults(self):
        admin = self.rbac.headers("TI", roles=("admin",))
        self.assertEqual(self.client.get("/admin/agent-models", headers=self.rbac.headers("Marketing")).status_code,
                         403)
        created = self.client.put("/admin/agent-models", headers=admin,
                                  json={"agent": "documents", "model": MODEL, "role_id": role_id("manager")})
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["role"]["key"], "manager")
        both = self.client.put("/admin/agent-models", headers=admin,
                               json={"agent": "documents", "model": MODEL, "role_id": role_id("manager"),
                                     "department": "Marketing"})
        self.assertEqual(both.status_code, 422)
        missing = self.client.put("/admin/agent-models", headers=admin,
                                  json={"agent": "documents", "model": MODEL, "role_id": str(uuid.uuid4())})
        self.assertEqual(missing.status_code, 404)
        listed = self.client.get("/admin/agent-models", headers=admin).json()
        self.assertEqual([d["model"] for d in listed["defaults"]], [MODEL])
        self.assertEqual(listed["agents"]["documents"]["environment_default"], documents_env())
        self.assertEqual(self.client.delete(f"/admin/agent-models/{created.json()['id']}", headers=admin).status_code,
                         204)
        actions = [a[0] for a in self.rbac.audit]
        self.assertIn("agent_model.default_set", actions)
        self.assertIn("agent_model.default_delete", actions)

    def test_vision_flag_on_models(self):
        mini = next(r for r in self.rbac.db.tables["llm_models"] if r["model_id"] == "gpt-4o-mini")
        self.assertTrue(mini["supports_vision"])
        self.assertTrue(agent_models.supports_vision(OPENAI_EXTRA))
        self.assertFalse(agent_models.supports_vision(MODEL))
        self.assertTrue(agent_models.supports_vision(documents_env()))  # the core model, not listed


class DocumentsOnGatewayTest(AssistantCase):
    def ask(self, access, claims, question="¿Cuántos días de vacaciones tengo?", state=None, attachments=None):
        config = {"configurable": {"thread_id": str(uuid.uuid4()), "access": access, "claims": claims}}
        if attachments:
            config["configurable"].update({"attachments": [a.id for a in attachments], "user_id": access.user_id})
        inputs = {"messages": [HumanMessage(content=question)], "user_department": "Marketing", "position": "",
                  "allowed_categories": ["rrhh"], **(state or {})}
        return asyncio.run(documents.app_graph.ainvoke(inputs, config))

    def test_answers_with_the_users_model_and_records_the_data_class(self):
        access, claims = self.person()
        agent_models.set_preference(access, "documents", MODEL)
        self.script = [doc_answer()]
        result = self.ask(access, claims)
        self.assertEqual(self.models, [MODEL])
        self.assertEqual(result["answer"]["model"], MODEL)
        self.assertEqual(result["answer"]["document_reference"], "politica.pdf")
        self.assertEqual(result["history_data_class"], "internal")
        self.assertEqual(self.calls[0]["response_format"]["json_schema"]["schema"], documents.ANSWER_SCHEMA)

    def test_sensitive_chunks_go_to_a_model_that_may_read_them(self):
        access, claims = self.person()
        agent_models.set_preference(access, "documents", MODEL)
        self.script = [doc_answer()]
        with mock.patch.dict(os.environ, {"DOC_CATEGORY_DATA_CLASSES": json.dumps({"rrhh": "sensitive"})}):
            result = self.ask(access, claims)
        self.assertEqual(self.models, [documents_env()])
        # The notice is structured, not in the answer text
        self.assertNotIn("el modelo que elegiste", result["answer"]["answer"])
        notice = result["answer"]["model_notice"]
        self.assertEqual((notice["model"], notice["preferred"], notice["reason"], notice["data_class"]),
                         (documents_env(), MODEL, "data_class", "sensitive"))
        self.assertIn(f"el modelo que elegiste ({MODEL})", notice["message"])
        self.assertEqual(result["history_data_class"], "sensitive")

    def test_no_model_for_the_data(self):
        access, claims = self.person(extra=[rule("model", documents_env(), effect="deny")])
        result = self.ask(access, claims)
        self.assertEqual(self.models, [])
        self.assertEqual(result["answer"]["answer"], documents.NO_MODEL)

    def test_images_only_go_to_models_that_read_them(self):
        access, claims = self.person()
        agent_models.set_preference(access, "documents", MODEL)
        image = attachment_store.add(access.user_id, Extracted(filename="foto.png", extension="png", kind="image", media_type="image/png",
                                                               size_bytes=4, text="", truncated=False, image=b"\x89PNG"), [])
        self.script = [response(json.dumps({"answer": "Sin ver la imagen.", "used_sources": [], "tags": ["a", "b"],
                                            "used_attachments": []}))]
        with mock.patch.dict(os.environ, {"ATTACHMENT_DATA_CLASS": "internal"}):
            self.ask(access, claims, "¿Qué hay en la foto?", attachments=[image])
        self.assertEqual(self.models, [MODEL])
        sent = json.dumps(self.calls[0]["messages"], ensure_ascii=False)
        self.assertNotIn("image_url", sent)
        self.assertIn("no lee imágenes", sent)

    def test_rewrite_is_skipped_above_the_retrieval_limit(self):
        state = {"messages": [HumanMessage(content="hola")], "history_data_class": "sensitive"}
        with mock.patch.dict(os.environ, {"RETRIEVAL_MAX_DATA_CLASS": "internal"}), \
                mock.patch.object(rag, "rewrite_question") as rewrite:
            out = asyncio.run(documents.rewrite_query(state))
        rewrite.assert_not_called()
        self.assertEqual(out["search_query"], "hola")

    def test_internal_callers_keep_the_core_model(self):
        with mock.patch.object(documents.llm, "chat_json", mock.AsyncMock(return_value={
                "answer": "ok", "used_sources": [], "tags": ["a", "b"]})) as core:
            out = asyncio.run(documents.generate_answer(
                {"messages": [HumanMessage(content="hola")], "context": []}, {"configurable": {}}))
        core.assert_awaited_once()
        self.assertNotIn("model", out["answer"])


class ReportAttachmentsTest(AssistantCase):
    def test_figures_from_an_attachment_are_verified_and_listed(self):
        access, claims = self.person(tools=())
        sheet = attachment_store.add(access.user_id, Extracted(filename="ventas.csv", extension="csv", kind="document",
                                                               media_type="text/csv", size_bytes=30,
                                                               text="total,4321.5", truncated=False),
                                     ["total,4321.5"])
        self.script = [plan_reply(preset="last_month"), response("Listo"),
                       draft(spend="4,321.50", clicks="4321.5", answer="Ventas: 4,321.50 (ventas.csv).")]
        config = {"configurable": {"thread_id": str(uuid.uuid4()), "access": access, "claims": claims,
                                   "attachments": [sheet.id], "user_id": access.user_id}}
        with mock.patch.dict(os.environ, {"ATTACHMENT_DATA_CLASS": "internal"}):
            state = asyncio.run(report_graph.app_reports_graph.ainvoke(
                {"messages": [HumanMessage(content="Total de ventas del adjunto")]}, config))
        report = state["report"]
        self.assertEqual(report["unverified"], [])
        self.assertEqual([(s["capability"], s["operation"]) for s in report["sources"]], [("ventas.csv", "adjunto")])
        self.assertEqual(report["capabilities"], [])
        self.assertEqual(report["attachments"], ["ventas.csv"])
        act = str(self.calls[1]["messages"])
        self.assertIn('archivo="ventas.csv"', act)
        self.assertIn('result_id="r', act)

    def test_sensitive_attachments_need_a_model_that_reads_them(self):
        access, claims = self.person(tools=())  # only an OpenRouter (internal) model
        sheet = attachment_store.add(access.user_id, Extracted(filename="socios.csv", extension="csv", kind="document",
                                                               media_type="text/csv", size_bytes=5, text="x",
                                                               truncated=False), ["x"])
        config = {"configurable": {"thread_id": str(uuid.uuid4()), "access": access, "claims": claims,
                                   "attachments": [sheet.id], "user_id": access.user_id}}
        state = asyncio.run(report_graph.app_reports_graph.ainvoke(
            {"messages": [HumanMessage(content="Resume el adjunto")]}, config))
        self.assertEqual(state["report"]["answer"], report_graph.NO_MODEL)
        self.assertEqual(self.models, [])


class AssistantGraphTest(AssistantCase):
    def run_turn(self, access, claims, question, paths=("documents", "reports"), thread=None, quota=None):
        config = {"configurable": {"thread_id": thread or str(uuid.uuid4()), "access": access, "claims": claims,
                                   "paths": list(paths), "max_tool_calls": 5, "report_quota": quota}}
        inputs = {"messages": [HumanMessage(content=question)], "user_department": "Marketing", "position": "",
                  "allowed_categories": ["rrhh"] if "documents" in paths else []}
        return asyncio.run(assistant.app_assistant_graph.ainvoke(inputs, config))

    def test_documents_turn_then_report_turn_in_one_conversation(self):
        access, claims = self.person()
        thread = str(uuid.uuid4())
        self.script = [route_reply("documents", search_query="días de vacaciones"), doc_answer()]
        first = self.run_turn(access, claims, "¿Cuántos días de vacaciones tengo?", thread=thread)
        self.assertEqual(first["result"]["mode"], "documents")
        self.assertEqual(first["result"]["content"]["document_reference"], "politica.pdf")
        documents.search_documents.assert_called_with("días de vacaciones", ["rrhh"])
        self.assertEqual(self.models, [MODEL, documents_env()])  # routed by the reports model

        self.script = [route_reply("report", period_preset="last_month", metrics=["gasto"]),
                       response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        second = self.run_turn(access, claims, "Ahora el gasto de anuncios del mes pasado", thread=thread)
        self.assertEqual(second["result"]["mode"], "reports")
        self.assertEqual(second["result"]["report"]["sources"][0]["capability_key"], "demo_ads")
        self.assertEqual(second["result"]["used"]["capabilities"], ["demo_ads"])
        self.assertEqual(second["result"]["used"]["models"], [MODEL])
        self.assertEqual(len(second["messages"]), 4)  # both turns are in the conversation
        self.assertEqual(second["answer"], {})  # the previous turn's documents answer was cleared

    def test_documents_only_user_is_offered_no_reports(self):
        access, claims = self.person(models=(), tools=())
        self.script = [route_reply("chat", reply="Solo puedo responder con documentos.")]
        result = self.run_turn(access, claims, "Hazme un informe de gasto", paths=("documents",))
        self.assertEqual(result["result"], {"mode": "chat", "content": "Solo puedo responder con documentos.",
                                            "text": "Solo puedo responder con documentos.",
                                            "used": {"models": [documents_env()], "capabilities": [],
                                                     "data_class": None}})
        schema = self.calls[0]["response_format"]["json_schema"]["schema"]
        self.assertEqual(schema["properties"]["intent"]["enum"], ["documents", "clarify", "chat"])
        self.assertNotIn("demo_ads", json.dumps(self.calls[0]["messages"]))

    def test_report_quota_counts_report_turns_only(self):
        access, claims = self.person()
        calls = []

        def quota():
            calls.append(1)
            return "Alcanzaste el máximo."

        self.script = [route_reply("documents", search_query="x"), doc_answer()]
        self.run_turn(access, claims, "¿Política de vacaciones?", quota=quota)
        self.assertEqual(calls, [])
        self.script = [route_reply("report", period_preset="last_month")]
        result = self.run_turn(access, claims, "Gasto del mes", quota=quota)
        self.assertEqual(calls, [1])
        self.assertEqual(result["result"]["content"], "Alcanzaste el máximo.")

    def test_no_paths_no_model_call(self):
        access, claims = self.person()
        result = self.run_turn(access, claims, "Hola", paths=())
        self.assertEqual(result["result"]["content"], assistant.NO_PATHS)
        self.assertEqual(self.models, [])

    def test_restore_node(self):
        self.assertEqual(manager.LAST_NODE["assistant"], "finish")
        self.assertIn("finish", assistant.app_assistant_graph.nodes)
        self.assertEqual(manager.EXTRA_KEYS["assistant"], ("history_data_class",))


class AssistantSocketTest(AssistantCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)

    def converse(self, token, *messages, attachments=None):
        frames = []
        with self.client.websocket_connect("/ws/chat/assistant") as ws:
            ws.send_text(json.dumps({"type": "auth", "token": token}))
            frames.append(json.loads(ws.receive_text()))
            if frames[0]["type"] != "ready":
                return frames
            for message in messages:
                frame = {"message": message}
                if attachments:
                    frame["attachments"] = attachments
                ws.send_text(json.dumps(frame))
                while True:
                    frame = json.loads(ws.receive_text())
                    frames.append(frame)
                    if frame["type"] in ("answer", "error"):
                        break
        return frames

    def token(self, *extra, department="Marketing"):
        rules = [rule("capability", "demo_ads"), rule("model", MODEL), *extra]
        return security.create_access_token(self.rbac.claims(department, rules=rules))

    def test_needs_one_of_the_agents(self):
        no_agents = [rule("agent", "documents", effect="deny")]
        frames = self.converse(self.token(*no_agents))
        self.assertEqual(frames[0]["type"], "error")

    def test_documents_answer_frame_and_saved_conversation(self):
        self.script = [route_reply("documents", search_query="vacaciones"), doc_answer()]
        frames = self.converse(self.token(rule("agent", "reports")), "¿Cuántos días de vacaciones tengo?")
        answer = frames[-1]
        self.assertEqual((answer["type"], answer["mode"]), ("answer", "documents"))
        self.assertEqual(answer["content"]["document_reference"], "politica.pdf")
        self.assertEqual(answer["models"], sorted({MODEL, documents_env()}))
        self.assertEqual(answer["attachments"], [])
        row = self.rbac.db.tables["conversations"][0]
        self.assertEqual(row["agent_key"], "assistant")
        self.assertEqual(row["requirements"]["models"], sorted({MODEL, documents_env()}))
        self.assertEqual(row["requirements"]["data_class"], "internal")

    def test_report_answer_frame_with_progress(self):
        self.script = [route_reply("report", period_preset="last_month", metrics=["gasto"]),
                       response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        frames = self.converse(self.token(rule("agent", "reports")), "Gasto de anuncios del mes pasado")
        self.assertEqual([f["stage"] for f in frames if f["type"] == "progress"], ["plan", "tool", "write"])
        answer = frames[-1]
        self.assertEqual(answer["mode"], "reports")
        self.assertEqual(answer["sources"][0]["capability_key"], "demo_ads")
        self.assertIn("**Fuentes**", answer["content"])

    def test_reports_rate_limit_only_on_report_turns(self):
        token = self.token(rule("agent", "reports", reports_per_hour=1))
        self.script = [route_reply("chat", reply="Hola"), route_reply("chat", reply="Hola"),
                       route_reply("report", period_preset="last_month"),
                       response(None, tool_calls=[tool_call()]), response("Listo"), draft(),
                       route_reply("report", period_preset="last_month")]
        frames = self.converse(token, "Hola", "Hola", "Gasto", "Gasto otra vez")
        answers = [f for f in frames if f["type"] == "answer"]
        self.assertEqual([a["mode"] for a in answers], ["chat", "chat", "reports", "chat"])
        self.assertIn("1 informes por hora", answers[-1]["content"])
        self.assertEqual([a.get("code") for a in answers], [None, None, None, "report_rate_limited"])

    def test_attachments_reach_the_report_path(self):
        token = self.token(rule("agent", "reports"))
        headers = {"Authorization": f"Bearer {token}"}
        upload = self.client.post("/chat/attachments", params={"filename": "ventas.txt"}, content=b"total 4321.5",
                                  headers=headers)
        self.assertEqual(upload.status_code, 201, upload.text)
        self.script = [route_reply("report", period_preset="last_month"), response("Listo"),
                       draft(spend="4,321.50", clicks="4321.5")]
        with mock.patch.dict(os.environ, {"ATTACHMENT_DATA_CLASS": "internal"}):
            frames = self.converse(token, "Total del adjunto", attachments=[upload.json()["id"]])
        answer = frames[-1]
        self.assertEqual(answer["mode"], "reports", answer)
        self.assertEqual([s["capability"] for s in answer["sources"]], ["ventas.txt"])
        self.assertEqual([a["filename"] for a in answer["attachments"]], ["ventas.txt"])


class RequirementsTest(AssistantCase):
    def test_a_lost_model_is_a_warning_when_another_can_answer(self):
        access, _ = self.person(models=(OPENAI_EXTRA,))
        reqs = requirements.used("assistant", models=[MODEL], data_class="internal")
        problems, warnings, current = requirements.check(access, "assistant", reqs)
        self.assertEqual(problems, [])
        self.assertIn(MODEL, warnings[0])
        self.assertEqual(current["models"], [])

    def test_refused_when_no_model_can_answer(self):
        access, _ = self.person(models=(), extra=[rule("model", documents_env(), effect="deny")])
        reqs = requirements.used("documents", model=MODEL, data_class="internal")
        problems, _, _ = requirements.check(access, "documents", reqs)
        self.assertIn(MODEL, problems[0])

    def test_core_model_only_for_audio(self):
        self.assertIn("core_model", requirements.used("audio"))
        self.assertNotIn("core_model", requirements.used("documents", model=MODEL))


if __name__ == "__main__":
    unittest.main()
