"""Saved chat conversations: several per agent, reconnecting, sleeping and waking, expiry, deletion, the
reconnect checks (models, capabilities and their versions, features) and attachments kept in the bucket."""
import asyncio
import json
import operator
import os
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
from langchain_core.messages import AIMessage  # noqa: E402
from langgraph.checkpoint.memory import MemorySaver  # noqa: E402
from langgraph.graph import END, StateGraph  # noqa: E402
from typing_extensions import TypedDict  # noqa: E402

import main  # noqa: E402
from agents.common import rag  # noqa: E402
from agents.reports import graph as report_graph  # noqa: E402
from api import chat  # noqa: E402
from attachments import store as attachment_store  # noqa: E402
from capabilities import registry  # noqa: E402
from conversations import manager, service  # noqa: E402
from core import security  # noqa: E402
from rbac_fixtures import rule  # noqa: E402
from test_models import response  # noqa: E402
from test_reports import MODEL, ReportCase, draft, plan_reply, tool_call  # noqa: E402


class DocState(TypedDict, total=False):
    messages: Annotated[list, operator.add]
    allowed_categories: list
    user_department: str
    position: str
    answer: dict


def documents_graph(seen: list):
    """A documents agent with a real checkpointer: answers with what it remembers and the attachments it got."""
    def generate(state, config):
        conf = config["configurable"]
        ids = conf.get("attachments") or []
        found, _ = attachment_store.get_many(conf.get("user_id") or "", ids)
        seen.append({"history": [m.content for m in state["messages"]], "attachments": [a.chunks for a in found]})
        text = f"respuesta {len(state['messages'])}"
        # A question that mentions the web gets an answer citing a web source (agents/documents/graph.py)
        sources = [{"title": "Fuente", "url": "https://example.com/a"}] if "web" in state["messages"][-1].content else []
        return {"answer": {"answer": text, "web_sources": sources},
                "messages": [rag.answer_message(text, sources)]}

    workflow = StateGraph(DocState)
    workflow.add_node("generate", generate)
    workflow.set_entry_point("generate")
    workflow.add_edge("generate", END)
    return workflow.compile(checkpointer=MemorySaver())


class ConversationCase(ReportCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)
        attachment_store.clear()
        self.addCleanup(attachment_store.clear)
        self.seen = []
        self.docs = documents_graph(self.seen)
        patcher = mock.patch.object(chat, "get_app_graph", return_value=self.docs)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.claims = self.rbac.claims("Marketing", rules=[rule("capability", "demo_ads"), rule("model", MODEL),
                                                           rule("agent", "reports")])
        self.token = security.create_access_token(self.claims)
        self.headers = {"Authorization": f"Bearer {self.token}"}

    def ws(self, path="/ws/chat", conversation_id=None, token=None):
        socket = self.client.websocket_connect(path)
        ws = socket.__enter__()
        self.addCleanup(socket.__exit__, None, None, None)
        frame = {"type": "auth", "token": token or self.token}
        if conversation_id:
            frame["conversation_id"] = conversation_id
        ws.send_text(json.dumps(frame))
        return ws, json.loads(ws.receive_text())

    @staticmethod
    def ask(ws, message, **extra):
        ws.send_text(json.dumps({"message": message, **extra}))
        while True:
            frame = json.loads(ws.receive_text())
            if frame["type"] != "progress":
                return frame

    def rows(self):
        return self.rbac.db.tables.get("conversations", [])


