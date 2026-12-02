"""Tool outputs of report runs, kept in the API's memory under a result_id.

The model sees a preview of each output and its result_id; the report generator (WP11) reads the whole
output by id, so a big table goes into the file without passing through the model. Results belong to one
user, expire after RESULT_TTL_SECONDS and are never written to disk or the database (they can hold member
data). Per process: a result is only found by the worker that ran the tool (the same conversation).
"""
import itertools
import threading
import time
from dataclasses import dataclass, field

RESULT_TTL_SECONDS = 3600
MAX_RESULTS_PER_USER = 100


@dataclass(frozen=True)
class Result:
    id: str
    user_id: str
    capability_key: str
    capability_name: str
    operation: str
    args: dict  # as written to the audit log (private arguments hidden)
    data_class: str
    text: str  # the whole output, unwrapped
    truncated: bool  # the model's preview was cut
    period: tuple[str, str] | None = None  # (since, until) of the call's `period` argument, resolved
    created: float = field(default_factory=time.monotonic)


_lock = threading.Lock()
_results: dict[str, Result] = {}
_ids = itertools.count(1)


def _expired(result: Result, now: float) -> bool:
    return now - result.created > RESULT_TTL_SECONDS


def _sweep(now: float) -> None:
    for key in [k for k, r in _results.items() if _expired(r, now)]:
        del _results[key]


def put(user_id: str, capability_key: str, capability_name: str, operation: str, args: dict, data_class: str,
        text: str, truncated: bool, period: tuple[str, str] | None = None) -> Result:
    now = time.monotonic()
    with _lock:
        _sweep(now)
        mine = sorted((r for r in _results.values() if r.user_id == user_id), key=lambda r: r.created)
        for old in mine[: max(0, len(mine) - MAX_RESULTS_PER_USER + 1)]:
            del _results[old.id]
        result = Result(f"r{next(_ids)}", user_id, capability_key, capability_name, operation, args, data_class,
                        text, truncated, period, now)
        _results[result.id] = result
    return result


def get(user_id: str, result_id: str) -> Result | None:
    """The result if it is this user's and still kept."""
    with _lock:
        result = _results.get(result_id)
        if result is None or result.user_id != user_id or _expired(result, time.monotonic()):
            return None
        return result


def clear() -> None:
    with _lock:
        _results.clear()
