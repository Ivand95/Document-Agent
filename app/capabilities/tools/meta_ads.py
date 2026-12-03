"""Meta Ads reporting (WP7): read-only figures from the Marketing API Insights endpoint.

Connections: one per Business Manager, auth type `token`, secret {"token": <system user token>} and
optionally {"app_secret": ...} (sent as appsecret_proof). The token should be an Employee-role system user
token with only `ads_read` (plus `business_management` to read the business names); nothing here can
write, whatever the token allows: the client only does GET. Every ad account the tokens can read is
available unless the config's `ad_accounts` narrows it.

Periods are resolved in America/Santo_Domingo (capabilities/periods.py) and sent as explicit
since/until; Meta reads those dates in each ad account's own time zone, which the output reports.
Amounts are in each account's currency and are never added up across currencies.
"""
import hashlib
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from capabilities import periods
from capabilities.gateway import CapabilityError
from capabilities.native import NativeOperation, NativeTool, ToolContext, register
from integrations.meta.graph import DEFAULT_VERSION, Graph, GraphError

log = logging.getLogger("capabilities")

KEY = "meta_ads"
ACCOUNT_PATTERN = r"^(act_)?[0-9]{1,20}$"
ID_PATTERN = r"^[0-9]{1,25}$"
MAX_ACCOUNTS = 25
MAX_ROWS = 1000
MAX_ACTIONS = 12
ACCOUNTS_CACHE_SECONDS = 300
WORKERS = 4
INSIGHTS_MAX_DAYS = 37 * 31  # Meta keeps insights for 37 months

ACCOUNT_FIELDS = "id,account_id,name,currency,timezone_name,account_status,business{id,name}"
CAMPAIGN_FIELDS = ("id,name,status,effective_status,objective,daily_budget,lifetime_budget,budget_remaining,"
                   "start_time,stop_time")
METRIC_FIELDS = ("spend", "impressions", "reach", "frequency", "clicks", "ctr", "cpc", "cpm", "actions",
                 "cost_per_action_type")
LEVEL_FIELDS = {
    "account": ("account_id", "account_name", "account_currency"),
    "campaign": ("campaign_id", "campaign_name"),
    "adset": ("campaign_id", "campaign_name", "adset_id", "adset_name"),
    "ad": ("campaign_id", "campaign_name", "adset_id", "adset_name", "ad_id", "ad_name"),
}
BREAKDOWNS = {
    "none": {}, "day": {"time_increment": 1}, "week": {"time_increment": 7}, "month": {"time_increment": "monthly"},
    "age": {"breakdowns": "age"}, "gender": {"breakdowns": "gender"}, "age_gender": {"breakdowns": "age,gender"},
    "placement": {"breakdowns": "publisher_platform,platform_position"},
    "platform": {"breakdowns": "publisher_platform"}, "country": {"breakdowns": "country"},
    "device": {"breakdowns": "impression_device"},
}
ACCOUNT_STATUS = {1: "active", 2: "disabled", 3: "unsettled", 7: "pending_risk_review", 8: "pending_settlement",
                  9: "in_grace_period", 100: "pending_closure", 101: "closed", 201: "any_active", 202: "any_closed"}
# Budgets come in the currency's minor unit: cents, except these currencies (Meta's currency offsets)
NO_MINOR_UNIT = {"CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"}

MESSAGES = {
    "auth": "El token de Meta de la conexión {connection} no es válido o expiró: un administrador debe renovarlo.",
    "permission": "El token de Meta no tiene acceso a esa cuenta, campaña o dato.",
    "rate": "Meta está limitando las consultas en este momento. Intenta de nuevo en unos minutos.",
    "too_much": "Meta no puede devolver tantos datos de una vez: acorta el periodo o quita el desglose.",
    "bad_request": "Meta rechazó la consulta: revisa los ids y el periodo.",
    "unavailable": "Meta no respondió. Intenta de nuevo más tarde.",
}
NOT_CONNECTED = "Meta todavía no está conectado: falta el token en la conexión de la herramienta."


