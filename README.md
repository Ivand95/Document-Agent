# Document Handler Agent
A RAG enriched chatbot for Cooperativa Barcelona.

# Requirements
- Python 3.13+
- uv

# Installation
```sh
$ git clone <repository_directory> <local_respository_name>
$ uv venv
$ source .venv/bin/activate or .venv/Scripts/activate

$ cd <local_repository_name>
$ cp env.example .env

## ... fill .env.local accordingly ...

$ uv run uvicorn main:app --app-dir app --reload
```

## Layout

`app/` is the import root (it is on `PYTHONPATH` in the Dockerfile, the jobs and the tests), so modules
import each other as `from core.config import ...`.

```
app/
  main.py         FastAPI app: lifespan, middleware, routers
  api/            routers: auth, chat (HTTP + WebSocket), me, admin/{ingestion,users,rbac,audit,capabilities};
                  deps.py holds the auth and permission dependencies (require(action, type, id))
  core/           config, security (JWT, sessions), llm, prompt_safety
  agents/         common/rag.py, documents/graph.py, audio/graph.py (LangGraph pipelines)
  integrations/   m365.py (Microsoft login and Graph profile)
  users/          users registered by their Microsoft 365 login
  rbac/           roles, permissions and audit log: evaluation (model.py), data (service.py), bootstrap CLI
  capabilities/   registry of tools, MCP servers and CLIs (registry.py), the gateway every call goes through
                  (gateway.py), encrypted connection secrets, native tools shipped in capabilities/tools/
  ingestion/      SharePoint sync, document and audio indexers, ingestion panel state, nightly window
  db/             db_setup.py and SQL migrations
  models/         pydantic request/response schemas
jobs/indexing.py  indexer service entry point
```

## Running the API:

```bash
$ uv run uvicorn main:app --app-dir app --reload
```

## Running Indexer:

```bash
$ uv run python jobs/indexing.py                          # indexer service (nightly window)
$ PYTHONPATH=app uv run python -m ingestion.indexer       # manual document indexing
$ PYTHONPATH=app uv run python -m db.db_setup --check     # check the Supabase setup
```

## Access control (RBAC)

Users are registered by their first Microsoft 365 login. What they may do comes from roles: the ones that
follow from their department or position (`/admin/rbac/mappings`, e.g. `GR -` -> `manager`), the
`everyone` role `employee`, and roles given by hand. Migration 0005 seeds the rules that were hard-coded
before (department -> document category, managers, Tecnología as admin), so nothing changes on deploy.
Deny by default; an explicit deny beats an allow; a user's own permissions override their roles'.

```bash
$ PYTHONPATH=app uv run python -m rbac.cli grant-super-admin persona@cooperativa.com  # after their first login
$ PYTHONPATH=app uv run python -m rbac.cli effective persona@cooperativa.com          # why they can/can't
```

## Chat attachments

In the documents chat users can attach files and ask about them, alone or together with the internal
documents. Allowed: PDF, DOCX, XLSX, PPTX (read with Docling, OCR off unless `CHAT_ATTACHMENT_PDF_OCR`),
TXT, MD, CSV, and PNG/JPG images (sent to the chat model as images). It needs `use` on the feature
`chat_attachments` (migration 0013 grants it to everyone through `employee`; a deny rule turns it off for a
role or user).

1. `POST /chat/attachments?filename=informe.pdf` with the file's bytes as the body → `201` with
   `{id, filename, kind, size_bytes, chars, truncated, removed_sections, expires_at}`. Errors: 413 (too
   big), 415 (type not allowed, or content that doesn't match the extension), 422 (no readable text, a
   damaged or protected file), 429 (too many live attachments), 503 (busy).
2. Name it in a message: WebSocket frame `{"message": "...", "attachments": ["<id>"]}` (it stays in the
   conversation; every answer lists the conversation's files in `attachments`, and `content.attachments`
   says which ones the answer used), or `"attachments"` in the body of `POST /chat`.
3. `GET /chat/attachments` lists the user's files and the limits; `DELETE /chat/attachments/{id}` removes one.

