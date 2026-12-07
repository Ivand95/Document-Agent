-- Agent prompts (WP14): the editable instructions of each agent (documents, reports, assistant, audio),
-- versioned, with optional instructions per role (role_addenda: {"<role key>": "<text>"}) and the starter
-- prompts the chat shows as buttons (starter_prompts: [{"text": "...", "roles": ["<role key>", ...]}],
-- roles empty = everyone). The rest of each system prompt (the safety rules, the JSON fields the code reads,
-- the report plan and tool loop) stays fixed in code (agents/common/prompts.py).
-- A version never changes after it is saved; agent_prompt_active points at the one each agent uses (no row:
-- the wording in the code). Version 1 of each agent is that wording (source 'builtin', synced at start-up).
-- Deny by default: RLS on, no policies; only the service role (the API) reads and writes.
-- Idempotent: safe to re-run.

create table if not exists @@schema@@.agent_prompt_versions (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null check (agent_key in ('documents', 'reports', 'assistant', 'audio')),
  version integer not null check (version >= 1),
  instructions text not null check (length(instructions) between 20 and 20000),
  role_addenda jsonb not null default '{}'::jsonb check (jsonb_typeof(role_addenda) = 'object'),
  starter_prompts jsonb not null default '[]'::jsonb check (jsonb_typeof(starter_prompts) = 'array'),
  notes text check (notes is null or length(notes) <= 2000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  source text not null default 'admin' check (source in ('admin', 'builtin')),
  created_by_user uuid references @@schema@@.users (id) on delete set null,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (agent_key, version)
);
create index if not exists agent_prompt_versions_agent_idx on @@schema@@.agent_prompt_versions (agent_key, version);
alter table @@schema@@.agent_prompt_versions enable row level security;

create or replace function @@schema@@.agent_prompt_versions_immutable()
returns trigger
language plpgsql
set search_path = @@schema@@, public
as $$
begin
  raise exception 'an agent prompt version cannot change after it is saved' using errcode = '23514';
end;
$$;

drop trigger if exists agent_prompt_versions_immutable on @@schema@@.agent_prompt_versions;
create trigger agent_prompt_versions_immutable before update on @@schema@@.agent_prompt_versions
  for each row execute function @@schema@@.agent_prompt_versions_immutable();

revoke all on function @@schema@@.agent_prompt_versions_immutable() from public;

create table if not exists @@schema@@.agent_prompt_active (
  agent_key text primary key check (agent_key in ('documents', 'reports', 'assistant', 'audio')),
  version_id uuid not null references @@schema@@.agent_prompt_versions (id) on delete restrict,
  activated_by text not null,
  activated_at timestamptz not null default now()
);
alter table @@schema@@.agent_prompt_active enable row level security;

-- Editing, activating and rolling back agent prompts: a new admin area for the admins
insert into @@schema@@.permissions (subject_type, subject_id, resource_type, resource_id, action, effect)
select 'role', r.id, p.resource_type, p.resource_id, p.action, 'allow'
from (values
  ('admin', 'admin_area', 'agent_prompts', 'admin')
) as p (role_key, resource_type, resource_id, action)
join @@schema@@.roles r on r.key = p.role_key
on conflict (subject_type, subject_id, resource_type, resource_id, action) do nothing;
