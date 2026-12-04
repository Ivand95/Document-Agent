-- Saved chat conversations: a user can have several per agent and reconnect to them (conversations/).
-- The title and the state (the questions and answers the agent remembers) are encrypted by the app with
-- CAPABILITY_SECRET_KEY; requirements hold only keys and versions (models, capabilities, features).
-- Their attachments are kept, encrypted, in the private Storage bucket `chat-files`.
-- Deny by default: RLS on, no policies; only the service role (the API) reads and writes.
-- Idempotent: safe to re-run.

create table if not exists @@schema@@.conversations (
  id uuid primary key,
  user_id uuid not null references @@schema@@.users (id) on delete cascade,
  agent_key text not null check (agent_key in ('documents', 'audio', 'reports')),
  title_ciphertext text not null,
  state_ciphertext text not null,
  requirements jsonb not null default '{}'::jsonb check (jsonb_typeof(requirements) = 'object'),
  attachment_ids jsonb not null default '[]'::jsonb check (jsonb_typeof(attachment_ids) = 'array'),
  message_count integer not null default 0 check (message_count >= 0),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index if not exists conversations_user_idx on @@schema@@.conversations (user_id, agent_key, last_used_at desc);
create index if not exists conversations_last_used_idx on @@schema@@.conversations (last_used_at);
alter table @@schema@@.conversations enable row level security;

-- The private bucket for their attachments (only where Supabase Storage exists, e.g. not in a bare Postgres).
-- A different CHAT_FILES_BUCKET must be created by hand, private.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('chat-files', 'chat-files', false)
    on conflict (id) do nothing;
  end if;
end;
$$;