class LifecycleTest(ConversationCase):
    def test_saved_encrypted_after_the_first_answer_and_listed(self):
        ws, ready = self.ws()
        self.assertEqual((ready["type"], ready["history"], ready["warnings"]), ("ready", [], []))
        self.assertEqual(self.rows(), [])  # nothing saved before a question
        answer = self.ask(ws, "¿Cuál es la política de vacaciones?")
        self.assertEqual(answer["conversation_id"], ready["conversation_id"])
        row = self.rows()[0]
        self.assertEqual((row["agent_key"], row["message_count"]), ("documents", 2))
        self.assertNotIn("vacaciones", json.dumps(row))  # title and state are encrypted
        listed = self.client.get("/chat/conversations", headers=self.headers).json()
        self.assertEqual(listed["limit_per_agent"], 3)
        self.assertEqual([(c["id"], c["title"], c["state"]) for c in listed["conversations"]],
                         [(ready["conversation_id"], "¿Cuál es la política de vacaciones?", "awake")])
        self.assertEqual(self.client.get("/chat/conversations?agent=audio", headers=self.headers).json()
                         ["conversations"], [])

    def test_reconnect_brings_the_history_back(self):
        ws, ready = self.ws()
        self.ask(ws, "primera")
        ws.close()
        ws, again = self.ws(conversation_id=ready["conversation_id"])
        self.assertEqual(again["conversation_id"], ready["conversation_id"])
        self.assertEqual([m["content"] for m in again["history"]], ["primera", "respuesta 1"])
        self.ask(ws, "segunda")
        self.assertEqual(self.seen[-1]["history"], ["primera", "respuesta 1", "segunda"])

    def test_sleep_frees_memory_and_the_next_use_wakes_it(self):
        ws, ready = self.ws()
        conversation_id = ready["conversation_id"]
        self.ask(ws, "primera")
        ws.close()
        time.sleep(0.05)
        self.assertEqual(manager.sleep_idle(time.monotonic() + service.sleep_seconds() + 1), 1)
        self.assertIsNone(manager.awake(conversation_id))
        self.assertNotIn(conversation_id, self.docs.checkpointer.storage)  # its state left memory
        ws, again = self.ws(conversation_id=conversation_id)
        self.assertEqual([m["content"] for m in again["history"]], ["primera", "respuesta 1"])
        self.ask(ws, "segunda")
        self.assertEqual(self.seen[-1]["history"], ["primera", "respuesta 1", "segunda"])

    def test_history_keeps_the_web_sources_of_each_answer(self):
        ws, ready = self.ws()
        conversation_id = ready["conversation_id"]
        self.ask(ws, "primera")
        self.ask(ws, "busca en la web")
        ws.close()
        expected = [{"role": "user", "content": "primera"},
                    {"role": "assistant", "content": "respuesta 1", "web_sources": []},
                    {"role": "user", "content": "busca en la web"},
                    {"role": "assistant", "content": "respuesta 3",
                     "web_sources": [{"title": "Fuente", "url": "https://example.com/a"}]}]
        _, again = self.ws(conversation_id=conversation_id)
        self.assertEqual(again["history"], expected)
        # Also once it slept: the sources are saved with the conversation and come back with it
        time.sleep(0.05)
        manager.sleep_idle(time.monotonic() + service.sleep_seconds() + 1)
        self.assertIsNone(manager.awake(conversation_id))
        _, woken = self.ws(conversation_id=conversation_id)
        self.assertEqual(woken["history"], expected)

    def test_sleeps_while_the_socket_stays_open(self):
        ws, ready = self.ws()
        self.ask(ws, "primera")
        manager.sleep_idle(time.monotonic() + service.sleep_seconds() + 1)
        self.assertIsNone(manager.awake(ready["conversation_id"]))
        self.ask(ws, "segunda")  # woken from the database
        self.assertEqual(self.seen[-1]["history"], ["primera", "respuesta 1", "segunda"])

    def test_sleep_time_is_a_setting(self):
        with mock.patch.dict(os.environ, {"CHAT_CONVERSATION_SLEEP_MINUTES": "5"}):
            self.assertEqual(service.sleep_seconds(), 300)

    def test_limit_per_agent(self):
        with mock.patch.dict(os.environ, {"CHAT_MAX_CONVERSATIONS_PER_AGENT": "2"}):
            for question in ("una", "dos"):
                ws, _ = self.ws()
                self.ask(ws, question)
            ws, refused = self.ws()
            self.assertEqual(refused["code"], "conversation_limit")
            self.assertIn("2 conversaciones", refused["content"])
            self.assertEqual(sorted(c["title"] for c in refused["conversations"]), ["dos", "una"])
            # Another agent has its own limit
            _, ready = self.ws("/ws/chat/reports")
            self.assertEqual(ready["type"], "ready")
            # Deleting one makes room
            first = refused["conversations"][0]["id"]
            self.assertEqual(self.client.delete(f"/chat/conversations/{first}", headers=self.headers).status_code, 204)
            _, ready = self.ws()
            self.assertEqual(ready["type"], "ready")

    def test_expired_conversations_are_deleted_with_their_files(self):
        ws, ready = self.ws()
        upload = self.client.post("/chat/attachments", params={"filename": "nota.txt"}, content=b"hola mundo",
                                  headers=self.headers).json()
        self.ask(ws, "resume", attachments=[upload["id"]])
        self.assertEqual(len(self.rbac.bucket.objects), 1)
        with mock.patch.dict(os.environ, {"CHAT_CONVERSATION_DELETE_HOURS": "48"}):
            self.rows()[0]["last_used_at"] = (datetime.now(timezone.utc) - timedelta(hours=49)).isoformat()
            self.assertEqual(asyncio.run(manager.delete_expired()), 1)
        self.assertEqual((self.rows(), self.rbac.bucket.objects), ([], {}))
        _, refused = self.ws(conversation_id=ready["conversation_id"])
        self.assertEqual(refused["code"], "conversation_not_found")

    def test_delete_closes_its_socket(self):
        ws, ready = self.ws()
        self.ask(ws, "hola")
        r = self.client.delete(f"/chat/conversations/{ready['conversation_id']}", headers=self.headers)
        self.assertEqual(r.status_code, 204)
        self.assertEqual(json.loads(ws.receive_text())["code"], "conversation_deleted")
        self.assertEqual(self.rows(), [])
        self.assertEqual(self.client.delete(f"/chat/conversations/{ready['conversation_id']}",
                                            headers=self.headers).status_code, 404)

    def test_a_second_window_takes_the_conversation_over(self):
        first, ready = self.ws()
        self.ask(first, "hola")
        second, again = self.ws(conversation_id=ready["conversation_id"])
        self.assertEqual(again["type"], "ready")
        self.assertEqual(json.loads(first.receive_text())["code"], "conversation_taken_over")
        self.assertEqual(self.ask(second, "sigo aquí")["type"], "answer")

    def test_only_the_owner_reconnects(self):
        ws, ready = self.ws()
        self.ask(ws, "hola")
        other = security.create_access_token(self.rbac.claims("Marketing"))
        _, refused = self.ws(conversation_id=ready["conversation_id"], token=other)
        self.assertEqual(refused["code"], "conversation_not_found")
        _, refused = self.ws("/ws/chat/reports", conversation_id=ready["conversation_id"])  # another agent
        self.assertEqual(refused["code"], "conversation_not_found")
        _, refused = self.ws(conversation_id="not-a-uuid")
        self.assertEqual(refused["code"], "conversation_not_found")

    def test_without_the_key_nothing_is_saved(self):
        with mock.patch.dict(os.environ, {"CAPABILITY_SECRET_KEY": ""}):
            ws, ready = self.ws()
            self.ask(ws, "hola")
            self.assertEqual(self.rows(), [])
            ws.close()
            time.sleep(0.05)
            self.assertIsNone(manager.awake(ready["conversation_id"]))
            _, refused = self.ws(conversation_id=ready["conversation_id"])
            self.assertEqual(refused["code"], "conversation_not_found")


