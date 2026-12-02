-- Chat attachments: a new resource type, `feature`, for parts of an agent that can be switched per role or
-- user. Its first id is `chat_attachments` (attaching files in the documents chat). It is on for everyone
-- (role `employee`, given to every active user); an admin turns it off with a deny rule for a role or user,
-- or by removing this grant. super_admin gets every feature, like every other resource type.
-- Attachments themselves are never stored in the database (they are kept in the API's memory).

alter table @@schema@@.permissions drop constraint if exists permissions_resource_type_check;
alter table @@schema@@.permissions add constraint permissions_resource_type_check
  check (resource_type in ('capability', 'agent', 'admin_area', 'doc_category', 'model', 'feature'));

insert into @@schema@@.permissions (subject_type, subject_id, resource_type, resource_id, action, effect)
select 'role', r.id, p.resource_type, p.resource_id, p.action, 'allow'
from (values
  ('super_admin', 'feature', '*', 'use'), ('super_admin', 'feature', '*', 'configure'),
  ('super_admin', 'feature', '*', 'admin'),
  ('employee', 'feature', 'chat_attachments', 'use')
) as p (role_key, resource_type, resource_id, action)
join @@schema@@.roles r on r.key = p.role_key
on conflict (subject_type, subject_id, resource_type, resource_id, action) do nothing;
