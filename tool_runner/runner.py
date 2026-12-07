"""tool-runner: runs admin-written code tools for the app, in its own container (WP4b).

It holds no app secrets and has no route to Supabase or the company databases (see docker-compose.yml):
only the app can reach it, and it can only reach the app. Standard library only; the libraries tools may
import are whatever this image installs (requirements.txt, a vetted list).

POST /run (Authorization: Bearer $TOOL_RUNNER_TOKEN), JSON:
  {"files": {"handler.py": "...", ...}, "args": {...}, "timeout_seconds": n, "memory_mb": n,
   "max_output_bytes": n,
   "llm": null | {"callback_url": "...", "token": "<per-run token>", "max_calls": n} | {"stub": ["...", ...]}}
-> {"ok": bool, "output": ..., "error": null | {"type", "message", "where"}, "logs": "...", "llm_calls": n,
    "duration_ms": n}

Each run: a fresh 0700 directory, `python -I harness.py` as a child with a minimal environment, its own
process group, CPU/memory/file/process limits and a wall-clock timeout. The child never sees the per-run
token: its ctx.llm requests come back to this process, which forwards them to the app (or answers from
the test's stub).

Children run as the same user as this process, so (WP16):
- the run directories are inside RUNS_DIR, which can be entered but not listed: a tool can't find another
  run's directory (their names are random). In the container RUNS_DIR is a tmpfs owned by root, mode 1733
  (docker-compose.yml), so a tool can't change that either; elsewhere it is made 0311 (weaker: the same
  user could chmod it back);
- on Linux this process is marked not dumpable at start-up, so a child can't read its environment
  (TOOL_RUNNER_TOKEN) or memory (the per-run tokens) through /proc;
- on Linux a child may have at most RUN_MAX_PROCESSES processes of this user at once (RLIMIT_NPROC): a
  fork bomb stops there (and docker-compose's pids_limit holds the whole container).
"""
import hmac
import json
import os
import resource
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HARNESS = os.path.join(os.path.dirname(os.path.realpath(__file__)), "harness.py")
MAX_REQUEST_BYTES = 6 * 1024 * 1024
MAX_FILES = 50
MAX_TIMEOUT = 120
MAX_MEMORY_MB = 1024
DEFAULT_MAX_OUTPUT = 1_000_000
MAX_FILE_WRITE_BYTES = 10 * 1024 * 1024
LLM_TIMEOUT = 90
RUN_MAX_PROCESSES = int(os.getenv("RUN_MAX_PROCESSES", "64"))
RUNS_DIR = os.getenv("RUNS_DIR") or os.path.join(tempfile.gettempdir(), "tool-runs")
_slots = threading.BoundedSemaphore(int(os.getenv("RUNNER_MAX_CONCURRENT", "4")))


class Refused(Exception):
    pass


def _limits(cpu_seconds, memory_bytes):
    limits = ((resource.RLIMIT_CPU, cpu_seconds), (resource.RLIMIT_AS, memory_bytes),
              (resource.RLIMIT_FSIZE, MAX_FILE_WRITE_BYTES), (resource.RLIMIT_CORE, 0),
              (resource.RLIMIT_NOFILE, 64))
    if sys.platform.startswith("linux"):  # elsewhere RLIMIT_NPROC counts every process of the user
        limits += ((resource.RLIMIT_NPROC, RUN_MAX_PROCESSES),)

    def apply():
        for kind, value in limits:
            try:
                _, hard = resource.getrlimit(kind)
                value = value if hard == resource.RLIM_INFINITY else min(value, hard)
                resource.setrlimit(kind, (value, value))
            except (ValueError, OSError):
                pass

    return apply


def _write_package(files, package):
    if not isinstance(files, dict) or not files or len(files) > MAX_FILES or "handler.py" not in files:
        raise Refused("files must hold handler.py and at most 50 files")
    for name, text in files.items():
        parts = name.split("/")
        if (not isinstance(text, str) or name.startswith("/") or any(p in ("", ".", "..") for p in parts)
                or "\\" in name or "\x00" in name):
            raise Refused(f"bad file name: {name!r}")
        path = os.path.join(package, *parts)
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)


def _call_llm(llm, request, calls):
    if "stub" in llm:
        stub = llm["stub"]
        if calls >= len(stub):
            return {"error": "the test called ctx.llm more times than it has llm_responses"}
        return {"content": stub[calls]}
    if calls >= int(llm.get("max_calls") or 0):
        return {"error": "this tool reached its ctx.llm call limit"}
    body = json.dumps(request).encode()
    req = urllib.request.Request(llm["callback_url"], data=body, method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {llm['token']}"})
    try:
        with urllib.request.urlopen(req, timeout=LLM_TIMEOUT) as response:
            return json.loads(response.read(2_000_000))
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read(10_000)).get("detail")
        except Exception:
            detail = None
        return {"error": detail or f"the app refused the call ({e.code})"}
    except Exception as e:
        return {"error": f"could not reach the app ({type(e).__name__})"}


