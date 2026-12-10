"""Reasoning effort: levels admins allow per model, the conversation's choice, what the gateway sends."""
import asyncio
import json
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402
from conversations import manager, service  # noqa: E402
from core import llm  # noqa: E402
from providers import agent_models, effort, gateway, registry  # noqa: E402
from test_conversations import ConversationCase, documents_graph  # noqa: E402
from test_models import ModelsCase, response  # noqa: E402


class RulesTest(unittest.TestCase):
    def test_default_is_the_lowest_level(self):
        self.assertEqual(effort.effective(("medium", "low", "high"), False, None), "low")

    def test_a_level_the_model_lacks_falls_to_the_nearest_below(self):
        levels = ("low", "high")
        self.assertEqual(effort.effective(levels, False, "high"), "high")
        self.assertEqual(effort.effective(levels, False, "medium"), "low")
        self.assertEqual(effort.effective(levels, False, "xhigh"), "high")
        self.assertEqual(effort.effective(levels, False, "minimal"), "low")  # all above it: the lowest

    def test_auto_only_where_allowed(self):
        self.assertIsNone(effort.effective(("low", "high"), True, "auto"))
        self.assertEqual(effort.effective(("low", "high"), False, "auto"), "low")

    def test_a_model_without_levels_takes_none(self):
        for choice in (None, "auto", "high"):
            self.assertIsNone(effort.effective((), True, choice))

    def test_options_and_validation(self):
        self.assertEqual(effort.options(["high", "low", "low"], True), ["low", "high", "auto"])
        self.assertEqual(effort.options([], True), [])  # auto alone is nothing to choose
        self.assertEqual(effort.validate_levels(["xhigh", "none"]), ["none", "xhigh"])
        with self.assertRaises(ValueError):
            effort.validate_levels(["turbo"])
        with self.assertRaises(ValueError):
            effort.validate_choice("turbo")
        self.assertIsNone(effort.validate_choice(None))

    def test_request_arguments_per_provider(self):
        self.assertEqual(effort.request_kwargs("openai", "high"), {"reasoning_effort": "high"})
        self.assertEqual(effort.request_kwargs("openrouter", "low"), {"extra_body": {"reasoning": {"effort": "low"}}})
        self.assertEqual(effort.request_kwargs("openai", None), {})

    def test_the_context_is_restored(self):
        with effort.effort_context("high"):
            self.assertEqual(effort.current(), "high")
        self.assertIsNone(effort.current())


class GatewayEffortTest(ModelsCase):
    def setUp(self):
        super().setUp()
        registry.update_model(self.model, {"reasoning_efforts": ["high", "low", "medium"]}, "test")

    def sent(self, choice=None, **kwargs):
        access, _ = self.user()
        with mock.patch.object(llm, "client") as client, effort.effort_context(choice):
            client.return_value.chat.completions.create.return_value = response()
            result = asyncio.run(gateway.chat(access, "openrouter:vendor/fast", [{"role": "user", "content": "hola"}],
                                              "internal", **kwargs))
        return client.return_value.chat.completions.create.call_args.kwargs, result

    def test_openrouter_gets_the_level_beside_its_routing(self):
        kwargs, result = self.sent("high", agent_key="documents")
        self.assertEqual(kwargs["extra_body"], {"provider": {"data_collection": "deny"}, "reasoning": {"effort": "high"}})
        self.assertNotIn("reasoning_effort", kwargs)
        self.assertEqual(result.effort, "high")

    def test_no_choice_is_the_lowest(self):
        kwargs, _ = self.sent()
        self.assertEqual(kwargs["extra_body"]["reasoning"], {"effort": "low"})

    def test_capabilities_never_take_the_conversation_effort(self):
        kwargs, result = self.sent("high", capability_key="summarize")
        self.assertNotIn("reasoning", kwargs["extra_body"])
        self.assertIsNone(result.effort)

    def test_auto(self):
        kwargs, _ = self.sent("auto")
        self.assertEqual(kwargs["extra_body"]["reasoning"], {"effort": "low"})  # auto not allowed yet
        registry.update_model(self.model, {"reasoning_auto": True}, "test")
        kwargs, result = self.sent("auto")
        self.assertNotIn("reasoning", kwargs["extra_body"])
        self.assertIsNone(result.effort)

    def test_openai_gets_reasoning_effort(self):
        openai = registry.get_provider("openai")
        row = registry.add_model(openai, "o-test", "", 1, 2, True, True, None, "test")
        registry.update_model(row, {"enabled": True, "reasoning_efforts": ["minimal", "medium"]}, "test")
        access, _ = self.user(allow=("openai:o-test",))
        with mock.patch.object(llm, "client") as client, effort.effort_context("high"):
            client.return_value.chat.completions.create.return_value = response()
            asyncio.run(gateway.chat(access, "openai:o-test", [{"role": "user", "content": "hola"}], "internal"))
        kwargs = client.return_value.chat.completions.create.call_args.kwargs
        self.assertEqual(kwargs["reasoning_effort"], "medium")
        self.assertNotIn("extra_body", kwargs)

    def test_my_models_lists_the_options(self):
        registry.update_model(self.model, {"reasoning_auto": True}, "test")
        access, _ = self.user()
        listed = {m["model"]: m for m in agent_models.available(access, "documents")}
        self.assertEqual(listed["openrouter:vendor/fast"]["efforts"], ["low", "medium", "high", "auto"])


