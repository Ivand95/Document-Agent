-- Skills (WP13): packages of instructions and resources (SKILL.md, templates, saved queries) that teach an
-- agent a procedure. A skill is a capability of kind `skill`; each upload is a new version whose content
-- never changes afterwards. The capability's config points at the active version
-- (capabilities.config.active_version_id). Skills hold no code: they never grant access to the
-- capabilities their instructions use (each one is still checked for the user on every call).
-- Idempotent: safe to re-run.

create table if not exists @@schema@@.skill_versions (
  id uuid primary key default gen_random_uuid(),
  capability_id uuid not null references @@schema@@.capabilities (id) on delete cascade,
  version integer not null check (version >= 1),
  frontmatter jsonb not null check (jsonb_typeof(frontmatter) = 'object'),
  -- SKILL.md without its frontmatter
  body text not null check (length(body) between 1 and 100000),
  -- {"SKILL.md": "<text>", "templates/report.xlsx": "base64:<data>", ...}: checked by the app on upload
  files jsonb not null check (jsonb_typeof(files) = 'object'),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  source text not null default 'upload' check (source in ('upload', 'builtin')),
  -- Warnings for the admin (never user data)
  report jsonb not null default '{}'::jsonb check (jsonb_typeof(report) = 'object'),
  uploaded_by_user uuid references @@schema@@.users (id) on delete set null,
  uploaded_by text not null,
  uploaded_at timestamptz not null default now(),
  unique (capability_id, version)
);
create index if not exists skill_versions_capability_idx on @@schema@@.skill_versions (capability_id, version);
alter table @@schema@@.skill_versions enable row level security;

create or replace function @@schema@@.skill_versions_immutable()
returns trigger
language plpgsql
set search_path = @@schema@@, public
as $$
begin
  if new.files is distinct from old.files or new.frontmatter is distinct from old.frontmatter
     or new.body is distinct from old.body or new.sha256 is distinct from old.sha256
     or new.capability_id is distinct from old.capability_id or new.version is distinct from old.version
     or new.source is distinct from old.source or new.uploaded_by_user is distinct from old.uploaded_by_user
     or new.uploaded_by is distinct from old.uploaded_by then
    raise exception 'a skill version cannot change after upload' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists skill_versions_immutable on @@schema@@.skill_versions;
create trigger skill_versions_immutable before update on @@schema@@.skill_versions
  for each row execute function @@schema@@.skill_versions_immutable();

revoke all on function @@schema@@.skill_versions_immutable() from public;

-- Uploading, activating and rolling back skills: a new admin area for the tool admins
insert into @@schema@@.permissions (subject_type, subject_id, resource_type, resource_id, action, effect)
select 'role', r.id, p.resource_type, p.resource_id, p.action, 'allow'
from (values
  ('tool_admin', 'admin_area', 'skills', 'admin')
) as p (role_key, resource_type, resource_id, action)
join @@schema@@.roles r on r.key = p.role_key
on conflict (subject_type, subject_id, resource_type, resource_id, action) do nothing;
