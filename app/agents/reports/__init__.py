"""The report agent (WP12): answers report requests with the tools the user may already call.

- graph.py: guard → plan → prepare → act → verify → render → answer (LangGraph).
- results.py: tool outputs kept server side under a result_id, so big tables never go through the model.
- limits.py: requests per hour and tool calls per request, per role (permission constraints).
- render.py: where the report generator (WP11) plugs in; until then reports are answered in the chat.
"""
