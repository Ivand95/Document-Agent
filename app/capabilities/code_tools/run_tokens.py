"""Short-lived tokens that let one code tool run call ctx.llm back through the app.

A token names the run, the user the tool runs for, the capability and version, the model, the data class
and how many calls it may make. It is signed with a key derived from JWT_SECRET_KEY for this purpose only
and carries its own audience, so it is never accepted as a session token (and a session token is never
accepted here). Calls are counted in this process.
"""
import hashlib
import threading
import time
import uuid

from jose import JWTError, jwt

from core.security import jwt_secret

AUDIENCE = "code-tool-run"
ALGORITHM = "HS256"
_lock = threading.Lock()
_calls: dict[str, tuple[int, float]] = {}  # run id -> (calls made, expiry)


def _key() -> str:
    return hashlib.sha256(f"{jwt_secret()}:{AUDIENCE}".encode()).hexdigest()


def issue(user_id: str, capability_key: str, version_id: str, model: str, data_class: str, max_calls: int,
          max_tokens: int, seconds: int) -> str:
    now = int(time.time())
    claims = {"aud": AUDIENCE, "jti": uuid.uuid4().hex, "iat": now, "exp": now + seconds, "sub": user_id,
              "cap": capability_key, "ver": version_id, "model": model, "dc": data_class, "max": max_calls,
              "mt": max_tokens}
    return jwt.encode(claims, _key(), algorithm=ALGORITHM)


def verify(token: str) -> dict:
    """The claims, or JWTError."""
    return jwt.decode(token, _key(), algorithms=[ALGORITHM], audience=AUDIENCE,
                      options={"require_aud": True, "require_exp": True, "require_jti": True})


def count_call(claims: dict) -> bool:
    """Counts one call; False when the run has used all of its calls."""
    now = time.time()
    with _lock:
        for run in [r for r, (_, exp) in _calls.items() if exp < now]:
            del _calls[run]
        made, _ = _calls.get(claims["jti"], (0, claims["exp"]))
        if made >= int(claims["max"]):
            return False
        _calls[claims["jti"]] = (made + 1, claims["exp"])
        return True


__all__ = ["issue", "verify", "count_call", "JWTError"]
