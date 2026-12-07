"""Agent prompts (WP14): built-in versions, the admin API (versions, preview, try, activate, roll back), what the
agents send (instructions → role addenda → fixed rules → safety last) and the users' starter prompts."""
import asyncio
import sys
import unittest
import uuid
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from langchain_core.messages import HumanMessage  # noqa: E402

import main  # noqa: E402
from agents.audio import graph as audio_agent  # noqa: E402
from agents.common import prompts  # noqa: E402
from agents.documents import graph as documents_agent  # noqa: E402
from agents.reports import graph as reports_agent  # noqa: E402
from api.admin import agent_prompts as admin_api  # noqa: E402
from core import prompt_safety  # noqa: E402
from test_agents import FakeLLM, doc  # noqa: E402
from test_models import ModelsCase  # noqa: E402

TEXT = "Eres el asistente de la cooperativa. Responde en español, breve y con viñetas."


class PromptCase(ModelsCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)
        self.admin = self.rbac.headers("Marketing", roles=["admin", "employee"])

    def versions(self, agent="documents"):
        return self.client.get(f"/admin/agent-prompts/{agent}", headers=self.admin).json()["versions"]

    def create(self, agent="documents", **body):
        r = self.client.post(f"/admin/agent-prompts/{agent}/versions", json={"instructions": TEXT, **body},
                             headers=self.admin)
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()

    def activate(self, version_id):
        r = self.client.post(f"/admin/agent-prompts/versions/{version_id}/activate", headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()


class BuiltinTest(PromptCase):
    def test_sync_stores_the_code_wording_as_version_1(self):
        self.assertEqual(prompts.sync_builtin(), list(prompts.AGENTS))
        self.assertEqual(prompts.sync_builtin(), [])  # nothing changed
        for agent in prompts.AGENTS:
            active = prompts.active(agent)
            self.assertEqual((active.version, active.source), (1, "builtin"))
            self.assertEqual(active.instructions, prompts.builtin(agent).instructions)
        # Day one: the documents agent's system prompt is the code's
        self.assertEqual(documents_agent.system_prompt(prompts.active("documents").text()),
                         documents_agent.SYSTEM_PROMPT)

    def test_new_code_wording(self):
        prompts.sync_builtin()
        own = self.create("audio")
        self.activate(own["id"])
        changed = {k: prompts._Registered(v.instructions + " Sé breve.", v.preview)
                   for k, v in prompts._registered.items()}
        with mock.patch.dict(prompts._registered, changed):
            self.assertEqual(prompts.sync_builtin(), list(prompts.AGENTS))
        prompts.invalidate()
        self.assertEqual(prompts.active("documents").version, 2)  # a builtin was active: the new one is
        self.assertTrue(prompts.active("documents").instructions.endswith("Sé breve."))
        self.assertEqual(prompts.active("audio").version, 2)  # the admin's version stays active
        self.assertEqual([v["source"] for v in self.versions("audio")], ["builtin", "admin", "builtin"])

    def test_database_down_uses_the_code_wording(self):
        self.rbac.db.fail = True
        try:
            self.assertEqual(prompts.active("reports").instructions, reports_agent.INSTRUCTIONS)
        finally:
            self.rbac.db.fail = False


class AdminTest(PromptCase):
    def test_needs_the_admin_area(self):
        user = self.rbac.headers("Marketing", roles=["employee"])
        self.assertEqual(self.client.get("/admin/agent-prompts", headers=user).status_code, 403)
        tool_admin = self.rbac.headers("Marketing", roles=["tool_admin"])
        self.assertEqual(self.client.get("/admin/agent-prompts", headers=tool_admin).status_code, 403)
        self.assertEqual(self.client.get("/admin/agent-prompts", headers=self.admin).status_code, 200)

    def test_versions_activate_and_roll_back(self):
        prompts.sync_builtin()
        v2 = self.create(role_addenda={"manager": "Incluye una recomendación al final."},
                         starter_prompts=["¿Cuántos días de vacaciones tengo?",
                                          {"text": "Resumen de la política de crédito", "roles": ["manager"]}],
                         notes="Tono más breve")
        self.assertEqual((v2["version"], v2["active"], v2["source"]), (2, False, "admin"))
        self.assertEqual(v2["starter_prompts"][0], {"text": "¿Cuántos días de vacaciones tengo?", "roles": []})
        self.assertEqual(prompts.active("documents").version, 1)
        self.activate(v2["id"])
        self.assertEqual(prompts.active("documents").version, 2)
        listing = self.client.get("/admin/agent-prompts", headers=self.admin).json()["agents"]
        documents = next(a for a in listing if a["agent_key"] == "documents")
        self.assertEqual((documents["versions"], documents["active_version"]), (2, 2))
        v1 = self.versions()[0]
        self.activate(v1["id"])  # roll back
        self.assertEqual(prompts.active("documents").version, 1)
        actions = [(a[0], a[2], a[4]) for a in self.rbac.audit if a[0].startswith("agent_prompt")]
        self.assertEqual(actions[0][:2], ("agent_prompt.create", "documents"))
        self.assertEqual(actions[0][2]["roles"], ["manager"])
        self.assertNotIn("instructions", actions[0][2])
        self.assertEqual(actions[1:], [("agent_prompt.activate", "documents", {"version": 2, "previous_version": 1}),
                                       ("agent_prompt.activate", "documents", {"version": 1, "previous_version": 2})])
        created = self.create(activate=True)
        self.assertTrue(created["active"])

    def test_refusals(self):
        bad = [{"instructions": "corto"}, {"instructions": TEXT, "role_addenda": {"no_existe": "x"}},
               {"instructions": TEXT, "role_addenda": {"manager": "  "}},
               {"instructions": TEXT, "starter_prompts": ["dos\nlíneas"]},
               {"instructions": TEXT, "starter_prompts": [{"text": "Hola, ¿qué haces?", "roles": ["no_existe"]}]},
               {"instructions": TEXT, "starter_prompts": ["¿?"] * 3},
               {"instructions": TEXT, "starter_prompts": [f"Pregunta {i}" for i in range(21)]}]
        for body in bad:
            r = self.client.post("/admin/agent-prompts/documents/versions", json=body, headers=self.admin)
            self.assertEqual(r.status_code, 422, body)
        r = self.client.post("/admin/agent-prompts/otro/versions", json={"instructions": TEXT}, headers=self.admin)
        self.assertEqual(r.status_code, 422)
        self.assertEqual(self.client.post(f"/admin/agent-prompts/versions/{uuid.uuid4()}/activate",
                                          headers=self.admin).status_code, 404)

    def test_preview(self):
        v = self.create(role_addenda={"manager": "Incluye una recomendación al final."},
                        starter_prompts=["Pregunta general", {"text": "Solo gerentes", "roles": ["manager"]}])
        r = self.client.get(f"/admin/agent-prompts/versions/{v['id']}/preview?roles=manager", headers=self.admin)
        body = r.json()
        text = body["system_prompt"]
        self.assertTrue(text.startswith(TEXT))
        self.assertIn(prompts.ROLE_HEADER + "\nIncluye una recomendación al final.", text)
        self.assertIn(documents_agent.FORMAT_RULES, text)
        self.assertTrue(text.endswith(prompt_safety.UNTRUSTED_RULE))  # the safety base is always last
        self.assertLess(text.index("Incluye una"), text.index("Formato de la respuesta"))
        self.assertEqual(body["starter_prompts"], ["Pregunta general", "Solo gerentes"])
        plain = self.client.get(f"/admin/agent-prompts/versions/{v['id']}/preview", headers=self.admin).json()
        self.assertNotIn("Incluye una", plain["system_prompt"])
        self.assertEqual(plain["starter_prompts"], ["Pregunta general"])
        for agent in ("reports", "assistant", "audio"):
            row = self.create(agent)
            text = self.client.get(f"/admin/agent-prompts/versions/{row['id']}/preview",
                                   headers=self.admin).json()["system_prompt"]
            self.assertTrue(text.startswith(TEXT) and text.endswith(prompt_safety.UNTRUSTED_RULE), agent)

    def test_try_runs_the_version_as_the_admin(self):
        v = self.create(role_addenda={"admin": "Firma como el equipo de soporte."})
        seen = {}

        class Graph:
            async def ainvoke(self, inputs, config):
                seen.update(config["configurable"], inputs=inputs)
                return {"answer": {"answer": "Hola"}}

        with mock.patch.dict(admin_api.GRAPHS, {"documents": lambda: Graph()}):
            r = self.client.post(f"/admin/agent-prompts/versions/{v['id']}/try", json={"message": "Hola"},
                                 headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["answer"], {"answer": "Hola"})
        self.assertEqual(seen["prompt_version"].version, v["version"])
        self.assertIn("admin", seen["prompt_roles"])
        self.assertIsNotNone(seen["access"])
        self.assertEqual(prompts.active("documents").version, None)  # trying doesn't activate
        self.assertEqual(self.rbac.audit[-1][0], "agent_prompt.try")
        self.assertNotIn("Hola", str(self.rbac.audit[-1]))  # the question isn't audited
        audio = self.create("audio")  # the admin may not use the calls agent
        r = self.client.post(f"/admin/agent-prompts/versions/{audio['id']}/try", json={"message": "Hola"},
                             headers=self.admin)
        self.assertEqual(r.status_code, 403)


class AgentsUseTheActiveVersionTest(PromptCase):
    def setUp(self):
        super().setUp()
        self.fake = FakeLLM(answer={"answer": "14 días", "used_sources": [], "tags": ["x"], "action_items": []})
        patcher = self.fake.patch()
        self.addCleanup(patcher.stop)
        for module, name in ((documents_agent, "search_documents"), (audio_agent, "search_conversations")):
            p = mock.patch.object(module, name, return_value=[doc("Se otorgan 14 días.", filename="V.pdf")])
            p.start()
            self.addCleanup(p.stop)

    def system(self, graph, **configurable):
        asyncio.run(graph.ainvoke({"messages": [HumanMessage(content="¿Cuántos días?")], "user_department": "RRHH",
                                   "position": ""},
                                  config={"configurable": {"thread_id": str(uuid.uuid4()), **configurable}}))
        return [m for name, m in self.fake.json_calls if name.endswith("answer")][-1][0]["content"]

    def test_documents_and_audio(self):
        self.assertEqual(self.system(documents_agent.app_graph), documents_agent.SYSTEM_PROMPT)
        v = self.create(role_addenda={"manager": "Agrega una recomendación."})
        self.activate(v["id"])
        text = self.system(documents_agent.app_graph)
        self.assertTrue(text.startswith(TEXT))
        self.assertNotIn("Agrega una", text)
        self.assertIn("Agrega una", self.system(documents_agent.app_graph, prompt_roles=["manager"]))
        audio = self.create("audio", instructions="Eres un analista de llamadas. Resume en tres viñetas.")
        self.assertEqual(self.system(audio_agent.app_audio_graph), audio_agent.SYSTEM_PROMPT)  # not active yet
        trying = prompts.from_row(prompts.get_version(audio["id"]))
        text = self.system(audio_agent.app_audio_graph, prompt_version=trying)
        self.assertTrue(text.startswith("Eres un analista de llamadas."))
        self.assertTrue(text.endswith(prompt_safety.UNTRUSTED_RULE))

    def test_starter_prompts_for_the_user(self):
        v = self.create(starter_prompts=["¿Cuántos días de vacaciones tengo?",
                                         {"text": "Políticas para gerentes", "roles": ["manager"]}])
        self.activate(v["id"])
        employee = self.rbac.headers("Marketing", roles=["employee"])
        body = self.client.get("/me/starter-prompts", headers=employee).json()["starter_prompts"]
        self.assertEqual(body["documents"], ["¿Cuántos días de vacaciones tengo?"])
        self.assertIn("assistant", body)
        self.assertNotIn("audio", body)
        manager = self.rbac.headers("Marketing", roles=["employee", "manager"])
        body = self.client.get("/me/starter-prompts", headers=manager).json()["starter_prompts"]
        self.assertEqual(body["documents"], ["¿Cuántos días de vacaciones tengo?", "Políticas para gerentes"])
        self.assertEqual(body["audio"], [])


class MigrationTest(unittest.TestCase):
    def test_tables_are_closed_and_versions_immutable(self):
        sql = (ROOT / "app" / "db" / "migrations" / "0021_agent_prompts.sql").read_text()
        for table in ("agent_prompt_versions", "agent_prompt_active"):
            self.assertIn(f"alter table @@schema@@.{table} enable row level security", sql)
        self.assertIn("before update on @@schema@@.agent_prompt_versions", sql)
        self.assertNotIn("create policy", sql)
        self.assertIn("('admin', 'admin_area', 'agent_prompts', 'admin')", sql)


if __name__ == "__main__":
    unittest.main()
