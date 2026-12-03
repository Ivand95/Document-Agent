"""Per-user limits of the report agent, set per role in the constraints of the `use` permission on the
agent (resource type `agent`, id `reports`): {"reports_per_hour": 20, "max_tool_calls": 12}. With several
permissions the merged constraints apply. Row limits are per capability (constraint `max_rows` on the
capability's permission, applied by the gateway).

Requests are counted in this process's memory (a sliding hour): with several workers each one counts its own.
"""
import threading
import time
from collections import defaultdict, deque

from rbac.model import Access

DEFAULT_REPORTS_PER_HOUR = 30
DEFAULT_MAX_TOOL_CALLS = 12
HARD_MAX_TOOL_CALLS = 40
WINDOW_SECONDS = 3600

_lock = threading.Lock()
_requests: dict[str, deque] = defaultdict(deque)


def _int(value, default: int, ceiling: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        return default
    value = int(value)
    return min(value, ceiling) if ceiling else value


def for_user(access: Access) -> dict:
    constraints = access.check("use", "agent", "reports").constraints
    return {
        "reports_per_hour": _int(constraints.get("reports_per_hour"), DEFAULT_REPORTS_PER_HOUR),
        "max_tool_calls": _int(constraints.get("max_tool_calls"), DEFAULT_MAX_TOOL_CALLS, HARD_MAX_TOOL_CALLS),
    }


def take_request(user_id: str, per_hour: int) -> bool:
    """Counts one request; False (and not counted) when the user already made `per_hour` in the last hour."""
    now = time.monotonic()
    with _lock:
        seen = _requests[user_id]
        while seen and now - seen[0] > WINDOW_SECONDS:
            seen.popleft()
        if len(seen) >= per_hour:
            return False
        seen.append(now)
        return True


def reset() -> None:
    with _lock:
        _requests.clear()