# --- Accounts --------------------------------------------------------------------------------------------

_cache: dict = {}
_cache_lock = threading.Lock()


def _account(row: dict, connection: str) -> dict:
    business = row.get("business") or {}
    return {
        "id": row.get("id") or f"act_{row.get('account_id')}", "name": row.get("name"),
        "currency": row.get("currency"), "timezone": row.get("timezone_name"),
        "status": ACCOUNT_STATUS.get(row.get("account_status"), str(row.get("account_status"))),
        "business": business.get("name"), "connection": connection,
    }


def _graph(ctx_config: dict, secret: dict) -> Graph:
    return Graph(secret.get("token") or "", secret.get("app_secret"), ctx_config.get("api_version") or DEFAULT_VERSION)


def _list_accounts(graph: Graph, connection: str, token: str, version: str) -> list[dict]:
    key = (connection, hashlib.sha256(token.encode()).hexdigest(), version)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > time.monotonic():
            return hit[1]
    try:
        rows, _ = graph.paged("me/adaccounts", {"fields": ACCOUNT_FIELDS}, limit=2000)
    except GraphError as e:  # a token without business_management can't read the business name
        if e.kind not in ("permission", "bad_request"):
            raise
        rows, _ = graph.paged("me/adaccounts", {"fields": ACCOUNT_FIELDS.replace(",business{id,name}", "")},
                              limit=2000)
    accounts = [_account(r, connection) for r in rows]
    with _cache_lock:
        _cache[key] = (time.monotonic() + ACCOUNTS_CACHE_SECONDS, accounts)
    return accounts


def _error(e: GraphError, connection: str | None = None) -> CapabilityError:
    code = {"rate": "rate_limited", "unavailable": "failed", "auth": "not_available"}.get(e.kind, "tool_error")
    return CapabilityError(code, f"meta: {e}", message=MESSAGES[e.kind].format(connection=connection or "?"))


def _normalize(account_id: str) -> str:
    return account_id if account_id.startswith("act_") else f"act_{account_id}"


def accounts(ctx: ToolContext) -> tuple[dict, list]:
    """{account id: (account, graph)} of every readable account (narrowed by config ad_accounts), and the
    problems of connections that failed (an expired token on one Business Manager doesn't stop the rest)."""
    connections = ctx.secrets()
    if not connections:
        raise CapabilityError("not_available", "meta_ads: no connection", message=NOT_CONNECTED)
    version = ctx.config.get("api_version") or DEFAULT_VERSION
    allowed = {_normalize(a) for a in ctx.config.get("ad_accounts") or []}
    found, problems, last_error = {}, [], None
    for name, secret in connections:
        if not secret.get("token"):
            problems.append({"connection": name, "error": NOT_CONNECTED})
            continue
        graph = _graph(ctx.config, secret)
        try:
            for account in _list_accounts(graph, name, secret["token"], version):
                if (not allowed or account["id"] in allowed) and account["id"] not in found:
                    found[account["id"]] = (account, graph)
        except GraphError as e:
            if e.kind == "rate":
                raise _error(e, name) from None
            last_error = (e, name)
            problems.append({"connection": name, "error": MESSAGES[e.kind].format(connection=name)})
    if not found and last_error:
        raise _error(*last_error) from None
    return found, problems


def select(ctx: ToolContext, account_ids: list | None) -> tuple[list, list]:
    """The accounts a call covers: the ones named, or all of them (at most MAX_ACCOUNTS)."""
    available, problems = accounts(ctx)
    if account_ids:
        wanted = [_normalize(a) for a in account_ids]
        unknown = [a for a in wanted if a not in available]
        if unknown:
            raise CapabilityError("bad_arguments", "unknown ad accounts", message=(
                f"Estas cuentas publicitarias no están disponibles: {', '.join(unknown[:10])}. "
                "Usa list_ad_accounts para ver las disponibles."))
        return [available[a] for a in wanted], problems
    chosen = list(available.values())
    if len(chosen) > MAX_ACCOUNTS:
        raise CapabilityError("bad_arguments", "too many ad accounts", message=(
            f"Hay {len(chosen)} cuentas publicitarias: indica account_ids (como máximo {MAX_ACCOUNTS})."))
    return chosen, problems


