"""Read-only guard for HighLevel's hosted MCP server (LeadConnector, https://services.leadconnectorhq.com/mcp/), WP8.

The server signs in with OAuth (no tokens to paste) and exposes four generic tools: list_locations,
search_operations, describe_operation and execute_operation, which runs any of its 700+ operations,
writes included. Register it as an MCP capability with config {"url": ".../mcp/openai/v2/", "guard":
"gohighlevel"} and an OAuth connection. Then:
- discovery marks the four tools read-only (still disabled until an admin turns them on);
- list_locations, search_operations and describe_operation always pass (they only describe);
- execute_operation passes only when its operation id names a read (get/list/search/...) and has no word of
  a write, and its arguments don't ask for anything to be sent. Everything else is refused, whatever the
  model asks and whatever an admin enabled.

The argument that carries the operation id isn't documented: the guard looks for operation_id,
operationId, operation or id, and refuses a call where it finds none.
"""
import re

from capabilities import guards
from capabilities.gateway import CapabilityError

NAME = "gohighlevel"

DESCRIBE_TOOLS = frozenset({"list_locations", "search_operations", "describe_operation"})
EXECUTE_TOOL = "execute_operation"
OPERATION_KEYS = ("operation_id", "operationId", "operation", "id")

# The operation id is split into words (snake_case, kebab-case, dotted or camelCase): one of them must be a
# read verb, and none may be a write verb
READ_VERBS = frozenset({"get", "list", "search", "find", "fetch", "retrieve", "read", "count", "lookup",
                        "stats", "statistics"})
WRITE_VERBS = frozenset({
    "create", "update", "upsert", "delete", "remove", "add", "edit", "patch", "put", "post", "send", "cancel",
    "void", "charge", "refund", "pay", "book", "schedule", "publish", "archive", "unarchive", "restore", "merge",
    "import", "export", "upload", "assign", "unassign", "enable", "disable", "activate", "deactivate", "start",
    "stop", "trigger", "execute", "run", "mark", "set", "reset", "move", "duplicate", "clone", "transfer",
    "approve", "reject", "bulk", "sync", "connect", "disconnect", "install", "uninstall", "generate", "record",
    "toggle", "change", "replace", "submit", "verify", "validate", "redeem", "apply", "attach", "detach",
    "follow", "unfollow", "subscribe", "unsubscribe", "opt", "block", "unblock", "pause", "resume", "retry",
    "write", "save", "insert", "release", "token", "login", "impersonate",
})
_WORD = re.compile(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+")


def words(operation_id: str) -> list[str]:
    return [w.lower() for w in _WORD.findall(operation_id)]


def is_read_operation(operation_id) -> bool:
    if not isinstance(operation_id, str) or not 0 < len(operation_id) <= 200:
        return False
    parts = words(operation_id)
    return bool(READ_VERBS & set(parts)) and not WRITE_VERBS & set(parts)


def _operation_id(args: dict):
    for key in OPERATION_KEYS:
        if isinstance(args.get(key), str):
            return args[key]
    return None


def is_read_tool(name: str) -> bool:
    """Discovery: the describe tools and execute_operation (which this guard narrows to reads)."""
    return name in DESCRIBE_TOOLS or name == EXECUTE_TOOL


def guard(capability, op, args: dict) -> None:
    if op.operation in DESCRIBE_TOOLS:
        return
    if op.operation != EXECUTE_TOOL:
        raise CapabilityError("not_read_only", f"{capability.key}.{op.operation}: not a HighLevel read tool")
    operation_id = _operation_id(args or {})
    if not is_read_operation(operation_id):
        raise CapabilityError("not_read_only", f"{capability.key}: operation is not a read")
    method = str((args or {}).get("method") or "GET").upper()
    if method not in ("GET", "HEAD"):
        # A search HighLevel runs as POST is still a read; its id says so (e.g. searchContacts)
        if method != "POST" or not {"search", "statistics", "list"} & set(words(operation_id)):
            raise CapabilityError("not_read_only", f"{capability.key}: {method} is not a read")


guards.register(NAME, guard, classify=is_read_tool)