def execute(job: dict) -> dict:
    """Runs one job (see the module docstring). Raises Refused for a malformed job."""
    timeout = min(max(float(job.get("timeout_seconds") or 30), 1), MAX_TIMEOUT)
    memory = min(max(int(job.get("memory_mb") or 256), 64), MAX_MEMORY_MB)
    max_output = int(job.get("max_output_bytes") or DEFAULT_MAX_OUTPUT)
    llm = job.get("llm") or None
    started = time.monotonic()
    root = tempfile.mkdtemp(prefix="run-", dir=runs_dir())
    os.chmod(root, 0o700)
    try:
        package, work = os.path.join(root, "pkg"), os.path.join(root, "work")
        os.makedirs(package, mode=0o700)
        os.makedirs(work, mode=0o700)
        _write_package(job.get("files"), package)
        child = subprocess.Popen(
            [sys.executable, "-I", HARNESS, package], cwd=work, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, start_new_session=True, preexec_fn=_limits(int(timeout) + 1, memory << 20),
            env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": work, "TMPDIR": work},
        )
        result, calls, received = None, 0, 0
        try:
            child.stdin.write((json.dumps({"args": job.get("args") or {}}) + "\n").encode())
            child.stdin.flush()
            selector = selectors.DefaultSelector()
            selector.register(child.stdout, selectors.EVENT_READ)
            buffer = b""
            deadline = started + timeout
            while result is None:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not selector.select(remaining):
                    result = {"type": "error", "error_type": "Timeout", "message": f"more than {timeout:g}s"}
                    break
                chunk = os.read(child.stdout.fileno(), 65536)
                if not chunk:
                    break
                received += len(chunk)
                if received > max_output:
                    result = {"type": "error", "error_type": "OutputTooLarge", "message": f"over {max_output} bytes"}
                    break
                buffer += chunk
                while b"\n" in buffer and result is None:
                    line, buffer = buffer.split(b"\n", 1)
                    message = json.loads(line)
                    if message.get("type") == "llm":
                        answer = _call_llm(llm, message.get("request") or {}, calls) if llm else \
                            {"error": "this tool has no model (llm in tool.yaml)"}
                        calls += 1
                        child.stdin.write((json.dumps({"type": "llm_result", **answer}) + "\n").encode())
                        child.stdin.flush()
                    else:
                        result = message
        except (BrokenPipeError, json.JSONDecodeError):
            result = None
        finally:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            child.wait()
        if result is None:
            result = {"type": "error", "error_type": "Crashed", "message": f"exit code {child.returncode}"}
        ok = result.get("type") == "result"
        return {
            "ok": ok, "output": result.get("output") if ok else None,
            "error": None if ok else {"type": result.get("error_type"), "message": result.get("message"),
                                      "where": result.get("where")},
            "logs": (result.get("logs") or "")[:20_000], "llm_calls": calls,
            "duration_ms": int((time.monotonic() - started) * 1000),
        }
    finally:
        shutil.rmtree(root, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "tool-runner"

    def _reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._reply(200, {"status": "ok"}) if self.path == "/health" else self._reply(404, {})

    def do_POST(self):
        expected = os.environ["TOOL_RUNNER_TOKEN"]
        given = self.headers.get("Authorization", "").removeprefix("Bearer ")
        if self.path != "/run":
            return self._reply(404, {})
        if not hmac.compare_digest(given.encode(), expected.encode()):
            return self._reply(401, {"error": "unauthorized"})
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_REQUEST_BYTES:
            return self._reply(413, {"error": "too large"})
        if not _slots.acquire(blocking=False):
            return self._reply(503, {"error": "busy"})
        try:
            return self._reply(200, execute(json.loads(self.rfile.read(size))))
        except (Refused, ValueError, TypeError) as e:
            return self._reply(400, {"error": str(e)[:300]})
        finally:
            _slots.release()

    def log_message(self, fmt, *args):  # no request bodies or arguments in the logs
        sys.stderr.write("tool-runner: %s %s\n" % (self.command, self.path))


def runs_dir() -> str:
    """RUNS_DIR: entered, never listed. Ours (outside the container): made 0311. Root's (the container's
    tmpfs, 1733): left as it is."""
    os.makedirs(RUNS_DIR, mode=0o311, exist_ok=True)
    if os.stat(RUNS_DIR).st_uid == os.geteuid():
        os.chmod(RUNS_DIR, 0o311)
    return RUNS_DIR


def not_dumpable() -> bool:
    """Linux: /proc/<pid>/environ and /proc/<pid>/mem of this process become unreadable to its children."""
    if not sys.platform.startswith("linux"):
        return False
    import ctypes

    libc = ctypes.CDLL(None, use_errno=True)
    return libc.prctl(4, 0, 0, 0, 0) == 0  # PR_SET_DUMPABLE, 0


def main():
    if sys.platform.startswith("linux") and not not_dumpable():
        sys.exit("could not mark the tool-runner process as not dumpable")
    if len(os.getenv("TOOL_RUNNER_TOKEN", "")) < 32:
        sys.exit("TOOL_RUNNER_TOKEN must be set (32+ characters, the same in the app)")
    if os.geteuid() == 0:
        sys.exit("tool-runner must not run as root")
    port = int(os.getenv("PORT", "8080"))
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