# --- Insights --------------------------------------------------------------------------------------------


def _number(value, kind=float):
    try:
        return kind(float(value))
    except (TypeError, ValueError):
        return None


def metrics(row: dict) -> dict:
    out = {}
    for name in ("spend", "ctr", "cpc", "cpm", "frequency"):
        if row.get(name) is not None:
            out[name] = _number(row[name])
    for name in ("impressions", "reach", "clicks"):
        if row.get(name) is not None:
            out[name] = _number(row[name], int)
    for name in ("actions", "cost_per_action_type"):
        values = {a.get("action_type"): _number(a.get("value")) for a in row.get(name) or [] if a.get("action_type")}
        if values:
            top = sorted(values.items(), key=lambda kv: -(kv[1] or 0))[:MAX_ACTIONS]
            out[name] = dict(top)
    return out


def _filters(campaign_ids: list | None, name_contains: str | None) -> list | None:
    filters = []
    if campaign_ids:
        filters.append({"field": "campaign.id", "operator": "IN", "value": campaign_ids})
    if name_contains:
        filters.append({"field": "campaign.name", "operator": "CONTAIN", "value": name_contains})
    return filters or None


def insights(graph: Graph, account_id: str, period: periods.Period, level: str, *, breakdown: str = "none",
             filters: list | None = None, limit: int = 500) -> tuple[list, bool]:
    fields = ",".join(LEVEL_FIELDS[level] + METRIC_FIELDS)
    params = {"level": level, "fields": fields, "time_range": {"since": period.since.isoformat(),
                                                               "until": period.until.isoformat()},
              "filtering": filters, **BREAKDOWNS[breakdown]}
    return graph.paged(f"{account_id}/insights", params, limit=limit)


def _row(raw: dict, level: str, breakdown: str) -> dict:
    row = {k: raw[k] for k in LEVEL_FIELDS[level] if k in raw and k != "account_currency"}
    if breakdown in ("day", "week", "month"):
        row["date_start"], row["date_stop"] = raw.get("date_start"), raw.get("date_stop")
    elif breakdown != "none":
        for key in BREAKDOWNS[breakdown]["breakdowns"].split(","):
            row[key] = raw.get(key)
    row.update(metrics(raw))
    return row


def totals(rows: list[dict]) -> dict:
    """Additive metrics summed and rates recomputed. Reach and frequency don't add up across rows."""
    spend = sum(r.get("spend") or 0 for r in rows)
    impressions = sum(r.get("impressions") or 0 for r in rows)
    clicks = sum(r.get("clicks") or 0 for r in rows)
    actions: dict = {}
    for r in rows:
        for name, value in (r.get("actions") or {}).items():
            actions[name] = actions.get(name, 0) + (value or 0)
    out = {"spend": round(spend, 2), "impressions": impressions, "clicks": clicks,
           "ctr": round(clicks / impressions * 100, 4) if impressions else None,
           "cpc": round(spend / clicks, 4) if clicks else None,
           "cpm": round(spend / impressions * 1000, 4) if impressions else None}
    if actions:
        out["actions"] = dict(sorted(actions.items(), key=lambda kv: -kv[1])[:MAX_ACTIONS])
    return out


def _per_account(chosen: list, work) -> tuple[list, list]:
    """Runs work(account, graph) for each account, a few at a time. A refused account becomes an entry in
    `errors`; an expired token or throttling stops the whole call."""
    results, errors = [], []

    def one(item):
        account, graph = item
        try:
            return account, work(account, graph), None
        except GraphError as e:
            if e.kind in ("auth", "rate", "unavailable"):
                raise _error(e, account["connection"]) from None
            return account, None, MESSAGES[e.kind]

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for account, value, problem in pool.map(one, chosen):
            if problem:
                errors.append({"account_id": account["id"], "error": problem})
            else:
                results.append((account, value))
    return results, errors


