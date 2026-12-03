"""A small read-only client for the HighLevel API (services.leadconnectorhq.com), used by the `gohighlevel` tool.

- GET for everything, plus POST to READ_POSTS only: HighLevel runs a few searches as POST (contacts search,
  social planner statistics and post list). Any other POST, and every other method, is refused here, before
  anything is sent.
- The token goes in the Authorization header; paths are built by the caller from validated ids only.
- Rate limits (HighLevel: 100 requests / 10 s burst, 200,000 / day, per location or company): a 429 caused by
  the burst limit is waited out once; the daily limit is reported.
- Errors become GhlError with a kind the tool maps to a message; HighLevel's own error text is never passed
  on or logged (only the status).
"""
import logging
import re
import time

import httpx

log = logging.getLogger("capabilities")

BASE_URL = "https://services.leadconnectorhq.com"
DEFAULT_VERSION = "v3"
TIMEOUT_SECONDS = 25
RETRY_DELAY_SECONDS = 1.0
BURST_WAIT_SECONDS = 10.0  # HighLevel's burst window
MAX_BURST_WAIT_SECONDS = 12.0

# Searches HighLevel exposes as POST; they read and change nothing
READ_POSTS = (
    re.compile(r"^contacts/search$"),
    re.compile(r"^social-media-posting/statistics$"),
    re.compile(r"^social-media-posting/[A-Za-z0-9_-]{1,64}/posts/list$"),
)
SAFE_PATH = re.compile(r"^[A-Za-z0-9_\-/.]{1,300}$")


class GhlError(Exception):
    """kind: auth (token invalid/revoked), permission (token lacks the scope or the sub-account), not_found,
    rate (limited), bad_request, unavailable (HighLevel failed or didn't answer), refused (not a read)."""

    def __init__(self, kind: str, status=None):
        super().__init__(f"{kind} (http {status})")
        self.kind, self.status = kind, status


def client_factory(timeout: float) -> httpx.Client:
    """Replaced in tests with an httpx.MockTransport client."""
    return httpx.Client(timeout=timeout)


def _kind(status: int) -> str:
    if status == 401:
        return "auth"
    if status == 403:
        return "permission"
    if status == 404:
        return "not_found"
    if status == 429:
        return "rate"
    if status >= 500:
        return "unavailable"
    return "bad_request"


def _clean(params: dict | None) -> dict:
    out = {}
    for key, value in (params or {}).items():
        if value is None:
            continue
        if isinstance(value, bool):
            value = "true" if value else "false"
        elif isinstance(value, (list, tuple)):
            value = ",".join(str(v) for v in value)
        out[key] = str(value)
    return out


class Ghl:
    def __init__(self, token: str, version: str = DEFAULT_VERSION, timeout: float = TIMEOUT_SECONDS):
        if not token:
            raise GhlError("auth")
        self._headers = {"Authorization": f"Bearer {token}", "Version": version, "Accept": "application/json"}
        self._timeout = timeout

    def get(self, path: str, params: dict | None = None) -> dict:
        return self._send("GET", path, params=_clean(params))

    def search(self, path: str, body: dict, params: dict | None = None) -> dict:
        """POST to one of READ_POSTS."""
        path = path.strip("/")
        if not any(p.match(path) for p in READ_POSTS):
            raise GhlError("refused")
        return self._send("POST", path, params=_clean(params), json=body)

    def _send(self, method: str, path: str, **kwargs) -> dict:
        path = path.strip("/")
        if not SAFE_PATH.match(path) or ".." in path:
            raise GhlError("refused")
        url = f"{BASE_URL}/{path}"
        name = path.split("/")[0]
        retried = waited = False
        while True:
            try:
                with client_factory(self._timeout) as client:
                    response = client.request(method, url, headers=self._headers, **kwargs)
            except httpx.HTTPError as e:
                if not retried:
                    retried = True
                    time.sleep(RETRY_DELAY_SECONDS)
                    continue
                log.warning("HighLevel %s %s failed: %s", method, name, type(e).__name__)
                raise GhlError("unavailable") from None
            status = response.status_code
            if status < 400:
                try:
                    body = response.json()
                except ValueError:
                    body = {}
                return body if isinstance(body, dict) else {"data": body}
            kind = _kind(status)
            if kind == "rate" and not waited and response.headers.get("x-ratelimit-daily-remaining") != "0":
                waited = True
                wait = _seconds(response.headers.get("x-ratelimit-interval-milliseconds"), BURST_WAIT_SECONDS)
                time.sleep(min(wait, MAX_BURST_WAIT_SECONDS))
                continue
            if kind == "unavailable" and not retried:
                retried = True
                time.sleep(RETRY_DELAY_SECONDS)
                continue
            log.warning("HighLevel %s %s refused: %s http=%s", method, name, kind, status)
            raise GhlError(kind, status)


def _seconds(milliseconds, default: float) -> float:
    try:
        return max(0.0, float(milliseconds) / 1000)
    except (TypeError, ValueError):
        return default
