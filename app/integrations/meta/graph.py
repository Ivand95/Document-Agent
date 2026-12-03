"""A small, GET-only client for the Meta Marketing API (Graph API), used by the `meta_ads` tool.

- Only GET: the client has no other method, so nothing it does can change an ad account.
- The token goes in the Authorization header, never in the URL (URLs end up in logs). With the app secret
  in the connection, every request carries `appsecret_proof` (needed when the Meta app has "Require app
  secret" on).
- Paths are built by the caller from validated ids only.
- Errors become GraphError with a kind the tool maps to a message; Meta's own error text is never passed
  on (only its code and subcode are logged).
- Transport failures and Meta's temporary errors are retried once.
"""
import hashlib
import hmac
import json
import logging
import time

import httpx

log = logging.getLogger("capabilities")

GRAPH_URL = "https://graph.facebook.com"
DEFAULT_VERSION = "v26.0"
TIMEOUT_SECONDS = 25
MAX_PAGES = 20
RETRY_DELAY_SECONDS = 1.0

# Graph error codes: https://developers.facebook.com/docs/graph-api/guides/error-handling
_AUTH = {102, 190, 463, 467}
_RATE = {4, 17, 32, 341, 613} | set(range(80000, 80015))
_TRANSIENT = {1, 2}


class GraphError(Exception):
    """kind: auth (token invalid/expired), permission (no access to that object), rate (throttled),
    too_much (the query asks for too much data at once), bad_request, unavailable (Meta failed)."""

    def __init__(self, kind: str, code=None, subcode=None, status=None):
        super().__init__(f"{kind} (code {code}, subcode {subcode}, http {status})")
        self.kind, self.code, self.subcode, self.status = kind, code, subcode, status


def client_factory(timeout: float) -> httpx.Client:
    """Replaced in tests with an httpx.MockTransport client."""
    return httpx.Client(timeout=timeout)


def _kind(code, subcode, status) -> str:
    if code in _AUTH:
        return "auth"
    if code in _RATE:
        return "rate"
    if code == 10 or (isinstance(code, int) and 200 <= code <= 299) or (code == 100 and subcode == 33):
        return "permission"
    if code == 1 and subcode in (1487534, 1504018) or code == 100 and subcode == 1487534:
        return "too_much"
    if code in _TRANSIENT or (status or 0) >= 500:
        return "unavailable"
    return "bad_request"


class Graph:
    def __init__(self, token: str, app_secret: str | None = None, version: str = DEFAULT_VERSION,
                 timeout: float = TIMEOUT_SECONDS):
        if not token:
            raise GraphError("auth")
        self._token = token
        self._proof = hmac.new(app_secret.encode(), token.encode(), hashlib.sha256).hexdigest() if app_secret else None
        self._base = f"{GRAPH_URL}/{version}"
        self._timeout = timeout

    def _params(self, params: dict) -> dict:
        encoded = {k: json.dumps(v, separators=(",", ":")) if isinstance(v, (dict, list)) else str(v)
                   for k, v in params.items() if v is not None}
        if self._proof:
            encoded["appsecret_proof"] = self._proof
        return encoded

    def get(self, path: str, params: dict | None = None) -> dict:
        url = f"{self._base}/{path.lstrip('/')}"
        headers = {"Authorization": f"Bearer {self._token}", "Accept": "application/json"}
        for attempt in range(2):
            try:
                with client_factory(self._timeout) as client:
                    response = client.get(url, params=self._params(params or {}), headers=headers)
            except httpx.HTTPError as e:
                if attempt == 0:
                    time.sleep(RETRY_DELAY_SECONDS)
                    continue
                log.warning("Meta Graph GET %s failed: %s", path.split("/")[-1], type(e).__name__)
                raise GraphError("unavailable") from None
            try:
                body = response.json()
            except ValueError:
                body = {}
            if response.status_code < 400 and "error" not in body:
                return body
            error = body.get("error") or {}
            code, subcode = error.get("code"), error.get("error_subcode")
            kind = _kind(code, subcode, response.status_code)
            if kind == "unavailable" and attempt == 0:
                time.sleep(RETRY_DELAY_SECONDS)
                continue
            log.warning("Meta Graph GET %s refused: %s code=%s subcode=%s http=%s", path.split("/")[-1], kind,
                        code, subcode, response.status_code)
            raise GraphError(kind, code, subcode, response.status_code)
        raise GraphError("unavailable")  # not reached

    def paged(self, path: str, params: dict | None = None, limit: int = 500) -> tuple[list, bool]:
        """Rows of a list endpoint, following the `after` cursor (never the `next` URL) up to `limit`.
        Returns (rows, more_left)."""
        params = dict(params or {})
        params.setdefault("limit", min(limit, 500))
        rows: list = []
        for _ in range(MAX_PAGES):
            body = self.get(path, params)
            rows += body.get("data") or []
            after = ((body.get("paging") or {}).get("cursors") or {}).get("after")
            has_next = bool((body.get("paging") or {}).get("next"))
            if len(rows) >= limit:
                return rows[:limit], has_next or len(rows) > limit
            if not (after and has_next):
                return rows, False
            params["after"] = after
        return rows, True
