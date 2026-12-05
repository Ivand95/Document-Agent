-- Models per agent (providers/agent_models.py) and the merged assistant chat.
--
-- Which model an agent (documents, reports) answers with, first match that the user may use for the
-- conversation's data:
--   1. the user's own choice (user_model_preferences), among the models they were allowed;
--   2. the default an admin set for their department (agent_model_defaults.department);
--   3. the default an admin set for one of their roles (agent_model_defaults.role_id, by role key);
--   4. the agent's model in the environment (DOCUMENTS_AGENT_MODEL, REPORTS_AGENT_MODEL).
-- Models are named "<provider>:<model_id>", like in permissions. A default or a choice never grants a
-- model: the user still needs `use` on it, and it must be allowed to read the conversation's data class.
--
-- Also: llm_models.supports_vision (images in chat attachments are only sent to models that read them),
-- and the `assistant` agent key for saved conversations of the merged chat (/ws/chat/assistant).
-- Deny by default: RLS on, no policies; only the service role (the API) reads and writes.
-- Idempotent: safe to re-run.

create table if not exists @@schema@@.agent_model_defaults (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null check (agent_key in ('documents', 'reports')),
  role_id uuid references @@schema@@.roles (id) on delete cascade,
  department text check (department is null or length(btrim(department)) between 1 and 200),
  model text not null check (length(model) between 3 and 200),
  created_at timestamptz not null default now(),
  created_by text not null default 'system',
  updated_at timestamptz,
  updated_by text,
  -- Exactly one scope: a role or a department
  check ((role_id is null) <> (department is null))
);
create unique index if not exists agent_model_defaults_role_idx
  on @@schema@@.agent_model_defaults (agent_key, role_id) where role_id is not null;
create unique index if not exists agent_model_defaults_department_idx
  on @@schema@@.agent_model_defaults (agent_key, lower(btrim(department))) where department is not null;
alter table @@schema@@.agent_model_defaults enable row level security;

create table if not exists @@schema@@.user_model_preferences (
  user_id uuid not null references @@schema@@.users (id) on delete cascade,
  agent_key text not null check (agent_key in ('documents', 'reports')),
  model text not null check (length(model) between 3 and 200),
  updated_at timestamptz not null default now(),
  primary key (user_id, agent_key)
);
alter table @@schema@@.user_model_preferences enable row level security;

-- Images go only to models that read them. Existing OpenAI models are marked as readers once, when the
-- column is added (OpenAI's chat models take images; an admin can switch it off per model).
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = '@@schema@@' and table_name = 'llm_models' and column_name = 'supports_vision') then
    alter table @@schema@@.llm_models add column supports_vision boolean not null default false;
    update @@schema@@.llm_models m set supports_vision = true
    from @@schema@@.llm_providers p
    where p.id = m.provider_id and p.key = 'openai';
  end if;
end;
$$;

-- Saved conversations of the merged chat (documents + reports in one conversation)
alter table @@schema@@.conversations drop constraint if exists conversations_agent_key_check;
alter table @@schema@@.conversations add constraint conversations_agent_key_check
  check (agent_key in ('documents', 'audio', 'reports', 'assistant'));