class AttachmentTest(ConversationCase):
    def upload(self, text=b"el plazo es de 30 dias"):
        return self.client.post("/chat/attachments", params={"filename": "nota.txt"}, content=text,
                                headers=self.headers).json()

    def test_attachments_stay_with_the_conversation_across_sleep(self):
        ws, ready = self.ws()
        upload = self.upload()
        self.ask(ws, "resume", attachments=[upload["id"]])
        key = f"{self.claims['user_id']}/{ready['conversation_id']}/{upload['id']}"
        self.assertIn(key, self.rbac.bucket.objects)
        self.assertNotIn(b"plazo", self.rbac.bucket.objects[key])  # encrypted
        ws.close()
        time.sleep(0.05)
        manager.sleep_idle(time.monotonic() + service.sleep_seconds() + 1)
        self.assertIsNone(attachment_store.get(self.claims["user_id"], upload["id"]))  # left memory
        ws, again = self.ws(conversation_id=ready["conversation_id"])
        self.assertEqual([a["filename"] for a in again["attachments"]], ["nota.txt"])
        answer = self.ask(ws, "¿y el plazo?")
        self.assertEqual(self.seen[-1]["attachments"], [["el plazo es de 30 dias"]])
        self.assertEqual([a["id"] for a in answer["attachments"]], [upload["id"]])

    def test_removing_an_attachment_takes_it_out_of_the_conversation(self):
        ws, ready = self.ws()
        upload = self.upload()
        self.ask(ws, "resume", attachments=[upload["id"]])
        self.assertEqual(self.client.delete(f"/chat/attachments/{upload['id']}", headers=self.headers).status_code, 204)
        self.assertEqual(self.rbac.bucket.objects, {})
        self.assertEqual(self.rows()[0]["attachment_ids"], [])
        self.ask(ws, "¿y ahora?")
        self.assertEqual(self.seen[-1]["attachments"], [])

    def test_an_unsaved_conversation_leaves_no_files(self):
        ws, _ = self.ws()
        upload = self.upload()
        with mock.patch.object(service, "save", side_effect=RuntimeError("db down")):
            self.ask(ws, "resume", attachments=[upload["id"]])
        ws.close()
        time.sleep(0.05)
        self.assertEqual(self.rbac.bucket.objects, {})