An upload not yet used in a conversation lives only in the API's memory, for its owner, and is gone after
`CHAT_ATTACHMENT_TTL_MINUTES` without use or on a restart. Once a conversation uses it, it is also kept,
encrypted, with the conversation in the private Storage bucket (see Chat conversations) until the
conversation is deleted; removing it with `DELETE /chat/attachments/{id}` takes it out of its conversations
too. Long files are cut into pieces and the ones most
relevant to each question are sent (about 12k tokens). Their text is untrusted data: pieces with
instructions aimed at the model are removed at upload (`removed_sections`), and file names and content are
never logged.

## Chat conversations

Each user can keep several conversations per agent (documents, calls, reports) and go back to them.

- A conversation is saved after its first answer, then after every answer: its title and state (the
  questions and answers the agent remembers) encrypted with `CAPABILITY_SECRET_KEY` in the `conversations`
  table (migration 0016), and its attachments, encrypted, in the private Storage bucket `chat-files`
  (`CHAT_FILES_BUCKET`; migration 0016 creates `chat-files`, another name must be created by hand, private).
  Without `CAPABILITY_SECRET_KEY` nothing is saved and conversations end with their socket, as before.
- At most `CHAT_MAX_CONVERSATIONS_PER_AGENT` (default 3) saved conversations per agent: a new one is refused
  (`code: conversation_limit`, with the list) until the user deletes one or one expires.
- With no question for `CHAT_CONVERSATION_SLEEP_MINUTES` (default 30) a conversation sleeps: it leaves memory
  and is loaded again by its next question or reconnect. It is deleted, with its attachments,
  `CHAT_CONVERSATION_DELETE_HOURS` (default 48) after its last question or reconnect.
- `GET /chat/conversations?agent=documents` lists them (title, dates, `delete_at`, messages, attachments,
  awake or sleeping; never the content); `DELETE /chat/conversations/{id}` deletes one. To reconnect, add
  `"conversation_id"` to the socket's auth frame; `ready` then carries the `history`, the conversation's
  `attachments` and `warnings`. One socket per conversation: opening it elsewhere closes the old one.
- A reconnect is refused (`code: conversation_unavailable`) when the user can no longer use a model,
  capability or feature the conversation used (e.g. a revoked tool, a disabled model, attachments turned
  off). A capability at a newer version, or a changed chat model, only adds a warning.
- Awake conversations are per API process; their saved state is shared through the database. When rotating
  `CAPABILITY_SECRET_KEY`, keep the old key listed for `CHAT_CONVERSATION_DELETE_HOURS` (conversations are not
  re-encrypted by `rotate-secrets`).

## Capabilities (tools, MCP servers, CLIs)

Everything an agent can call is registered in `capabilities` (migration 0006) and managed from
`/admin/capabilities` (admin area `capabilities`, held by the `admin` role). A call runs only if the
capability is enabled, the user has `use` on it in the permission matrix (resource type `capability`), the
operation is on its whitelist and enabled, it is marked read-only, and its arguments match the schema.
Everything new starts disabled. Native tools are Python modules in `app/capabilities/tools/` (or packages
with a `coop_agent.tools` entry point) and are copied into the registry at start-up. Secrets are encrypted
with `CAPABILITY_SECRET_KEY` and never returned by the API.

```bash
$ PYTHONPATH=app uv run python -m capabilities.cli generate-key   # value for CAPABILITY_SECRET_KEY
$ PYTHONPATH=app uv run python -m capabilities.cli list
$ PYTHONPATH=app uv run python -m capabilities.cli rotate-secrets # after putting a new key first
```

## LLM models and OpenRouter

The calls agent and the retrieval helpers (query rewrite, rerank) use OpenAI (`CHAT_MODEL`,
`LIGHT_MODEL`). The documents and report agents and admin-built tools call models from an allowlist
managed at `/admin/models` (migration 0007), through `providers/gateway.py`,
which checks: the model is enabled, the user has `use` on it (resource type `model`, id
`openrouter:<vendor>/<model>`), the data it would read is at or below its `max_data_class`, and the
user's monthly budget (`llm_budget_usd_month` in the permission's constraints). OpenRouter needs
`OPENROUTER_ENABLED=true`, the provider enabled and its key set from the panel. Discovered models start
disabled, capped at `internal` data, with `data_collection: "deny"`; raising either is super_admin-only.
Every LLM call, including the core agents', is recorded in `llm_usage` (tokens and cost, never content).
`GET /admin/models/usage?group_by=user_id` adds each user's `name` and `email` (null for a deleted user).

