"""GoHighLevel reporting (WP8): read-only customers, pipelines, conversations, campaigns and any other
allowlisted read, from the HighLevel API (integrations/ghl/client.py: GET, plus the few searches HighLevel
runs as POST).

Connections (auth type `token`), several at once:
- one per sub-account: secret {"token": <the sub-account's Private Integration Token>, "location_id": "..."};
- optionally one for the agency: secret {"token": <the agency's Private Integration Token>, "company_id":
  "..."}. It lists every sub-account (so the model knows which ones have no token yet) and the users.
HighLevel documents its contact, conversation and opportunity endpoints for sub-account tokens only, so
each sub-account whose data is wanted needs its own token. Tokens should have only `*.readonly` scopes.
Every sub-account with a token is available unless config `locations` narrows the list.

Contacts carry personal data, so the tool's data class is `sensitive`. Periods are resolved in
America/Santo_Domingo (capabilities/periods.py).
"""
import hashlib
import json
import logging
import os
import statistics
import threading
import time
from datetime import datetime, time as dtime, timezone
from zoneinfo import ZoneInfo

import jsonschema

from capabilities import periods
from capabilities.gateway import CapabilityError
from capabilities.native import NativeOperation, NativeTool, ToolContext, register
from integrations.ghl.client import DEFAULT_VERSION, Ghl, GhlError

log = logging.getLogger("capabilities")

KEY = "gohighlevel"
ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
MAX_LOCATIONS = 10  # per call, without naming them
MAX_ROWS = 500
MAX_OPPORTUNITIES = 5_000  # read per sub-account for a pipeline summary
MAX_CONVERSATIONS = 2_000  # read per sub-account for conversation stats
MAX_RESPONSE_SAMPLE = 30  # conversations whose messages are read for response times
MAX_CAMPAIGNS = 100
MAX_READ_CHARS = 60_000
CACHE_SECONDS = 600

MESSAGES = {
    "auth": "El token de GoHighLevel de la conexión {connection} no es válido o fue revocado: un administrador "
            "debe renovarlo.",
    "permission": "El token de GoHighLevel no tiene permiso para ese dato o esa subcuenta (revisa sus permisos "
                  "de solo lectura).",
    "not_found": "GoHighLevel no encontró ese registro.",
    "rate": "GoHighLevel está limitando las consultas en este momento. Intenta de nuevo más tarde.",
    "bad_request": "GoHighLevel rechazó la consulta: revisa los ids y los filtros.",
    "unavailable": "GoHighLevel no respondió. Intenta de nuevo más tarde.",
    "refused": "Esa consulta no es de solo lectura.",
}
NOT_CONNECTED = "GoHighLevel todavía no está conectado: falta el token de alguna subcuenta en las conexiones."

CHANNELS = {
    "sms": "TYPE_SMS", "email": "TYPE_EMAIL", "call": "TYPE_CALL", "whatsapp": "TYPE_WHATSAPP",
    "facebook": "TYPE_FACEBOOK", "instagram": "TYPE_INSTAGRAM", "webchat": "TYPE_WEBCHAT", "gmb": "TYPE_GMB",
    "live_chat": "TYPE_LIVE_CHAT",
}
OPPORTUNITY_STATUSES = ("open", "won", "lost", "abandoned")


# --- Connections and sub-accounts ---------------------------------------------------------------------------

_cache: dict = {}
_cache_lock = threading.Lock()


def _cached(key, load):
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > time.monotonic():
            return hit[1]
    value = load()
    with _cache_lock:
        _cache[key] = (time.monotonic() + CACHE_SECONDS, value)
    return value


