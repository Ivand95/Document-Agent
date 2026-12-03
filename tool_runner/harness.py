"""Runs inside the child process: imports handler.py from the package directory and calls run(args, ctx).

Started as `python -I harness.py <package dir>` by runner.py. Protocol, one JSON object per line:
  stdin  -> {"args": {...}}                       (first line)
  stdout <- {"type": "llm", "request": {...}}     (ctx.llm asks the runner, which asks the app)
  stdin  -> {"type": "llm_result", "content": ..., "error": ...}
  stdout <- {"type": "result", "output": ..., "logs": "..."} or {"type": "error", ...}
What the handler prints goes to `logs` (capped), never onto the protocol channel.
"""
import io
import json
import os
import sys
import traceback

MAX_LOG_CHARS = 20_000


class _Logs(io.StringIO):
    def write(self, text):
        if self.tell() < MAX_LOG_CHARS:
            return super().write(text[: MAX_LOG_CHARS - self.tell()])
        return len(text)


class LLMError(Exception):
    """ctx.llm was refused or failed (no permission, budget, data class, model down...)."""


class Context:
    def __init__(self, channel, requests):
        self._channel, self._requests = channel, requests

    def llm(self, prompt, *, json_schema=None, max_tokens=None):
        """Asks the tool's model (set in tool.yaml). `prompt`: text, or a list of {"role", "content"}.
        Returns text, or the parsed object when json_schema is given. Raises LLMError."""
        messages = [{"role": "user", "content": prompt}] if isinstance(prompt, str) else prompt
        _send(self._channel, {"type": "llm", "request": {"messages": messages, "json_schema": json_schema,
                                                          "max_tokens": max_tokens}})
        line = self._requests.readline()
        if not line:
            raise LLMError("no answer from the runner")
        answer = json.loads(line)
        if answer.get("error"):
            raise LLMError(answer["error"])
        return answer.get("content")


def _send(channel, message):
    channel.write(json.dumps(message, ensure_ascii=False, default=str) + "\n")
    channel.flush()


def main():
    package = os.path.realpath(sys.argv[1])
    channel = os.fdopen(os.dup(1), "w", encoding="utf-8")
    requests = sys.stdin
    logs = _Logs()
    sys.stdout = sys.stderr = logs
    try:
        args = json.loads(requests.readline())["args"]
        sys.path.insert(0, package)
        import handler  # noqa: E402  (the uploaded code)

        output = handler.run(args, Context(channel, requests))
        json.dumps(output)  # must be JSON
        _send(channel, {"type": "result", "output": output, "logs": logs.getvalue()})
    except BaseException as error:  # noqa: B902 - report everything, including SystemExit
        tb = traceback.extract_tb(error.__traceback__)
        where = next((f"{os.path.basename(f.filename)}:{f.lineno}" for f in reversed(tb)
                      if os.path.realpath(f.filename).startswith(package)), None)
        _send(channel, {"type": "error", "error_type": type(error).__name__, "message": str(error)[:500],
                        "where": where, "logs": logs.getvalue()})


if __name__ == "__main__":
    main()