### Models per agent

The documents and report agents (and the assistant, which uses both) answer with the first of these the
user may use for the conversation's data (`providers/agent_models.py`, migration 0019):

1. the user's own choice: `GET /me/models` lists the models they may pick per agent, `PUT /me/models/{agent}`
   `{"model": "provider:model_id"}` sets it, `DELETE` clears it;
2. the default an admin set for the user's department, then for one of their roles (by role key):
   `GET/PUT /admin/agent-models`, `DELETE /admin/agent-models/{id}` (`admin` on the `models` area);
3. the agent's model in the environment (`DOCUMENTS_AGENT_MODEL`, `REPORTS_AGENT_MODEL`).

A default or a choice never grants a model: the user needs `use` on it. The documents agent's environment
default is the exception: it stays open to everyone with the documents agent, as before (an explicit deny
still refuses it). A model that can't read the conversation's data class is skipped for that answer and the
answer says so. Data classes of what the chat sends: document chunks `DOC_DATA_CLASS` (default `internal`,
per category `DOC_CATEGORY_DATA_CLASSES`), attachments `ATTACHMENT_DATA_CLASS` (default `sensitive`), tool
outputs their capability's. Images in attachments only go to models marked `supports_vision`.

### MCP servers

Register an MCP server at `/admin/capabilities` (kind `mcp`, Streamable HTTP URL; stdio only for
executables in `CAPABILITY_BIN_DIR`). Its credentials go in a connection: a token (`auth_type` `token`),
or OAuth (`auth_type` `oauth`, then `POST /admin/capabilities/connections/{id}/oauth/start` and consent in
the popup; tokens are stored encrypted and refreshed on their own). `POST /admin/capabilities/{id}/discover`
copies the server's tools into the whitelist: they start disabled and not read-only, and a whitelisted tool
whose description or schema changes upstream is disabled again. In a chat, users can switch off the MCP
servers they were given for that conversation (`GET /me/mcps`; WebSocket frames `{"type": "mcps"}` and
`{"type": "mcp_toggle", "key": ..., "enabled": false}`; `disabled_mcps` in `POST /chat`).
The client only connects to the URL's host and the hosts in config `extra_hosts` (e.g. an OAuth
authorization server on another host, up to 5): every request is checked, OAuth discovery, token refreshes
and redirects included, and redirects are never followed. Link-local (169.254.x.x, the cloud metadata
service), multicast and reserved addresses are refused as URLs.

### Meta Ads (read-only)

Meta comes as the native tool `meta_ads`: account and campaign listings, account summaries, campaign,
ad set and ad statistics with breakdowns, and period comparisons from the Marketing API Insights endpoint
(GET requests only). Periods are resolved in America/Santo_Domingo (`REPORTS_TZ`).

1. In each Business Manager, the app owner creates a **system user with the Employee role**, assigns it
   the ad accounts, and generates a token for the company's Meta app with `ads_read` and
   `business_management` only (no `ads_management`). Admin-role system users don't work with Meta's MCP,
   and with a read-only token Meta itself refuses writes.
2. At `/admin/capabilities`, add one connection per Business Manager to `meta_ads` (`auth_type` `token`,
   secret `{"token": "..."}`, plus `"app_secret"` if the app requires app secret proof). Check it from the
   panel: it reports how many ad accounts the token reads.
3. Enable the tool and the operations you want, and grant `use` on `meta_ads` in the matrix. Every ad
   account the tokens read is available; config `ad_accounts` narrows that list if needed. The data class
   is `internal` (ad performance, no member data).