def _period(value: dict | None, default: str = "last_30_days") -> periods.Period:
    try:
        return periods.resolve(value, default=default, max_days=INSIGHTS_MAX_DAYS)
    except ValueError as e:
        raise CapabilityError("bad_arguments", "bad period", message=f"Periodo no válido: {e}") from None


def _row_limit(args: dict, ctx: ToolContext) -> int:
    return max(1, min(int(args.get("limit") or 200), int(ctx.limits.get("max_rows") or MAX_ROWS), MAX_ROWS))


def _header(account: dict) -> dict:
    return {"account_id": account["id"], "account_name": account["name"], "currency": account["currency"],
            "timezone": account["timezone"]}


def _with_problems(out: dict, problems: list, errors: list) -> dict:
    if problems:
        out["connection_problems"] = problems
    if errors:
        out["account_errors"] = errors
    return out


# --- Operations -----------------------------------------------------------------------------------------


def list_ad_accounts(args: dict, ctx: ToolContext) -> dict:
    available, problems = accounts(ctx)
    rows = [a for a, _ in available.values() if args.get("include_closed") or a["status"] not in ("closed", "any_closed")]
    rows.sort(key=lambda a: (a["business"] or "", a["name"] or ""))
    return _with_problems({"accounts": rows}, problems, [])


def _budget(value, currency):
    amount = _number(value)
    if amount is None:
        return None
    return amount if currency in NO_MINOR_UNIT else round(amount / 100, 2)


def list_campaigns(args: dict, ctx: ToolContext) -> dict:
    chosen, problems = select(ctx, args.get("account_ids"))
    status = args.get("status") or "all"
    limit = _row_limit(args, ctx)
    filters = []
    if status != "all":
        filters.append({"field": "effective_status", "operator": "IN",
                        "value": ["ACTIVE"] if status == "active" else ["PAUSED", "CAMPAIGN_PAUSED"]})
    if args.get("name_contains"):
        filters.append({"field": "name", "operator": "CONTAIN", "value": args["name_contains"]})

    def work(account, graph):
        rows, more = graph.paged(f"{account['id']}/campaigns",
                                 {"fields": CAMPAIGN_FIELDS, "filtering": filters or None}, limit=limit)
        campaigns = [{
            "id": r.get("id"), "name": r.get("name"), "status": r.get("effective_status") or r.get("status"),
            "objective": r.get("objective"), "start_time": r.get("start_time"), "stop_time": r.get("stop_time"),
            "daily_budget": _budget(r.get("daily_budget"), account["currency"]),
            "lifetime_budget": _budget(r.get("lifetime_budget"), account["currency"]),
            "budget_remaining": _budget(r.get("budget_remaining"), account["currency"]),
        } for r in rows]
        return {**_header(account), "campaigns": campaigns, "more_not_shown": more}

    results, errors = _per_account(chosen, work)
    return _with_problems({"accounts": [value for _, value in results]}, problems, errors)


def account_summary(args: dict, ctx: ToolContext) -> dict:
    period = _period(args.get("period"))
    chosen, problems = select(ctx, args.get("account_ids"))

    def work(account, graph):
        rows, _ = insights(graph, account["id"], period, "account", limit=1)
        return metrics(rows[0]) if rows else {}

    results, errors = _per_account(chosen, work)
    per_account = [{**_header(account), **values, "has_data": bool(values)} for account, values in results]
    by_currency: dict = {}
    for row in per_account:
        by_currency.setdefault(row["currency"], []).append(row)
    return _with_problems({
        "period": period.as_dict(), "accounts": per_account,
        "totals_by_currency": {c: totals(rows) for c, rows in by_currency.items()},
    }, problems, errors)


