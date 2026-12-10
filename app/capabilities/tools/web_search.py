"""Web search (Tavily): public pages for questions the internal documents don't cover.

It is meant for everyone: the first sync adds it enabled (`enabled_on_add`) and migration 0022 grants `use`
to the role `employee`. An admin can still switch it off, narrow it with a deny rule, or change its config.

The API key: a connection of auth type `token` with secret {"token": "tvly-..."} (set from the panel), or,
without one, the environment variable TAVILY_API_KEY.

What may leave the company: a search query is sent to Tavily, so the tool refuses queries written from data
above config `max_input_data_class` (default `public`): the caller says what the query was written from
(`input_data_class`). The documents agent writes the query from the user's question alone; the report agent
from its whole conversation, so there it only works while that conversation holds public data. Results are
public pages (data class `public`), and the gateway hands them to the model as untrusted data.
"""
import logging
import os

import httpx

from capabilities import registry
from capabilities.catalog import DATA_CLASSES, data_class_rank
from capabilities.gateway import CapabilityError
from capabilities.native import NativeOperation, NativeTool, ToolContext, register

log = logging.getLogger("capabilities")

KEY = "web_search"
ENDPOINT = "https://api.tavily.com/search"
TIMEOUT_SECONDS = 20
MAX_QUERY_CHARS = 400
MAX_RESULTS = 8
DEFAULT_RESULTS = 5
SNIPPET_CHARS = 1200
ENV_KEY = "TAVILY_API_KEY"

NOT_CONNECTED = ("La búsqueda web todavía no está configurada: falta la clave de Tavily en la conexión de la "
                 "herramienta.")
TOO_SENSITIVE = ("No puedo buscar en internet con datos internos o sensibles de esta conversación: la consulta "
                 "saldría de la cooperativa.")
MESSAGES = {
    "auth": "La clave de Tavily no es válida o expiró: un administrador debe renovarla.",
    "rate": "El buscador web está limitando las consultas o se agotó el plan. Intenta de nuevo más tarde.",
    "bad_request": "El buscador web rechazó la consulta.",
    "unavailable": "El buscador web no respondió. Intenta de nuevo más tarde.",
}

CONFIG_SCHEMA = {
    "type": "object",
    "properties": {
        "max_input_data_class": {"type": "string", "enum": list(DATA_CLASSES)},
        "search_depth": {"type": "string", "enum": ["basic", "advanced"]},
        "max_results": {"type": "integer", "minimum": 1, "maximum": MAX_RESULTS},
        "include_domains": {"type": "array", "items": {"type": "string", "maxLength": 253}, "maxItems": 50},
        "exclude_domains": {"type": "array", "items": {"type": "string", "maxLength": 253}, "maxItems": 50},
    },
    "additionalProperties": False,
}
DEFAULT_CONFIG = {"max_input_data_class": "public", "search_depth": "basic", "max_results": DEFAULT_RESULTS}

ARG_SCHEMA = {
    "type": "object",
    "properties": {
        "query": {"type": "string", "minLength": 2, "maxLength": MAX_QUERY_CHARS,
                  "description": "Lo que se busca en internet. Solo términos públicos: nunca nombres de socios, "
                                 "números de cuenta, cifras internas ni datos personales."},
        "max_results": {"type": "integer", "minimum": 1, "maximum": MAX_RESULTS},
        "topic": {"type": "string", "enum": ["general", "news"],
                  "description": "news para noticias recientes; general en otro caso."},
        "time_range": {"type": "string", "enum": ["day", "week", "month", "year"],
                       "description": "Solo resultados de ese periodo reciente (opcional)."},
    },
    "required": ["query"],
    "additionalProperties": False,
}


class SearchError(Exception):
    def __init__(self, kind: str, status: int | None = None):
        self.kind, self.status = kind, status
        super().__init__(f"{kind} (HTTP {status})" if status else kind)


def client_factory(timeout: float) -> httpx.Client:
    """Replaced in tests with an httpx.MockTransport client."""
    return httpx.Client(timeout=timeout)


def api_key(ctx_secrets) -> str | None:
    """The key of the first connection that has one, else TAVILY_API_KEY."""
    for _name, secret in ctx_secrets():
        if secret.get("token"):
            return secret["token"]
    return os.getenv(ENV_KEY) or None


def ready(capability) -> bool:
    """A key is set: TAVILY_API_KEY, or a connection that isn't disabled and has a secret. Until then the
    gateway hides the tool, so the agents don't spend a model call on a search that can't run."""
    if os.getenv(ENV_KEY):
        return True
    return any(c.get("has_secret") and c.get("status") != "disabled"
               for c in registry.list_connections(capability.id))


