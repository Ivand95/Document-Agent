-- Code tools (WP4b): admin-written Python, run by the separate tool-runner service. Each upload is a new
-- version: its files never change afterwards, it is validated and its manifest tests are run, and it can
-- only become active once a tool admin other than its uploader approves it. The capability's config
-- points at the active version (capabilities.config.active_version).
-- Idempotent: safe to re-run.

create table if not exists @@schema@@.code_tool_versions (
  id uuid primary key default gen_random_uuid(),
  capability_id uuid not null references @@schema@@.capabilities (id) on delete cascade,
  version integer not null check (version >= 1),
  manifest jsonb not null check (jsonb_typeof(manifest) = 'object'),
  -- {"handler.py": "<text>", ...}: text files only, checked by the app on upload
  files jsonb not null check (jsonb_typeof(files) = 'object'),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending'
    check (status in ('pending', 'failed', 'validated', 'approved', 'rejected')),
  -- Validation problems, review warnings (e.g. imports worth a look) and test results; never user data
  report jsonb not null default '{}'::jsonb check (jsonb_typeof(report) = 'object'),
  uploaded_by_user uuid references @@schema@@.users (id) on delete set null,
  uploaded_by text not null,
  uploaded_at timestamptz not null default now(),
  reviewed_by_user uuid references @@schema@@.users (id) on delete set null,
  reviewed_by text,
  reviewed_at timestamptz,
  review_note text check (length(review_note) <= 2000),
  unique (capability_id, version),
  -- Two people: whoever approves (or rejects) is never the uploader
  constraint code_tool_versions_two_people check (
    reviewed_by_user is null or uploaded_by_user is null or reviewed_by_user <> uploaded_by_user
  ),
  constraint code_tool_versions_reviewed check (
    status not in ('approved', 'rejected') or (reviewed_by is not null and reviewed_at is not null)
  )
);
create index if not exists code_tool_versions_capability_idx on @@schema@@.code_tool_versions (capability_id, version);
alter table @@schema@@.code_tool_versions enable row level security;

-- What was reviewed is what runs: the code, its manifest and its hash never change after upload
create or replace function @@schema@@.code_tool_versions_immutable()
returns trigger
language plpgsql
set search_path = @@schema@@, public
as $$
begin
  if new.files is distinct from old.files or new.manifest is distinct from old.manifest
     or new.sha256 is distinct from old.sha256 or new.capability_id is distinct from old.capability_id
     or new.version is distinct from old.version or new.uploaded_by_user is distinct from old.uploaded_by_user
     or new.uploaded_by is distinct from old.uploaded_by then
    raise exception 'a code tool version cannot change after upload' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists code_tool_versions_immutable on @@schema@@.code_tool_versions;
create trigger code_tool_versions_immutable before update on @@schema@@.code_tool_versions
  for each row execute function @@schema@@.code_tool_versions_immutable();

revoke all on function @@schema@@.code_tool_versions_immutable() from public;