def campaign_stats(args: dict, ctx: ToolContext) -> dict:
    period = _period(args.get("period"))
    level = args.get("level") or "campaign"
    breakdown = args.get("breakdown") or "none"
    limit = _row_limit(args, ctx)
    chosen, problems = select(ctx, args.get("account_ids"))
    filters = _filters(args.get("campaign_ids"), args.get("name_contains"))

    def work(account, graph):
        raw, more = insights(graph, account["id"], period, level, breakdown=breakdown, filters=filters, limit=limit)
        rows = [_row(r, level, breakdown) for r in raw]
        if breakdown not in ("day", "week", "month"):
            rows.sort(key=lambda r: -(r.get("spend") or 0))
        return {**_header(account), "rows": rows, "more_not_shown": more}

    results, errors = _per_account(chosen, work)
    return _with_problems({"period": period.as_dict(), "level": level, "breakdown": breakdown,
                           "accounts": [value for _, value in results]}, problems, errors)


COMPARED = ("spend", "impressions", "reach", "clicks", "ctr", "cpc", "cpm")


def _change(a, b) -> dict:
    out = {}
    for name in COMPARED:
        x, y = a.get(name), b.get(name)
        if x is None and y is None:
            continue
        entry = {"a": x, "b": y}
        if x is not None and y is not None:
            entry["change"] = round(x - y, 4)
            entry["change_pct"] = round((x - y) / y * 100, 2) if y else None
        out[name] = entry
    return out


def compare_periods(args: dict, ctx: ToolContext) -> dict:
    period_a = _period(args.get("period_a"), default="last_month")
    period_b = _period(args["period_b"]) if args.get("period_b") else periods.previous(period_a)
    level = args.get("level") or "account"
    chosen, problems = select(ctx, args.get("account_ids"))
    filters = _filters(args.get("campaign_ids"), args.get("name_contains"))
    limit = _row_limit(args, ctx)
    key = "account_id" if level == "account" else "campaign_id"

    def work(account, graph):
        a, _ = insights(graph, account["id"], period_a, level, filters=filters, limit=limit)
        b, _ = insights(graph, account["id"], period_b, level, filters=filters, limit=limit)
        rows_a = {r.get(key): r for r in a}
        rows_b = {r.get(key): r for r in b}
        compared = []
        for item in list(rows_a) + [k for k in rows_b if k not in rows_a]:
            ra, rb = rows_a.get(item) or {}, rows_b.get(item) or {}
            entry = {key: item}
            if level == "campaign":
                entry["campaign_name"] = ra.get("campaign_name") or rb.get("campaign_name")
            entry["metrics"] = _change(metrics(ra), metrics(rb))
            compared.append(entry)
        compared.sort(key=lambda e: -((e["metrics"].get("spend") or {}).get("a") or 0))
        return {**_header(account), "rows": compared}

    results, errors = _per_account(chosen, work)
    return _with_problems({"period_a": period_a.as_dict(), "period_b": period_b.as_dict(), "level": level,
                           "accounts": [value for _, value in results]}, problems, errors)


def check(config: dict, secret: dict | None) -> str:
    """Health check of one connection: the token works and how many ad accounts it reads."""
    if not secret or not secret.get("token"):
        raise RuntimeError("Falta el token")
    graph = _graph(config, secret)
    try:
        me = graph.get("me", {"fields": "id,name"})
        rows, more = graph.paged("me/adaccounts", {"fields": "id"}, limit=2000)
    except GraphError as e:
        raise RuntimeError(MESSAGES[e.kind].format(connection="")) from None
    return f"Conectado como {me.get('name') or me.get('id')}: {len(rows)}{'+' if more else ''} cuentas publicitarias"


# --- Schemas ---------------------------------------------------------------------------------------------

ACCOUNT_IDS = {"type": "array", "maxItems": MAX_ACCOUNTS, "uniqueItems": True,
               "items": {"type": "string", "pattern": ACCOUNT_PATTERN, "maxLength": 24},
               "description": "Cuentas publicitarias (act_123...). Sin indicar: todas las disponibles."}