def search(key: str, query: str, *, max_results: int = DEFAULT_RESULTS, topic: str = "general",
           time_range: str | None = None, config: dict | None = None) -> list[dict]:
    """[{title, url, snippet, published_date}] from Tavily. Raises SearchError."""
    config = config or {}
    body = {"query": query, "max_results": max_results, "topic": topic,
            "search_depth": config.get("search_depth") or "basic",
            "include_answer": False, "include_raw_content": False, "include_images": False}
    if time_range:
        body["time_range"] = time_range
    for name in ("include_domains", "exclude_domains"):
        if config.get(name):
            body[name] = list(config[name])
    try:
        with client_factory(TIMEOUT_SECONDS) as client:
            response = client.post(ENDPOINT, json=body, headers={"Authorization": f"Bearer {key}"})
    except httpx.HTTPError as e:
        raise SearchError("unavailable") from e
    if response.status_code in (401, 403):
        raise SearchError("auth", response.status_code)
    if response.status_code in (429, 432, 433):  # 432/433: Tavily's plan and pay-as-you-go limits
        raise SearchError("rate", response.status_code)
    if 400 <= response.status_code < 500:
        raise SearchError("bad_request", response.status_code)
    if response.status_code >= 300:
        raise SearchError("unavailable", response.status_code)
    try:
        rows = response.json().get("results") or []
    except (ValueError, AttributeError):
        raise SearchError("unavailable", response.status_code) from None
    results = []
    for row in rows[:max_results]:
        url = str(row.get("url") or "")
        if not url.startswith(("https://", "http://")):
            continue
        results.append({"title": str(row.get("title") or "")[:300], "url": url[:2000],
                        "snippet": str(row.get("content") or "")[:SNIPPET_CHARS],
                        "published_date": row.get("published_date")})
    return results


def allows(config: dict, input_data_class: str) -> bool:
    """A query written from data of this class may be sent (config max_input_data_class, default public)."""
    limit = (config or {}).get("max_input_data_class") or "public"
    limit = limit if limit in DATA_CLASSES else "public"
    given = input_data_class if input_data_class in DATA_CLASSES else DATA_CLASSES[-1]
    return data_class_rank(given) <= data_class_rank(limit)


def run_search(args: dict, ctx: ToolContext) -> dict:
    if not allows(ctx.config, ctx.input_data_class):
        raise CapabilityError("data_class", f"web_search: input {ctx.input_data_class}", message=TOO_SENSITIVE)
    key = api_key(ctx.secrets)
    if not key:
        raise CapabilityError("not_available", "web_search: no API key", message=NOT_CONNECTED)
    limit = int(ctx.config.get("max_results") or DEFAULT_RESULTS)
    max_results = max(1, min(int(args.get("max_results") or limit), limit, MAX_RESULTS))
    try:
        results = search(key, args["query"].strip(), max_results=max_results, topic=args.get("topic") or "general",
                         time_range=args.get("time_range"), config=ctx.config)
    except SearchError as e:
        code = {"rate": "rate_limited", "auth": "not_available", "unavailable": "failed"}.get(e.kind, "tool_error")
        raise CapabilityError(code, f"web_search: {e}", message=MESSAGES[e.kind]) from None
    return {"query": args["query"].strip(), "results": results}


def check(config: dict, secret: dict | None) -> str:
    """The panel's connection check: one search with one result."""
    key = (secret or {}).get("token") or os.getenv(ENV_KEY)
    if not key:
        raise ValueError(NOT_CONNECTED)
    try:
        search(key, "Cooperativa", max_results=1, config=config)
    except SearchError as e:
        raise ValueError(MESSAGES[e.kind]) from None
    return "Tavily respondió correctamente."


TOOL = register(NativeTool(
    key=KEY,
    name="Búsqueda web",
    description="Busca en internet información pública y actual (noticias, normativa, datos publicados, otras "
                "entidades). No contiene información interna de la cooperativa.",
    operations=(
        NativeOperation(
            name="search",
            description="Busca páginas web públicas y devuelve título, URL y un extracto de cada una. Úsala solo "
                        "para información pública que no está en los datos internos; nunca pongas datos internos "
                        "o personales en la consulta.",
            handler=run_search,
            arg_schema=ARG_SCHEMA,
        ),
    ),
    data_class="public",
    risk="read",
    config_schema=CONFIG_SCHEMA,
    default_config=DEFAULT_CONFIG,
    check=check,
    enabled_on_add=True,
    ready=ready,
    accepts_input=lambda capability, input_data_class: allows(capability.config, input_data_class),
))
