-- SQL databases (WP9 SQL Server, WP10 PostgreSQL: config.dialect): a capability kind `sql` (one per
-- database), and what each of its operations runs.
-- capability_operations.sql holds {"type": "list_tables" | "describe_table" | "run_query"} for the built-in
-- operations, {"type": "query", "text", "params", "tables"} for an admin's saved query, and
-- {"type": "procedure", "schema", "name", "params", "signature"} for a stored procedure (imported by
-- discovery; only a super_admin marks one read-only), or {"type": "function", "schema", "name", "params",
-- "volatility", "returns_set", "signature"} for a PostgreSQL function (the same rules). Null for every
-- other kind.
-- Two features, off unless granted (super_admin has every feature): `sql_free_query` (the model writes the
-- SELECT, operation run_query) and `sql_unmasked_columns` (see the columns in config masked_columns).
-- Idempotent: safe to re-run.

alter table @@schema@@.capabilities drop constraint if exists capabilities_kind_check;
alter table @@schema@@.capabilities add constraint capabilities_kind_check
  check (kind in ('tool', 'skill', 'cli', 'mcp', 'prompt_tool', 'code_tool', 'sql'));

alter table @@schema@@.capability_operations add column if not exists sql jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'capability_operations_sql_object'
      and conrelid = '@@schema@@.capability_operations'::regclass
  ) then
    alter table @@schema@@.capability_operations add constraint capability_operations_sql_object
      check (sql is null or jsonb_typeof(sql) = 'object');
  end if;
end $$;