class ReconnectCheckTest(ConversationCase):
    def report_conversation(self):
        self.script = [plan_reply(), response(None, tool_calls=[tool_call()]), response("Listo"), draft()]
        ws, ready = self.ws("/ws/chat/reports")
        self.assertEqual(self.ask(ws, "Gasto del mes pasado")["type"], "answer")
        ws.close()
        time.sleep(0.05)
        return ready["conversation_id"]

    def test_records_model_and_capability_versions(self):
        conversation_id = self.report_conversation()
        requirements = next(r for r in self.rows() if r["id"] == conversation_id)["requirements"]
        self.assertEqual(requirements["models"], [MODEL])
        self.assertEqual(requirements["capabilities"], {"demo_ads": 1})

    def test_a_new_capability_version_is_allowed_with_a_warning(self):
        conversation_id = self.report_conversation()
        cap = next(c for c in registry.list_capabilities() if c["key"] == "demo_ads")
        registry.update_capability(cap, {}, "t", new_version=True)
        _, ready = self.ws("/ws/chat/reports", conversation_id=conversation_id)
        self.assertEqual(ready["type"], "ready")
        self.assertIn("v1 → v2", ready["warnings"][0])
        _, again = self.ws("/ws/chat/reports", conversation_id=conversation_id)
        self.assertEqual(again["warnings"], [])  # the new version is now the conversation's

    def test_refused_without_the_capability_or_the_model(self):
        conversation_id = self.report_conversation()
        cap = next(c for c in registry.list_capabilities() if c["key"] == "demo_ads")
        registry.update_capability(cap, {"enabled": False}, "t")
        _, refused = self.ws("/ws/chat/reports", conversation_id=conversation_id)
        self.assertEqual(refused["code"], "conversation_unavailable")
        self.assertIn("Anuncios demo", refused["content"])
        registry.update_capability(cap, {"enabled": True}, "t")

        from providers import registry as model_registry

        model_registry.update_model(self.model_row("vendor/fast"), {"enabled": False}, "t")
        _, refused = self.ws("/ws/chat/reports", conversation_id=conversation_id)
        self.assertEqual(refused["code"], "conversation_unavailable")
        self.assertIn(MODEL, refused["content"])

    def test_refused_without_the_attachment_feature(self):
        ws, ready = self.ws()
        upload = self.client.post("/chat/attachments", params={"filename": "nota.txt"}, content=b"hola",
                                  headers=self.headers).json()
        self.ask(ws, "resume", attachments=[upload["id"]])
        ws.close()
        time.sleep(0.05)
        denied = self.rbac.claims("Marketing", rules=[rule("feature", "chat_attachments", effect="deny")])
        row = self.rows()[0]
        row["user_id"] = denied["user_id"]  # the same conversation, for a user without the feature
        manager.clear()
        _, refused = self.ws(conversation_id=ready["conversation_id"], token=security.create_access_token(denied))
        self.assertEqual(refused["code"], "conversation_unavailable")
        self.assertIn("adjuntar archivos", refused["content"])


class GraphRestoreTest(unittest.TestCase):
    def test_report_state_extras_survive_a_sleep(self):
        self.assertEqual(manager.LAST_NODE["reports"], "answer")
        self.assertIn("answer", report_graph.app_reports_graph.nodes)
        self.assertEqual(manager.EXTRA_KEYS["reports"], ("history_data_class",))


if __name__ == "__main__":
    unittest.main()