Meta's hosted Ads MCP (`https://mcp.facebook.com/ads`) can be added too, as an MCP capability with config
`{"url": "https://mcp.facebook.com/ads", "guard": "meta_ads"}` and a token connection (the same kind of
token, plus the `ads_mcp_management` permission). Discovery then marks Meta's read tools read-only, and the
guard refuses every other tool, even one enabled by mistake (`integrations/meta/mcp_guard.py`).
`GET /admin/capabilities/guards` lists the guards a capability may name in `config.guard`. A guard checks
the arguments of every call as soon as it is set; the read-only marking it gives discovery only applies to
tools discovered afterwards. Saving an unknown guard name is refused (422). Any capabilities admin may add
a guard where there was none; changing or removing one is `super_admin`-only.

### GoHighLevel (read-only)

GoHighLevel comes as the native tool `gohighlevel` (HighLevel API, `Version: v3`; GET only, plus the three
searches HighLevel runs as POST): sub-accounts and users, customers (contacts) with filters, the customer
wallet per user (`customers_by_user`), pipeline summaries, conversation statistics (with optional response
times), email and social campaign statistics, and `read`, a generic read over an allowlist of GET endpoints
(contacts' tasks/notes/appointments, calendars and events, custom fields, tags, form and survey submissions,
invoices, transactions, orders, products, email campaigns, social accounts...). Data class `sensitive`
(contacts are personal data).

1. In each sub-account whose data is wanted: Settings → Private Integrations → new token with only
   `*.readonly` scopes (contacts, conversations, conversations/message, opportunities, users, locations,
   emails/campaigns, emails/stats, socialplanner/account, socialplanner/statistics, plus those of the `read`
   operations you want). HighLevel documents contacts, conversations and opportunities for sub-account
   tokens only, so an agency token alone isn't enough.
2. At `/admin/capabilities`, add one connection per sub-account to `gohighlevel` (`auth_type` `token`,
   secret `{"token": "...", "location_id": "..."}`). Optionally add the agency's token too (secret
   `{"token": "...", "company_id": "..."}`, scopes `locations.readonly`, `users.readonly`): `list_locations`
   then shows every sub-account and which ones still have no token. Check each connection from the panel.
3. Enable the tool and the operations you want, and grant `use` on `gohighlevel` in the matrix. Config
   `locations` narrows the sub-accounts; `api_version` changes the `Version` header.

HighLevel's hosted MCP server can be added too, as an MCP capability with config
`{"url": "https://services.leadconnectorhq.com/mcp/openai/v2/", "guard": "gohighlevel"}` and an OAuth
connection (it signs in with OAuth only). Its `execute_operation` can run writes, so the guard
(`integrations/ghl/mcp_guard.py`) lets it run only operations whose id is a read (get, list, search...) with
no write verb, and refuses every other tool.

### Web search (Tavily)

Web search comes as the native tool `web_search` (`capabilities/tools/web_search.py`), on for every employee:
the first start-up sync adds it **enabled** (with its operation `search`), and migration 0022 grants `use`
on it to the role `employee`. It stays hidden until a key is set: at `/admin/capabilities`, add a connection
to `web_search` (`auth_type` `token`, secret `{"token": "tvly-..."}`) and check it from the panel, or set
`TAVILY_API_KEY`. To turn it off: disable the capability, or add a deny rule for a role or user.

