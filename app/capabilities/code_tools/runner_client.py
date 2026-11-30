"""Calls the tool-runner service (TOOL_RUNNER_URL, authenticated with TOOL_RUNNER_TOKEN)."""
import os
from dataclasses import dataclass

import httpx

from capabilities.gateway import CapabilityError

URL_ENV, TOKEN_ENV = "TOOL_RUNNER_URL", "TOOL_RUNNER_TOKEN"
UNAVAILABLE = "El ejecutor de herramientas de código no está disponible."


@dataclass(frozen=True)
class RunResult:
    ok: bool
    output: object
    error: dict | None
    logs: str
    llm_calls: int
    duration_ms: int


def configured() -> bool:
    return bool(os.getenv(URL_ENV)) and len(os.getenv(TOKEN_ENV, "")) >= 32


async def post(job: dict, timeout: float) -> dict:
    """POST /run. Separate so tests can run the runner in process."""
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.post(os.environ[URL_ENV].rstrip("/") + "/run", json=job,
                                     headers={"Authorization": f"Bearer {os.environ[TOKEN_ENV]}"})
    if response.status_code == 503:
        raise CapabilityError("rate_limited", "runner busy", message="El ejecutor está ocupado. Intenta en un momento.")
    if response.status_code != 200:
        raise CapabilityError("failed", f"runner answered {response.status_code}", message=UNAVAILABLE)
    return response.json()


async def run(files: dict, args: dict, *, timeout_seconds: int, memory_mb: int, llm: dict | None,
              max_output_bytes: int = 1_000_000) -> RunResult:
    if not configured():
        raise CapabilityError("not_available", f"{URL_ENV}/{TOKEN_ENV} not set", message=UNAVAILABLE)
    job = {"files": files, "args": args, "timeout_seconds": timeout_seconds, "memory_mb": memory_mb,
           "max_output_bytes": max_output_bytes, "llm": llm}
    try:
        answer = await post(job, timeout_seconds + 30)
    except CapabilityError:
        raise
    except Exception as e:
        raise CapabilityError("failed", f"runner: {type(e).__name__}", message=UNAVAILABLE) from None
    return RunResult(bool(answer.get("ok")), answer.get("output"), answer.get("error"), answer.get("logs") or "",
                     int(answer.get("llm_calls") or 0), int(answer.get("duration_ms") or 0))