def _token_key(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _client(config: dict, secret: dict) -> Ghl:
    return Ghl(secret.get("token") or "", config.get("api_version") or DEFAULT_VERSION)


def _error(e: GhlError, connection: str | None = None) -> CapabilityError:
    code = {"rate": "rate_limited", "unavailable": "failed", "auth": "not_available",
            "refused": "not_read_only"}.get(e.kind, "tool_error")
    return CapabilityError(code, f"gohighlevel: {e}", message=MESSAGES[e.kind].format(connection=connection or "?"))


def _location_info(client: Ghl, location_id: str, token: str) -> dict:
    def load():
        body = client.get(f"locations/{location_id}")
        row = body.get("location") or body
        return {"id": location_id, "name": row.get("name"), "timezone": row.get("timezone"),
                "company_id": row.get("companyId")}
    return _cached(("location", location_id, _token_key(token)), load)


class Location:
    def __init__(self, info: dict, client: Ghl, connection: str):
        self.id, self.name, self.timezone = info["id"], info.get("name"), info.get("timezone")
        self.company_id, self.client, self.connection = info.get("company_id"), client, connection

    def header(self) -> dict:
        return {"location_id": self.id, "location_name": self.name}


def locations(ctx: ToolContext) -> tuple[dict, list, list]:
    """({location id: Location} with a token, agency connections [(name, client, company_id)], problems)."""
    connections = ctx.secrets()
    if not connections:
        raise CapabilityError("not_available", "gohighlevel: no connection", message=NOT_CONNECTED)
    allowed = set(ctx.config.get("locations") or [])
    found, agencies, problems, last_error = {}, [], [], None
    for name, secret in connections:
        token = secret.get("token")
        if not token:
            problems.append({"connection": name, "error": NOT_CONNECTED})
            continue
        client = _client(ctx.config, secret)
        location_id = secret.get("location_id")
        if not location_id:
            if secret.get("company_id"):
                agencies.append((name, client, str(secret["company_id"])))
            else:
                problems.append({"connection": name, "error": "La conexión no indica location_id ni company_id."})
            continue
        if allowed and location_id not in allowed or location_id in found:
            continue
        try:
            found[location_id] = Location(_location_info(client, location_id, token), client, name)
        except GhlError as e:
            if e.kind == "rate":
                raise _error(e, name) from None
            last_error = (e, name)
            problems.append({"connection": name, "location_id": location_id,
                             "error": MESSAGES[e.kind].format(connection=name)})
    if not found and last_error:
        raise _error(*last_error) from None
    return found, agencies, problems


def select(ctx: ToolContext, location_ids: list | None) -> tuple[list, list]:
    available, _, problems = locations(ctx)
    if location_ids:
        unknown = [i for i in location_ids if i not in available]
        if unknown:
            raise CapabilityError("bad_arguments", "unknown locations", message=(
                f"Estas subcuentas no están disponibles (sin token o fuera de la lista): {', '.join(unknown[:10])}. "
                "Usa list_locations para ver las disponibles."))
        return [available[i] for i in location_ids], problems
    chosen = list(available.values())
    if not chosen:
        raise CapabilityError("not_available", "gohighlevel: no sub-account", message=NOT_CONNECTED)
    if len(chosen) > MAX_LOCATIONS:
        raise CapabilityError("bad_arguments", "too many locations", message=(
            f"Hay {len(chosen)} subcuentas: indica location_ids (como máximo {MAX_LOCATIONS})."))
    return chosen, problems


def _per_location(chosen: list, work) -> tuple[list, list]:
    """work(location) for each sub-account. A refused sub-account becomes an entry in `errors`; an invalid
    token stays per sub-account too, but throttling or HighLevel failing stops the call."""
    results, errors = [], []
    for location in chosen:
        try:
            results.append(work(location))
        except GhlError as e:
            if e.kind in ("rate", "unavailable", "refused"):
                raise _error(e, location.connection) from None
            errors.append({**location.header(), "error": MESSAGES[e.kind].format(connection=location.connection)})
    return results, errors


def _with_problems(out: dict, problems: list, errors: list) -> dict:
    if problems:
        out["connection_problems"] = problems
    if errors:
        out["location_errors"] = errors
    return out


def users(location: Location, strict: bool = False) -> dict:
    """{user id: {id, name, email, role}} of the sub-account (cached). Other operations only use it for
    names, so a token without users.readonly gives {} there (strict: raise)."""
    if not location.company_id:
        return {}
    try:
        return _users(location)
    except GhlError as e:
        if strict or e.kind in ("rate", "unavailable", "auth"):
            raise
        return {}


def _users(location: Location) -> dict:

    def load():
        out, skip = {}, 0
        for _ in range(20):
            body = location.client.get("users/search", {"companyId": location.company_id,
                                                        "locationId": location.id, "skip": skip, "limit": 100})
            rows = body.get("users") or []
            for u in rows:
                if u.get("deleted"):
                    continue
                name = u.get("name") or " ".join(p for p in (u.get("firstName"), u.get("lastName")) if p)
                out[u.get("id")] = {"id": u.get("id"), "name": name or None, "email": u.get("email"),
                                    "role": (u.get("roles") or {}).get("role")}
            skip += len(rows)
            if len(rows) < 100 or skip >= int(body.get("count") or 0):
                break
        return out
    return _cached(("users", location.id, location.connection), load)


def _user_name(users_by_id: dict, user_id) -> str | None:
    return (users_by_id.get(user_id) or {}).get("name") if user_id else None


# --- Periods ---------------------------------------------------------------------------------------------

def _period(value: dict | None, default: str | None) -> periods.Period | None:
    if value is None and default is None:
        return None
    try:
        return periods.resolve(value, default=default or "last_30_days", max_days=3 * 366)
    except ValueError as e:
        raise CapabilityError("bad_arguments", "bad period", message=f"Periodo no válido: {e}") from None


def _bounds(period: periods.Period) -> tuple[datetime, datetime]:
    tz = ZoneInfo(os.getenv(periods.TZ_ENV) or periods.DEFAULT_TZ)
    start = datetime.combine(period.since, dtime.min, tz)
    end = datetime.combine(period.until, dtime(23, 59, 59), tz)
    return start, end


def _ms(moment: datetime) -> int:
    return int(moment.timestamp() * 1000)


def _when(value) -> datetime | None:
    """A HighLevel date: ISO 8601 text or epoch milliseconds."""
    if value in (None, ""):
        return None
    try:
        if isinstance(value, (int, float)) or str(value).isdigit():
            return datetime.fromtimestamp(int(value) / 1000, timezone.utc)
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (ValueError, OverflowError, OSError):
        return None


def _iso(value) -> str | None:
    moment = _when(value)
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if moment else None


def _limit(args: dict, ctx: ToolContext, default: int = 100) -> int:
    return max(1, min(int(args.get("limit") or default), int(ctx.limits.get("max_rows") or MAX_ROWS), MAX_ROWS))


# --- Contacts --------------------------------------------------------------------------------------------

def _contact(row: dict, users_by_id: dict) -> dict:
    name = row.get("contactName") or " ".join(p for p in (row.get("firstName"), row.get("lastName")) if p)
    return {
        "id": row.get("id"), "name": name or None, "email": row.get("email"), "phone": row.get("phone"),
        "company": row.get("companyName") or row.get("businessName"), "tags": row.get("tags") or [],
        "type": row.get("type"), "source": row.get("source"), "assigned_to": row.get("assignedTo"),
        "assigned_to_name": _user_name(users_by_id, row.get("assignedTo")),
        "date_added": _iso(row.get("dateAdded")), "last_activity": _iso(row.get("lastActivity")),
    }


def _contact_filters(args: dict) -> list:
    filters = []
    period = _period(args.get("period"), None)
    if period:
        start, end = _bounds(period)
        filters.append({"field": "dateAdded", "operator": "range",
                        "value": {"gte": start.isoformat(), "lte": end.isoformat()}})
    for tag in args.get("tags") or []:
        filters.append({"field": "tags", "operator": "eq", "value": tag})
    if args.get("unassigned"):
        filters.append({"field": "assignedTo", "operator": "not_exists"})
    elif args.get("assigned_to"):
        filters.append({"field": "assignedTo", "operator": "eq", "value": args["assigned_to"]})
    return filters


def search_contacts(location: Location, filters: list, *, query=None, limit=100, count_only=False) -> tuple[list, int | None, bool]:
    """(contacts, total, more_left)."""
    body = {"locationId": location.id, "pageLimit": 1 if count_only else min(limit, 500), "filters": filters,
            "sort": [{"field": "dateAdded", "direction": "desc"}]}
    if query:
        body["query"] = query
    rows, total = [], None
    while True:
        result = location.client.search("contacts/search", body)
        page = result.get("contacts") or []
        total = result.get("total", total)
        rows += page
        if count_only or len(rows) >= limit or len(page) < body["pageLimit"] or not page[-1].get("searchAfter"):
            more = (total or 0) > len(rows) if total is not None else bool(result.get("hasMore"))
            return rows[:limit], total, more
        body["searchAfter"] = page[-1]["searchAfter"]
        body["pageLimit"] = min(limit - len(rows), 500)


def customers(args: dict, ctx: ToolContext) -> dict:
    chosen, problems = select(ctx, args.get("location_ids"))
    limit = _limit(args, ctx)
    filters = _contact_filters(args)

    def work(location):
        rows, total, more = search_contacts(location, filters, query=args.get("query"), limit=limit)
        names = users(location)
        return {**location.header(), "total": total, "more": more, "contacts": [_contact(r, names) for r in rows]}

    results, errors = _per_location(chosen, work)
    return _with_problems({"locations": results}, problems, errors)


def customers_by_user(args: dict, ctx: ToolContext) -> dict:
    """The customer "wallet": how many contacts each user has assigned (and, for one user, which)."""
    chosen, problems = select(ctx, args.get("location_ids"))
    base = _contact_filters({"period": args.get("period"), "tags": args.get("tags")})
    user_id = args.get("user_id")

    def work(location):
        names = users(location)
        _, total, _ = search_contacts(location, base, count_only=True)
        wanted = [user_id] if user_id else list(names)
        rows = []
        for uid in wanted:
            _, count, _ = search_contacts(location, base + [{"field": "assignedTo", "operator": "eq", "value": uid}],
                                          count_only=True)
            rows.append({"user_id": uid, "user_name": _user_name(names, uid), "contacts": count or 0})
        rows.sort(key=lambda r: -r["contacts"])
        out = {**location.header(), "total_contacts": total, "by_user": rows}
        if not user_id:
            _, unassigned, _ = search_contacts(
                location, base + [{"field": "assignedTo", "operator": "not_exists"}], count_only=True)
            out["unassigned"] = unassigned
            if total:
                for r in rows:
                    r["share_pct"] = round(100 * r["contacts"] / total, 1)
        if user_id and args.get("include_contacts"):
            contacts, _, more = search_contacts(
                location, base + [{"field": "assignedTo", "operator": "eq", "value": user_id}], limit=_limit(args, ctx))
            out["contacts"] = [_contact(r, names) for r in contacts]
            out["more"] = more
        return out

    results, errors = _per_location(chosen, work)
    return _with_problems({"locations": results}, problems, errors)


# --- Opportunities ---------------------------------------------------------------------------------------

def _pipelines(location: Location) -> dict:
    def load():
        body = location.client.get("opportunities/pipelines", {"locationId": location.id})
        return {p.get("id"): {"name": p.get("name"),
                              "stages": {s.get("id"): {"name": s.get("name"), "position": s.get("position")}
                                         for s in p.get("stages") or []}}
                for p in body.get("pipelines") or []}
    return _cached(("pipelines", location.id, location.connection), load)


def _money(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def opportunities(location: Location, params: dict, cap: int = MAX_OPPORTUNITIES) -> tuple[list, bool]:
    params = {**params, "locationId": location.id, "limit": 100}
    rows: list = []
    while len(rows) < cap:
        body = location.client.get("opportunities/search", params)
        page = body.get("opportunities") or []
        rows += page
        meta = body.get("meta") or {}
        if len(page) < 100 or not meta.get("startAfter"):
            return rows, False
        params["startAfter"], params["startAfterId"] = meta.get("startAfter"), meta.get("startAfterId")
    return rows[:cap], True


def pipeline_summary(args: dict, ctx: ToolContext) -> dict:
    chosen, problems = select(ctx, args.get("location_ids"))
    period = _period(args.get("period"), None)
    params = {"status": "all", "pipelineId": args.get("pipeline_id"), "assignedTo": args.get("assigned_to")}
    if period:
        params["date"] = period.since.strftime("%m-%d-%Y")
        params["endDate"] = period.until.strftime("%m-%d-%Y") + " 23:59:59"

    def work(location):
        pipelines = _pipelines(location)
        rows, truncated = opportunities(location, params)
        names = users(location)
        summary: dict = {}
        by_user: dict = {}
        for o in rows:
            pid, sid, status = o.get("pipelineId"), o.get("pipelineStageId"), o.get("status") or "open"
            pipeline = pipelines.get(pid) or {"name": None, "stages": {}}
            p = summary.setdefault(pid, {"pipeline_id": pid, "pipeline_name": pipeline["name"], "stages": {},
                                         **{s: {"count": 0, "value": 0.0} for s in OPPORTUNITY_STATUSES}})
            bucket = p.setdefault(status, {"count": 0, "value": 0.0})
            bucket["count"] += 1
            bucket["value"] += _money(o.get("monetaryValue"))
            if status == "open":
                stage = p["stages"].setdefault(sid, {"stage_id": sid, "count": 0, "value": 0.0,
                                                     "stage_name": (pipeline["stages"].get(sid) or {}).get("name"),
                                                     "position": (pipeline["stages"].get(sid) or {}).get("position")})
                stage["count"] += 1
                stage["value"] += _money(o.get("monetaryValue"))
            u = by_user.setdefault(o.get("assignedTo"), {"user_id": o.get("assignedTo"), "open": 0, "won": 0,
                                                         "won_value": 0.0})
            u["user_name"] = _user_name(names, o.get("assignedTo"))
            if status in ("open", "won"):
                u[status] += 1
            if status == "won":
                u["won_value"] += _money(o.get("monetaryValue"))
        out = []
        for p in summary.values():
            closed = p["won"]["count"] + p["lost"]["count"]
            p["win_rate_pct"] = round(100 * p["won"]["count"] / closed, 1) if closed else None
            p["stages"] = sorted(p["stages"].values(), key=lambda s: (s["position"] is None, s["position"] or 0))
            out.append(p)
        return {**location.header(), "opportunities_read": len(rows), "truncated": truncated,
                "pipelines": out, "by_user": sorted(by_user.values(), key=lambda u: -u["open"])}

    results, errors = _per_location(chosen, work)
    out = {"period": period.as_dict() if period else None, "locations": results,
           "note": "Los montos son la suma de monetaryValue en la moneda de cada subcuenta."}
    return _with_problems(out, problems, errors)


# --- Conversations ---------------------------------------------------------------------------------------

def _conversation_time(row: dict) -> datetime | None:
    return _when(row.get("lastMessageDate") or row.get("dateUpdated") or row.get("dateAdded"))


def conversations(location: Location, params: dict, since: datetime | None) -> tuple[list, bool, bool]:
    """Conversations whose last message is in the period, newest first: (rows, truncated, period_applied)."""
    params = {**params, "locationId": location.id, "limit": 100, "sort": "desc", "sortBy": "last_message_date"}
    rows: list = []
    dated = True
    while len(rows) < MAX_CONVERSATIONS:
        body = location.client.get("conversations/search", params)
        page = body.get("conversations") or []
        for row in page:
            moment = _conversation_time(row)
            if moment is None:
                dated = False
            elif since and moment < since:
                return rows, False, dated
            rows.append(row)
        if len(page) < params["limit"]:
            return rows, False, dated
        last = page[-1].get("sort") or page[-1].get("lastMessageDate")
        if not last:
            return rows, True, dated
        params["startAfterDate"] = last[-1] if isinstance(last, list) else last
    return rows, True, dated


def _response_minutes(location: Location, conversation_id: str, start: datetime, end: datetime) -> list[float]:
    """Minutes from each inbound message (in the period) to the next outbound one."""
    body = location.client.get(f"conversations/{conversation_id}/messages", {"limit": 100})
    container = body.get("messages") or {}
    messages = container.get("messages") if isinstance(container, dict) else container
    events = sorted(((m.get("direction"), _when(m.get("dateAdded"))) for m in messages or []
                     if _when(m.get("dateAdded"))), key=lambda e: e[1])
    out, waiting = [], None
    for direction, moment in events:
        if direction == "inbound" and waiting is None and start <= moment <= end:
            waiting = moment
        elif direction == "outbound" and waiting is not None:
            out.append((moment - waiting).total_seconds() / 60)
            waiting = None
    return out


def conversation_stats(args: dict, ctx: ToolContext) -> dict:
    chosen, problems = select(ctx, args.get("location_ids"))
    period = _period(args.get("period"), "last_7_days")
    start, end = _bounds(period)
    params = {"assignedTo": args.get("assigned_to"),
              "lastMessageType": CHANNELS.get(args.get("channel")) if args.get("channel") else None}

    def work(location):
        rows, truncated, dated = conversations(location, params, start)
        rows = [r for r in rows if (_conversation_time(r) or end) <= end]
        names = users(location)
        by_channel, by_user = {}, {}
        unread = awaiting = 0
        for r in rows:
            channel = r.get("lastMessageType") or r.get("type") or "unknown"
            by_channel[channel] = by_channel.get(channel, 0) + 1
            uid = r.get("assignedTo")
            u = by_user.setdefault(uid, {"user_id": uid, "user_name": _user_name(names, uid), "conversations": 0,
                                         "unread": 0, "awaiting_reply": 0})
            u["conversations"] += 1
            if (r.get("unreadCount") or 0) > 0:
                unread += 1
                u["unread"] += 1
            if r.get("lastMessageDirection") == "inbound":
                awaiting += 1
                u["awaiting_reply"] += 1
        out = {**location.header(), "conversations": len(rows), "unread": unread, "read": len(rows) - unread,
               "awaiting_reply": awaiting, "by_channel": by_channel,
               "by_user": sorted(by_user.values(), key=lambda u: -u["conversations"]), "truncated": truncated}
        if not dated:
            out["note"] = "Algunas conversaciones no traen fecha: el periodo no se pudo aplicar a todas."
        if args.get("include_response_times") and rows:
            minutes = []
            for r in rows[:MAX_RESPONSE_SAMPLE]:
                minutes += _response_minutes(location, r.get("id"), start, end)
            out["response_times"] = {
                "sampled_conversations": min(len(rows), MAX_RESPONSE_SAMPLE), "replies": len(minutes),
                "median_minutes": round(statistics.median(minutes), 1) if minutes else None,
                "average_minutes": round(statistics.fmean(minutes), 1) if minutes else None,
            }
        return out

    results, errors = _per_location(chosen, work)
    return _with_problems({"period": period.as_dict(), "locations": results}, problems, errors)


# --- Campaigns -------------------------------------------------------------------------------------------

STAT_FIELDS = ("sent", "delivered", "opened", "clicked", "replied", "unsubscribed", "complained", "failed",
               "openRate", "clickRate", "replyRate", "unsubscribeRate", "bounceRate")


def _email_campaigns(location: Location, args: dict, period, limit: int) -> list:
    rows, offset = [], 0
    while len(rows) < limit:
        body = location.client.get(f"emails/locations/{location.id}/campaigns/emails",
                                   {"limit": 20, "offset": offset, "status": args.get("status") or "sent",
                                    "search": args.get("name_contains")})
        page = body.get("campaigns") or []
        for c in page:
            created = _when(c.get("createdAt"))
            if period and created and not (period.since <= created.date() <= period.until):
                continue
            rows.append(c)
        offset += len(page)
        if len(page) < 20 or offset >= int(body.get("total") or 0):
            break
    return rows[:limit]


def _email_stats(location: Location, args: dict, period, limit: int) -> dict:
    out = []
    for c in _email_campaigns(location, args, period, limit):
        source_id = c.get("sourceId") or c.get("id")
        try:
            stats = location.client.get(
                f"emails/locations/{location.id}/campaigns/stats/email-campaigns/{source_id}").get("stats") or {}
        except GhlError as e:
            if e.kind in ("rate", "unavailable", "auth"):
                raise
            stats = {"error": MESSAGES[e.kind]}
        out.append({"campaign_id": c.get("id"), "name": c.get("name"), "status": c.get("status"),
                    "created_at": _iso(c.get("createdAt")),
                    **({k: stats.get(k) for k in STAT_FIELDS} if "error" not in stats else stats)})
    return {**location.header(), "email_campaigns": out}


def _social_stats(location: Location, args: dict, period) -> dict:
    accounts = location.client.get(f"social-media-posting/{location.id}/accounts")
    found = (accounts.get("results") or {}).get("accounts") if isinstance(accounts.get("results"), dict) \
        else accounts.get("accounts")
    profile_ids = [a.get("profileId") or a.get("id") for a in found or [] if a.get("profileId") or a.get("id")]
    start, end = _bounds(period)
    body = {"profileIds": profile_ids[:100], "currentRange": {"startDate": start.isoformat(), "endDate": end.isoformat()}}
    if args.get("platforms"):
        body["platforms"] = args["platforms"]
    result = location.client.search("social-media-posting/statistics", body, {"locationId": location.id})
    results = result.get("results") or {}
    return {**location.header(), "social": {k: results.get(k) for k in ("dayRange", "totals", "platformTotals",
                                                                        "postPerformance") if k in results}}


def campaign_stats(args: dict, ctx: ToolContext) -> dict:
    chosen, problems = select(ctx, args.get("location_ids"))
    kind = args.get("type") or "email"
    period = _period(args.get("period"), "last_30_days" if kind == "social" else None)
    limit = min(int(args.get("limit") or 20), MAX_CAMPAIGNS)
    if kind == "email":
        results, errors = _per_location(chosen, lambda loc: _email_stats(loc, args, period, limit))
    else:
        results, errors = _per_location(chosen, lambda loc: _social_stats(loc, args, period))
    out = {"type": kind, "period": period.as_dict() if period else None, "locations": results}
    return _with_problems(out, problems, errors)


# --- Locations and users ---------------------------------------------------------------------------------

def list_locations(args: dict, ctx: ToolContext) -> dict:
    available, agencies, problems = locations(ctx)
    rows = [{"location_id": loc.id, "name": loc.name, "timezone": loc.timezone, "connected": True}
            for loc in available.values()]
    allowed = set(ctx.config.get("locations") or [])
    for name, client, company_id in agencies:
        try:
            skip = 0
            for _ in range(20):
                body = client.get("locations/search", {"companyId": company_id, "skip": skip, "limit": 100})
                page = body.get("locations") or []
                for loc in page:
                    if loc.get("id") in available or (allowed and loc.get("id") not in allowed):
                        continue
                    rows.append({"location_id": loc.get("id"), "name": loc.get("name"),
                                 "timezone": loc.get("timezone"), "connected": False})
                skip += len(page)
                if len(page) < 100:
                    break
        except GhlError as e:
            if e.kind == "rate":
                raise _error(e, name) from None
            problems.append({"connection": name, "error": MESSAGES[e.kind].format(connection=name)})
    rows.sort(key=lambda r: (not r["connected"], r["name"] or ""))
    out = {"locations": rows}
    if any(not r["connected"] for r in rows):
        out["note"] = "Las subcuentas con connected=false no tienen token: sus datos no se pueden consultar."
    return _with_problems(out, problems, [])


def list_users(args: dict, ctx: ToolContext) -> dict:
    chosen, problems = select(ctx, args.get("location_ids"))
    results, errors = _per_location(chosen, lambda loc: {**loc.header(), "users": list(users(loc, strict=True).values())})
    return _with_problems({"locations": results}, problems, errors)


# --- Generic read over the allowlist ---------------------------------------------------------------------

ID = {"type": "string", "pattern": ID_PATTERN}
EPOCH = {"type": "integer", "minimum": 0}
PAGE = {"limit": {"type": "integer", "minimum": 1, "maximum": 100}, "offset": {"type": "integer", "minimum": 0}}

# operation -> (description, path template, query parameters schema, where the sub-account id goes)
# Path ids come from `ids`; {location} is the sub-account. `location` says how the sub-account is passed:
# "path", "locationId" (query), "altId" (query, with altType=location) or None.
READS = {
    "get_location": ("Datos de la subcuenta.", "locations/{location}", {}, "path"),
    "get_contact": ("Un contacto por id.", "contacts/{contactId}", {}, None),
    "contact_tasks": ("Tareas de un contacto.", "contacts/{contactId}/tasks", {}, None),
    "contact_notes": ("Notas de un contacto.", "contacts/{contactId}/notes", {}, None),
    "contact_appointments": ("Citas de un contacto.", "contacts/{contactId}/appointments", {}, None),
    "get_opportunity": ("Una oportunidad por id.", "opportunities/{id}", {}, None),
    "pipelines": ("Embudos (pipelines) y etapas.", "opportunities/pipelines", {}, "locationId"),
    "get_user": ("Un usuario por id.", "users/{userId}", {}, None),
    "calendars": ("Calendarios.", "calendars", {}, "locationId"),
    "calendar_events": ("Citas de un calendario, usuario o grupo entre dos fechas (epoch ms).", "calendars/events",
                        {"startTime": EPOCH, "endTime": EPOCH, "calendarId": ID, "userId": ID, "groupId": ID},
                        "locationId"),
    "custom_fields": ("Campos personalizados.", "locations/{location}/customFields",
                      {"model": {"type": "string", "enum": ["contact", "opportunity", "all"]}}, "path"),
    "tags": ("Etiquetas de la subcuenta.", "locations/{location}/tags", {}, "path"),
    "form_submissions": ("Envíos de formularios.", "forms/submissions",
                         {"formId": ID, "startAt": {"type": "string", "format": "date"},
                          "endAt": {"type": "string", "format": "date"}, "page": {"type": "integer", "minimum": 1},
                          "limit": PAGE["limit"]}, "locationId"),
    "survey_submissions": ("Respuestas de encuestas.", "surveys/submissions",
                           {"surveyId": ID, "startAt": {"type": "string", "format": "date"},
                            "endAt": {"type": "string", "format": "date"}, "page": {"type": "integer", "minimum": 1},
                            "limit": PAGE["limit"]}, "locationId"),
    "invoices": ("Facturas.", "invoices", {**PAGE, "status": {"type": "string", "maxLength": 30}}, "altId"),
    "transactions": ("Transacciones de pago.", "payments/transactions", PAGE, "altId"),
    "orders": ("Órdenes.", "payments/orders", PAGE, "altId"),
    "products": ("Productos.", "products", {**PAGE, "search": {"type": "string", "maxLength": 75}}, "locationId"),
    "email_campaigns": ("Campañas de correo.", "emails/locations/{location}/campaigns/emails",
                        {"limit": {"type": "integer", "minimum": 1, "maximum": 20}, "offset": PAGE["offset"],
                         "status": {"type": "string", "enum": ["all", "sent", "failed", "archived", "draft",
                                                              "processing", "scheduled", "cancelled", "paused"]}},
                        "path"),
    "campaigns": ("Campañas (secuencias).", "campaigns", {}, "locationId"),
    "social_accounts": ("Cuentas conectadas al planificador social.", "social-media-posting/{location}/accounts", {},
                        "path"),
}
PATH_IDS = ("contactId", "id", "userId")


def read(args: dict, ctx: ToolContext) -> dict:
    name = args["operation"]
    description, template, schema, where = READS[name]
    (location,), problems = select(ctx, [args["location_id"]])
    params = dict(args.get("params") or {})
    try:
        jsonschema.validate(params, {"type": "object", "properties": schema, "additionalProperties": False},
                            format_checker=jsonschema.FormatChecker())
    except jsonschema.ValidationError as e:
        raise CapabilityError("bad_arguments", "bad params", message=f"Parámetros no válidos para {name}: "
                                                                      f"{e.message[:200]}") from None
    path = template.replace("{location}", location.id)
    for key in PATH_IDS:
        if "{" + key + "}" in path:
            value = (args.get("ids") or {}).get(key)
            if not value:
                raise CapabilityError("bad_arguments", "missing id", message=f"{name} necesita ids.{key}.")
            path = path.replace("{" + key + "}", value)
    if where == "locationId":
        params["locationId"] = location.id
    elif where == "altId":
        params.update({"altId": location.id, "altType": "location"})
        params.setdefault("limit", 20)
        params.setdefault("offset", 0)
    try:
        body = location.client.get(path, params)
    except GhlError as e:
        raise _error(e, location.connection) from None
    text = json.dumps(body, ensure_ascii=False, default=str)
    out = {**location.header(), "operation": name}
    if len(text) > MAX_READ_CHARS:
        out.update({"truncated": True, "data_preview": text[:MAX_READ_CHARS],
                    "note": "La respuesta es muy larga: usa limit u otros filtros."})
    else:
        out["data"] = body
    return _with_problems(out, problems, [])


# --- Health check ----------------------------------------------------------------------------------------

def check(config: dict, secret: dict | None) -> str:
    if not secret or not secret.get("token"):
        raise RuntimeError("Falta el token")
    client = _client(config, secret)
    try:
        if secret.get("location_id"):
            body = client.get(f"locations/{secret['location_id']}")
            name = (body.get("location") or body).get("name")
            return f"Conectado a la subcuenta {name or secret['location_id']}"
        if secret.get("company_id"):
            body = client.get("locations/search", {"companyId": secret["company_id"], "limit": 100})
            count = len(body.get("locations") or [])
            return f"Conectado a la agencia: {count}{'+' if count == 100 else ''} subcuentas"
    except GhlError as e:
        raise RuntimeError(MESSAGES[e.kind].format(connection="")) from None
    raise RuntimeError("El secreto debe indicar location_id (subcuenta) o company_id (agencia)")


# --- Schemas ---------------------------------------------------------------------------------------------

LOCATION_IDS = {"type": "array", "maxItems": MAX_LOCATIONS, "uniqueItems": True,
                "items": {"type": "string", "pattern": ID_PATTERN},
                "description": "Subcuentas (location ids). Sin indicar: todas las conectadas."}
USER_ID = {"type": "string", "pattern": ID_PATTERN, "description": "Id de usuario de GoHighLevel (ver list_users)."}
LIMIT = {"type": "integer", "minimum": 1, "maximum": MAX_ROWS, "description": "Máximo de filas por subcuenta."}
TAGS = {"type": "array", "maxItems": 10, "items": {"type": "string", "minLength": 1, "maxLength": 75}}


def _schema(properties: dict, required: tuple = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


CONFIG_SCHEMA = {
    "type": "object",
    "properties": {
        "api_version": {"type": "string", "pattern": r"^(v[0-9]{1,2}|[0-9]{4}-[0-9]{2}-[0-9]{2})$"},
        # Empty or missing: every sub-account with a token
        "locations": {"type": "array", "maxItems": 500, "uniqueItems": True,
                      "items": {"type": "string", "pattern": ID_PATTERN}},
    },
    "additionalProperties": False,
}

TOOL = register(NativeTool(
    key=KEY, name="GoHighLevel",
    description=("Datos de GoHighLevel de solo lectura: subcuentas, usuarios, clientes (contactos), cartera de "
                 "clientes por usuario, embudos y oportunidades, conversaciones, campañas de correo y redes "
                 "sociales, y otras consultas de lectura permitidas."),
    data_class="sensitive", config_schema=CONFIG_SCHEMA, default_config={"api_version": DEFAULT_VERSION},
    check=check,
    operations=(
        NativeOperation(
            "list_locations", "Lista las subcuentas (location id, nombre, zona horaria) y si tienen token.",
            list_locations, _schema({})),
        NativeOperation(
            "list_users", "Usuarios (empleados) de cada subcuenta: id, nombre, correo y rol.", list_users,
            _schema({"location_ids": LOCATION_IDS})),
        NativeOperation(
            "customers", "Busca clientes (contactos): texto libre, etiquetas, usuario asignado o sin asignar, y "
            "periodo de alta. Devuelve el total y los contactos (nombre, correo, teléfono, etiquetas, asignado, "
            "fechas).", customers,
            _schema({"location_ids": LOCATION_IDS, "query": {"type": "string", "minLength": 1, "maxLength": 75},
                     "tags": TAGS, "assigned_to": USER_ID, "unassigned": {"type": "boolean"},
                     "period": periods.SCHEMA, "limit": LIMIT})),
        NativeOperation(
            "customers_by_user", "Cartera de clientes: cuántos contactos tiene asignados cada usuario (con % y "
            "sin asignar). Con user_id, solo ese usuario, y con include_contacts, su lista.", customers_by_user,
            _schema({"location_ids": LOCATION_IDS, "user_id": USER_ID, "include_contacts": {"type": "boolean"},
                     "tags": TAGS, "period": periods.SCHEMA, "limit": LIMIT})),
        NativeOperation(
            "pipeline_summary", "Resumen de oportunidades por embudo: abiertas por etapa, ganadas, perdidas y "
            "abandonadas (cantidad y valor), tasa de cierre y resumen por usuario. Periodo opcional (fecha de "
            "creación).", pipeline_summary,
            _schema({"location_ids": LOCATION_IDS, "pipeline_id": {"type": "string", "pattern": ID_PATTERN},
                     "assigned_to": USER_ID, "period": periods.SCHEMA})),
        NativeOperation(
            "conversation_stats", "Estadísticas de conversaciones con último mensaje en el periodo (7 días por "
            "defecto): total, leídas y no leídas, esperando respuesta, por canal y por usuario; tiempos de "
            "respuesta opcionales (muestra de 30 conversaciones).", conversation_stats,
            _schema({"location_ids": LOCATION_IDS, "period": periods.SCHEMA,
                     "channel": {"type": "string", "enum": list(CHANNELS)}, "assigned_to": USER_ID,
                     "include_response_times": {"type": "boolean"}})),
        NativeOperation(
            "campaign_stats", "Estadísticas de campañas: de correo (enviados, entregados, aperturas, clics, "
            "respuestas, bajas y tasas, por campaña) o de redes sociales (totales por plataforma en el periodo).",
            campaign_stats,
            _schema({"type": {"type": "string", "enum": ["email", "social"]}, "location_ids": LOCATION_IDS,
                     "period": periods.SCHEMA, "name_contains": {"type": "string", "minLength": 1, "maxLength": 75},
                     "status": {"type": "string", "enum": ["all", "sent", "scheduled", "draft", "paused"]},
                     "platforms": {"type": "array", "maxItems": 7, "uniqueItems": True,
                                   "items": {"type": "string", "enum": ["facebook", "instagram", "linkedin", "google",
                                                                        "pinterest", "youtube", "tiktok"]}},
                     "limit": {"type": "integer", "minimum": 1, "maximum": MAX_CAMPAIGNS}})),
        NativeOperation(
            "read", "Cualquier otro dato de lectura permitido: " + "; ".join(
                f"{k} ({v[0].rstrip('.')})" for k, v in READS.items())
            + ". Los ids van en `ids` (contactId, id, userId) y los filtros en `params`.", read,
            _schema({"operation": {"type": "string", "enum": list(READS)},
                     "location_id": {"type": "string", "pattern": ID_PATTERN},
                     "ids": {"type": "object", "additionalProperties": False,
                             "properties": {k: {"type": "string", "pattern": ID_PATTERN} for k in PATH_IDS}},
                     "params": {"type": "object"}}, required=("operation", "location_id"))),
    ),
))