- **Documents chat** (documents agent and the assistant's documents path, `agents/common/web.py`): next to
  the query rewrite, a light model decides from the user's last question alone whether it needs public
  information from the web (news, regulations, published rates, other institutions, or an explicit "search
  the web") and writes the query. Results go to the answer model as untrusted data after the document chunks;
  internal documents prevail. The answer's `web_sources` lists the pages it used (URLs from the tool's output,
  never written by the model), as `[{title, url}]`, for the chat to show as links under the answer (the chat
  shows links in the model's text as plain text). The chat UI doesn't show them yet.
- **Report agent:** one more tool in its list.
- **What may leave the company:** a query is refused when it is written from data above the tool's config
  `max_input_data_class` (default `public`). In the documents chat the step is skipped once the conversation
  has carried internal documents (`history_data_class`) or has attachments; report runs start at `internal`,
  so the report agent is offered the tool only after an admin raises that limit.
- Config: `search_depth` (`basic`/`advanced`), `max_results` (1–8, default 5), `include_domains`,
  `exclude_domains`. Every call is audited like any capability call (the query, never the results); the
  results' data class is `public`.

### SQL databases (MSSQL and PostgreSQL, read-only)

Each database is a capability of kind `sql` (`POST /admin/capabilities`, migration 0020), with config
`{"dialect": "mssql", "host": "sql01", "database": "Coop", "schemas": ["rpt"]}` (`dialect` is `mssql` or
`postgres` and can't change after creation; also `port` (1433 / 5432 by default), `encryption`
off/request/require (plus verify_full for PostgreSQL), `read_only_intent`, `isolation`
read_uncommitted/read_committed/snapshot, `timeout_seconds`, `lock_timeout_ms`, `max_rows`,
`masked_columns`, `notes`) and one connection of auth type `dsn` with secret
`{"username": ..., "password": ...}`. Ask the DB owners for a login that can only read the allowed
schemas and run the reporting procedures or functions (pymssql: SQL logins, not Entra ID; psycopg 3 for
PostgreSQL). A PostgreSQL capability can't point at the app's own database (any `*.supabase.co` /
`*.supabase.com` host, or the host, port and database of `SUPABASE_DB_URL`). Its operations:
- `list_tables`, `describe_table` and `run_query` (created with it, disabled). `run_query` runs SQL written by
  the model; only users with the feature `sql_free_query` see or call it. Every query goes through the guard
  (`capabilities/sql/guard.py`, sqlglot in the capability's dialect): one SELECT on the allowed schemas, no
  INTO/EXEC/COPY/row locks, no locking table hints (only NOLOCK/READUNCOMMITTED/NOWAIT/READPAST) or
  `OPTION (...)`, none of the functions that reach outside the database or change the session (OPENROWSET,
  xp_...; pg_read_file, dblink, lo_*, pg_sleep, set_config, current_setting, nextval...), no system
  catalogs reached by an unqualified name (PostgreSQL `pg_*`, which resolve to pg_catalog; SQL Server's
  compatibility views like `sysobjects`, `syscomments`), no other database or linked server, with `TOP` /
  `LIMIT max_rows`. `tests/test_sql.py` fuzzes it (stacked statements, comments, case, CTEs, Unicode).
- Routines: `POST /admin/capabilities/{id}/discover` imports, from the allowed schemas, SQL Server stored
  procedures as `proc.<schema>.<name>` (OUTPUT, table-valued and binary parameters are skipped) and
  PostgreSQL functions as `func.<schema>.<name>` (called as `SELECT * FROM schema.name(arg => $1, ...)`;
  overloaded functions and INOUT/VARIADIC arguments are skipped and listed in `skipped`, volatile ones are
  listed in `volatile` for the reviewer). PostgreSQL procedures (`CALL`) aren't supported. They arrive
  disabled and not read-only; **only a super_admin** marks one read-only, and only then can it be enabled.
  A routine whose parameters change goes back to disabled.
- Saved queries: `POST /admin/capabilities/{id}/operations` with `operation: "query.<name>"`, `sql` (a SELECT
  with `@parameters` in SQL Server or `:parameters` in PostgreSQL) and the `arg_schema` of those
  parameters; checked by the guard, always read-only.
Every call runs in a transaction that is always rolled back. In PostgreSQL it is also a `READ ONLY`
transaction with `statement_timeout` and `lock_timeout`, and parameters are bound server-side (`$1`...).
A SQL Server procedure that commits or ends that transaction is disabled at once (audited as
`operation.update` by `system`). Permissions: `use` on the capability, narrowed by the constraints
`operations`, `schemas` and `max_rows`. Columns in `masked_columns` come back as `****` unless the user has
the feature `sql_unmasked_columns`.

### CLI tools

A CLI capability (kind `cli`) is an executable in `CAPABILITY_BIN_DIR` (config `executable`: a name,
never a path). Each operation is added by hand with an argument schema and a command template, e.g.
`["insights", "--account", "{account}", ["--since={since}"]]`: the first part is fixed, `{x}` stands for
an argument, and a list is an optional group left out when its argument isn't given. Every argument the
template uses must be bounded by its schema (`enum`, `pattern` with `maxLength`, `format: date`,
numbers, booleans): no free text reaches a command line. Programs run without a shell, in a fresh
temporary directory, with a minimal environment (config `env`, plus secrets mapped from the connection
with `env_from_connection`), time, memory and output limits, and never as root
(`CAPABILITY_RUN_AS_USER`).

### Code tools

Tool admins (role `tool_admin`) upload a zip at `POST /admin/code-tools/upload` (body: the zip): `tool.yaml`
(key, name, description, data_class, input/output schema, timeout, memory, optional `llm` model, tests)
and `handler.py` with `def run(args, ctx)`. The package is validated and its tests run in the separate
`tool_runner/` service (no app secrets, no internet, no database routes; `ctx.llm` is answered from each
test's `llm_responses`). A version becomes active only when another tool admin approves it, and a version
whose code has risky imports or calls (`os`, `subprocess`, `eval`, dunder attributes...: the review
warnings) only when a `super_admin` approves it (`report.super_admin_required`). A version left pending
because the runner was down is tested again automatically `CODE_TOOLS_RETRY_AFTER_SECONDS` (300) after
its upload or last attempt, up to `CODE_TOOLS_MAX_RETRIES` (3) times (audited as `code_tool.test` by
`system`); after that, by hand with `POST /admin/code-tools/versions/{id}/test`. Every upload
is a new version, and `POST /admin/code-tools/{id}/rollback` returns to an earlier approved one. At run time
`ctx.llm` goes back through the app's model gateway with a short-lived per-run token. Only the approved
version runs: at run time the app checks again that the active version is approved, belongs to the tool
and that its files still match their hash. In the runner, each run's directory is inside `RUNS_DIR`
(docker-compose: a root-owned tmpfs, mode 1733, so a tool can't list or change it to find other runs), the
runner process is marked not dumpable (a tool can't read its token through `/proc`), and a tool has at most
`RUN_MAX_PROCESSES` (64) processes. The runner's
libraries are `tool_runner/requirements.txt` (empty: standard library only, until the list is agreed).
For testing, `ALLOW_SUPER_ADMIN_SELF_APPROVAL=true` lets a `super_admin` approve or reject their own
upload (migration 0015: the version is marked `self_approved`, also in the audit log). The API refuses to
start in production with it on.

### Prompt tools

Admins with the `prompt_tools` admin area (roles `admin`, `tool_admin`; migration 0008) build tools
without code at `/admin/prompt-tools`: a Jinja2 template (sandboxed; every value it prints is wrapped
as `<dato>…</dato>` untrusted data), an input schema, an optional output schema, an allowlisted model and
a data class (what the tool may receive and returns, at most its model's `max_data_class`). A tool starts
disabled and can be enabled only after a successful test run (`POST /admin/prompt-tools/{id}/test`) of
its current version; changing its content needs it disabled and makes a new version. Users need `use`
on the tool (resource type `capability`) and on its model. The editor's model picker reads
`GET /admin/prompt-tools/models` (the enabled allowlist models: ref, name, provider, max_data_class,
supports_json_schema).

### Skills

A skill (WP13) is a package of instructions and resources that teaches the agent a procedure, in
Anthropic's format: a folder with `SKILL.md` (YAML frontmatter `name`, `description`, optional `title`,
`required_capabilities`, `output_formats`, `model`, then the instructions in Markdown) plus templates,
saved queries and references (text files, and xlsx/docx/pptx/pdf/images/fonts as binary templates). Skills
never contain code: scripts, executables, macro-enabled Office files, links and hidden files are refused.

Tool admins (role `tool_admin`, admin area `skills`; migration 0014) upload a zip at
`POST /admin/skills/upload`. The first upload creates the skill disabled, with that version active; later
uploads are new versions activated with `POST /admin/skills/versions/{id}/activate` (also how an earlier
version is restored; `POST /admin/skills/{id}/rollback` takes a version number). Every required capability
must exist, and the skill's data class is the most restricted of theirs (at least `internal`). Enable the
skill in `/admin/capabilities` and grant it like any capability (resource type `capability`, action `use`).
Skills in `app/capabilities/skills/builtin/<folder>/` are synced at start-up (none ship yet).

A user sees a skill (`GET /me/skills`, and the agent's prompt) only when it is enabled and granted and
every required capability is one they can already call: a skill never grants access. Agents (WP12) get
`load_skill` and `read_skill_file` from `capabilities/skills/runtime.py`; loading is checked again and
audited.

## Report agent

`/ws/chat/reports` (same protocol as `/ws/chat`) answers report requests with the tools the user may
already call. It needs `use` on the agent `reports` (only `super_admin` has it by default: grant it in the
permission matrix) and on its model, `REPORTS_AGENT_MODEL` (default `openai:<CHAT_MODEL>`), which must be
in the model allowlist with tools and JSON schema support. A skill's own `model` replaces it when the user
may use that model.

Each request: guard → plan (period, metrics, format, a skill that fits, or one clarifying question) →
tool-calling loop over only the user's tools (gateway checks, models never see tools above their data
class) → verify (every figure must appear in the tool output it cites; every query must cover the period
asked for; one correction round, then anything unverified is flagged in the answer) → render → answer with
sources (tool, operation and period of each output). Tool outputs stay in the API's memory for an hour
under a `result_id`; the model sees a preview. While it works the socket sends
`{"type": "progress", "stage", "content"}` frames; the answer adds `sources`, `unverified`, `file`,
`format` and `skill`. Attachments are data too: each document attachment is kept like a tool output, so its
figures are verified and it is listed as a source.

The model is the user's reports model (see "Models per agent"); `REPORTS_AGENT_MODEL` is the default.

Limits per role, in the constraints of the `use` permission on the agent: `reports_per_hour` (default 30,
counted per API process) and `max_tool_calls` (default 12, at most 40). Rows are limited per tool
(`max_rows` on the capability permission).

### Report files

A user can ask for the report as a file: `md`, `csv`, `xlsx`, `pdf`, `html` or `pptx` ("en Excel", "como
presentación"...). The plan picks the format; the answer then carries
`file: {file_id, filename, format, extension, size_bytes, url, expires_at}` and says so in its text.

- **Numbers come from the tools, not the model.** The model writes the text and key figures, and says
  where each table is (`result_id` + a path in the tool output, e.g. `accounts[].campaigns`, plus the
  columns and their Spanish labels) and how to chart it (bar, line or pie over a table's columns). The rows
  are read from the whole tool outputs (`reports/tables.py`). A table or chart that can't be built is
  left out and noted in the file and the chat.
- **Every file has** the title, who asked, when, the period, the key figures, the text, the tables,
  anything unverified, notes, and the sources (tool, operation, period, filters).
- **Formats:**
  - `md`: Markdown.
  - `csv`: UTF-8 with BOM, one table; several tables come as a zip.
  - `xlsx`: typed cells, frozen and filtered headers, native charts, and a "Fuentes" sheet.
  - `pdf`: reportlab. It needs no system libraries; the text uses the DejaVu fonts shipped with matplotlib.
  - `html`: one self-contained page. Everything is escaped, there is no script, and its CSP blocks
    loading anything.
  - `pptx`: 16:9 slides with native, editable charts and tables.
- **Long tables are cut in some formats, with a note:** md, pdf, html and pptx show their first rows (pptx
  also only the first 8 columns, pdf the first 10). xlsx and csv hold the whole table, up to 10,000 rows.
- **Branding:** `REPORT_BRAND_NAME` (default "Cooperativa Barcelona") and `REPORT_BRAND_COLOR` (a
  `#RRGGBB` color). No logo yet (Q10).
- **Storage:** the file is encrypted with `CAPABILITY_SECRET_KEY` in the private bucket `reports`
  (`REPORTS_BUCKET`, created by migration 0017), at `<user_id>/<id>`. Titles are encrypted too.
  - Files are deleted after `REPORT_RETENTION_DAYS` (default 30).
  - A file over `REPORT_MAX_FILE_MB` (default 25) is not kept: the report stays in the chat.
  - Without `CAPABILITY_SECRET_KEY`, no files are made and reports are answered in the chat.
- **API:** files are downloaded only through the API, never from a bucket URL.
  - `GET /reports`: the user's reports, each with the `conversation_id` of the chat conversation it was
    generated in (migration 0018; null for older ones). `GET /reports?conversation_id=<id>` lists only
    that conversation's. Reports outlive their conversation (no foreign key).
  - `GET /reports/{id}/download`: the file, as an attachment with `nosniff` and a sandbox CSP. Send the
    `Authorization` header (fetch it into a blob).
  - `DELETE /reports/{id}`: deletes the report.
  - These need `use` on the reports agent; a user only sees their own reports.
  - Admins of the new `reports` admin area (role `admin`) can list a user's reports with
    `GET /admin/reports?user_id=` and download any of them. Each such download is audited
    (`report.download`).

## Assistant (documents and reports in one chat)

`/ws/chat/assistant` (same protocol) is one conversation with both agents, for users with `use` on either.
Each message: guard → route (one model call picks documents, report, a clarifying question or a short
reply, and writes the search query or the report plan; only the paths the user has are offered) → the
documents agent's retrieve and answer, or the report agent's steps → answer. The answer adds `mode`
(`documents`: `content` is the documents answer object with its references; `reports`: Markdown plus the
report fields; `chat`) and `models`. Attachments work on both paths; the reports-per-hour limit counts
report turns only. Saved conversations use the agent key `assistant`; documents and reports conversations
saved earlier stay on `/ws/chat` and `/ws/chat/reports`.

## Agent prompts

Admins (admin area `agent_prompts`, role `admin`; migration 0021) edit the instructions of each agent
(`documents`, `reports`, `assistant`, `audio`) at `/admin/agent-prompts`. Only the wording is editable:
persona, tone and domain rules, extra instructions per role (`role_addenda`: `{"<role key>": "<text>"}`)
and the starter prompts the chat shows as buttons (`starter_prompts`: `["...", {"text": "...", "roles":
["manager"]}]`, no roles = everyone). The system prompt is always put together in code in this order:
instructions → the user's role addenda → the agent's fixed rules (the JSON fields the code reads, the
report plan and tool loop, the attachment rules) → skills → the safety rules, last. Version 1 of each
agent is the wording in the code, stored at start-up, so nothing changes until an admin activates another
version.
- `POST /admin/agent-prompts/{agent}/versions` saves a new version (inactive unless `activate: true`); a
  version never changes afterwards.
- `GET /admin/agent-prompts/versions/{id}/preview?roles=manager` shows the whole system prompt and the
  starter prompts for those roles.
- `POST /admin/agent-prompts/versions/{id}/try` (`{"message": "..."}`) answers one question with that
  version, as the admin (their permissions, models, data and limits), without saving a conversation.
- `POST /admin/agent-prompts/versions/{id}/activate` makes it active (an earlier version: a rollback).
  Running chats pick it up within `CAPABILITY_CACHE_SECONDS`.
- `uv run python evals/run_evals.py --prompt-version <id>` runs the golden questions with a documents
  version before activating it.
Creating, trying and activating are audited (`agent_prompt.*`; never the question). Users get their
starter prompts from `GET /me/starter-prompts` (per agent they may use). If the database can't be read,
the agents use the wording in the code.

## Running Agent in the console:

```bash
$ PYTHONPATH=app uv run python -m agents.documents.graph  # documents
$ PYTHONPATH=app uv run python -m agents.audio.graph      # calls
```

The console uses the old department rule for document categories (CLI_DEPARTMENT, CLI_POSITION), not RBAC.

## Running tests:

```bash
$ APP_ENV=test uv run pytest tests -q
```

pytest is in the `dev` dependency group, which `uv sync` and `uv run` install by default. Add
`--continue-on-collection-errors` to keep going past a test file that can't be imported (e.g. docling
missing on this machine).

