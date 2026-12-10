-- Web search for everyone: `use` on the native tool `web_search` (capabilities/tools/web_search.py) for the
-- role `employee`, given to every active user. The tool itself is added enabled by the first start-up sync
-- (`enabled_on_add`); it runs once its Tavily key is set (a token connection, or TAVILY_API_KEY).
-- An admin turns it off for everyone by disabling the capability, or for a role or user with a deny rule.
-- Permissions name capabilities by key, so this grant can exist before the sync adds the tool.

insert into @@schema@@.permissions (subject_type, subject_id, resource_type, resource_id, action, effect)
select 'role', r.id, p.resource_type, p.resource_id, p.action, 'allow'
from (values
  ('employee', 'capability', 'web_search', 'use')
) as p (role_key, resource_type, resource_id, action)
join @@schema@@.roles r on r.key = p.role_key
on conflict (subject_type, subject_id, resource_type, resource_id, action) do nothing;