CAMPAIGN_IDS = {"type": "array", "maxItems": 50, "uniqueItems": True,
                "items": {"type": "string", "pattern": ID_PATTERN, "maxLength": 25}}
NAME_CONTAINS = {"type": "string", "minLength": 1, "maxLength": 100,
                 "description": "Solo campañas cuyo nombre contiene este texto."}
LIMIT = {"type": "integer", "minimum": 1, "maximum": MAX_ROWS, "description": "Máximo de filas por cuenta (200 por defecto)."}


def _schema(properties: dict, required: tuple = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


CONFIG_SCHEMA = {
    "type": "object",
    "properties": {
        "api_version": {"type": "string", "pattern": r"^v[0-9]{2,3}\.0$"},
        # Empty or missing: every account the connections' tokens can read
        "ad_accounts": {"type": "array", "maxItems": 500, "uniqueItems": True,
                        "items": {"type": "string", "pattern": ACCOUNT_PATTERN}},
    },
    "additionalProperties": False,
}

TOOL = register(NativeTool(
    key=KEY, name="Meta Ads",
    description=("Métricas de anuncios de Meta (Facebook e Instagram) de solo lectura: cuentas, campañas, "
                 "gasto, impresiones, alcance, clics, CTR, CPC, CPM y resultados. Montos en la moneda de cada "
                 "cuenta; fechas en la zona horaria de cada cuenta."),
    data_class="internal", config_schema=CONFIG_SCHEMA, default_config={"api_version": DEFAULT_VERSION},
    check=check,
    operations=(
        NativeOperation(
            "list_ad_accounts", "Lista las cuentas publicitarias de Meta disponibles (id, nombre, moneda, zona "
            "horaria, estado, empresa).", list_ad_accounts,
            _schema({"include_closed": {"type": "boolean", "description": "Incluir cuentas cerradas."}})),
        NativeOperation(
            "list_campaigns", "Lista campañas (estado, objetivo, presupuesto, fechas) de una o varias cuentas.",
            list_campaigns,
            _schema({"account_ids": ACCOUNT_IDS, "status": {"type": "string", "enum": ["active", "paused", "all"]},
                     "name_contains": NAME_CONTAINS, "limit": LIMIT})),
        NativeOperation(
            "account_summary", "Resumen por cuenta en un periodo: gasto, impresiones, alcance, frecuencia, "
            "clics, CTR, CPC, CPM, acciones y costo por acción, con totales por moneda.", account_summary,
            _schema({"period": periods.SCHEMA, "account_ids": ACCOUNT_IDS})),
        NativeOperation(
            "campaign_stats", "Métricas por campaña, conjunto de anuncios o anuncio en un periodo, con desglose "
            "opcional por día, semana (bloques de 7 días desde el inicio), mes, edad, género, ubicación, "
            "plataforma, país o dispositivo.", campaign_stats,
            _schema({"period": periods.SCHEMA, "account_ids": ACCOUNT_IDS, "campaign_ids": CAMPAIGN_IDS,
                     "name_contains": NAME_CONTAINS, "level": {"type": "string", "enum": ["campaign", "adset", "ad"]},
                     "breakdown": {"type": "string", "enum": list(BREAKDOWNS)}, "limit": LIMIT})),
        NativeOperation(
            "compare_periods", "Compara dos periodos por cuenta o por campaña (valores, diferencia y % de "
            "cambio). Sin period_b, compara con el periodo anterior de la misma duración.", compare_periods,
            _schema({"period_a": periods.SCHEMA, "period_b": periods.SCHEMA, "account_ids": ACCOUNT_IDS,
                     "level": {"type": "string", "enum": ["account", "campaign"]}, "campaign_ids": CAMPAIGN_IDS,
                     "name_contains": NAME_CONTAINS, "limit": LIMIT}, required=("period_a",))),
    ),
))