class AdminEffortTest(ModelsCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(main.app)
        self.admin = self.rbac.headers("Tecnología")
        self.path = f"/admin/models/{self.model['id']}"

    def test_admins_set_the_levels_and_auto(self):
        r = self.client.patch(self.path, json={"reasoning_efforts": ["high", "low", "high"], "reasoning_auto": True},
                              headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["reasoning_efforts"], r.json()["reasoning_auto"]), (["low", "high"], True))
        model = registry.snapshot().models["openrouter:vendor/fast"]
        self.assertEqual((model.efforts, model.effort_auto), (("low", "high"), True))
        r = self.client.patch(self.path, json={"reasoning_efforts": []}, headers=self.admin)  # takes none again
        self.assertEqual(r.json()["reasoning_efforts"], [])

    def test_unknown_levels_are_refused(self):
        r = self.client.patch(self.path, json={"reasoning_efforts": ["turbo"]}, headers=self.admin)
        self.assertEqual(r.status_code, 422)


class EffortGraph:
    """The documents test graph (real checkpointer), also noting the effort each run sees."""

    def __init__(self, seen: list):
        self.graph, self.seen = documents_graph([]), seen
        self.checkpointer = self.graph.checkpointer

    async def ainvoke(self, inputs, config=None):
        self.seen.append(effort.current())
        return await self.graph.ainvoke(inputs, config=config)

    def __getattr__(self, name):
        return getattr(self.graph, name)


class ConversationEffortTest(ConversationCase):
    def setUp(self):
        super().setUp()
        self.efforts = []
        patcher = mock.patch("api.chat.get_app_graph", return_value=EffortGraph(self.efforts))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_chosen_per_conversation_and_kept_with_it(self):
        ws, ready = self.ws()
        self.assertIsNone(ready["effort"])
        self.ask(ws, "primera")
        ws.send_text(json.dumps({"type": "effort", "effort": "high"}))
        self.assertEqual(json.loads(ws.receive_text()), {"type": "effort", "effort": "high"})
        self.ask(ws, "segunda")
        self.ask(ws, "tercera", effort="auto")
        self.assertEqual(self.efforts, [None, "high", "auto"])
        ws.close()
        time.sleep(0.05)
        manager.sleep_idle(time.monotonic() + service.sleep_seconds() + 1)  # back from the database
        ws, again = self.ws(conversation_id=ready["conversation_id"])
        self.assertEqual(again["effort"], "auto")
        self.ask(ws, "cuarta")
        self.assertEqual(self.efforts[-1], "auto")
        _, other = self.ws()  # a new conversation starts with no choice
        self.assertIsNone(other["effort"])

    def test_unknown_effort_is_refused(self):
        ws, _ = self.ws()
        ws.send_text(json.dumps({"type": "effort", "effort": "turbo"}))
        self.assertEqual(json.loads(ws.receive_text())["type"], "error")
        self.assertEqual(self.ask(ws, "hola", effort="turbo")["type"], "error")
        self.assertEqual(self.efforts, [])
        self.assertEqual(self.ask(ws, "hola", effort=None)["type"], "answer")
        self.assertEqual(self.efforts, [None])

    def test_post_chat_takes_an_effort(self):
        r = self.client.post("/chat", json={"message": "hola", "effort": "medium"}, headers=self.headers)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.efforts, ["medium"])
        r = self.client.post("/chat", json={"message": "hola", "effort": "turbo"}, headers=self.headers)
        self.assertEqual(r.status_code, 422)


if __name__ == "__main__":
    unittest.main()
