-- Batch ingestion: a queue of files found in the source but not indexed yet (ingestion_pending),
-- and a "missing" marker for chunks whose source file disappeared (hidden from search, kept in the index).
-- metadata.source_status is 'active' (or absent) or 'missing'; 'missing' also sets metadata.missing_since.
-- Deny by default: RLS on, no policies; only the service role (the API and the indexer) uses it.
-- Idempotent: safe to re-run.

create table if not exists @@schema@@.ingestion_pending (
  kind text not null,
  path text not null,
  item_id text,
  folder text,
  name text,
  remote_modified timestamptz,
  failures int not null default 0,
  last_error text,
  updated_at timestamptz not null default now(),
  primary key (kind, path)
);
alter table @@schema@@.ingestion_pending enable row level security;

create index if not exists ingestion_pending_folder_name_idx
  on @@schema@@.ingestion_pending (kind, folder, name);

-- Marks the chunks of the given files (metadata.filepath) as missing or active again.
-- 'missing' keeps an existing missing_since; 'active' clears it. Returns the chunks updated.
create or replace function @@schema@@.set_source_status(kind text, paths text[], status text)
returns bigint
language plpgsql
set search_path = @@schema@@, public
as $$
declare
  updated bigint;
begin
  if status not in ('missing', 'active') then
    raise exception 'invalid status: %', status;
  end if;
  if kind = 'audio' then
    update @@schema@@.@@audio_table@@ t
    set metadata = case status
      when 'missing' then t.metadata || jsonb_build_object(
        'source_status', 'missing',
        'missing_since', coalesce(t.metadata->'missing_since', to_jsonb(now())))
      else (t.metadata - 'missing_since') || jsonb_build_object('source_status', 'active')
    end
    where t.metadata->>'filepath' = any(paths);
  elsif kind = 'docs' then
    update @@schema@@.@@docs_table@@ t
    set metadata = case status
      when 'missing' then t.metadata || jsonb_build_object(
        'source_status', 'missing',
        'missing_since', coalesce(t.metadata->'missing_since', to_jsonb(now())))
      else (t.metadata - 'missing_since') || jsonb_build_object('source_status', 'active')
    end
    where t.metadata->>'filepath' = any(paths);
  else
    raise exception 'invalid kind: %', kind;
  end if;
  get diagnostics updated = row_count;
  return updated;
end;
$$;

create or replace function @@schema@@.ingestion_pending_summary(kind text)
returns table (folder text, pending bigint, blocked bigint)
language sql
stable
set search_path = @@schema@@, public
as $$
  select p.folder, count(*)::bigint, (count(*) filter (where p.failures >= 3))::bigint
  from @@schema@@.ingestion_pending p
  where p.kind = ingestion_pending_summary.kind
  group by p.folder
  order by p.folder;
$$;

-- Search: same signatures as before, chunks of missing files are not returned.
drop function if exists @@schema@@.match_documents(@@vector_schema@@.vector, double precision, integer, text[]);

create function @@schema@@.match_documents(
  query_embedding @@vector_schema@@.vector(@@dim@@),
  match_threshold double precision default 0.5,
  match_count integer default 10,
  allowed_categories text[] default null
)
returns table (id bigint, content text, metadata jsonb, similarity double precision)
language plpgsql
stable
set search_path = @@schema@@, @@vector_schema@@, public
as $$
begin
  begin
    perform set_config('hnsw.iterative_scan', 'strict_order', true);
  exception when others then
    null;
  end;

  return query
  select d.id, d.content, d.metadata,
         (1 - (d.embedding <=> query_embedding))::double precision
  from @@schema@@.@@docs_table@@ d
  where allowed_categories is not null
    and d.metadata->>'category' = any(allowed_categories)
    and coalesce(d.metadata->>'source_status', 'active') <> 'missing'
    and 1 - (d.embedding <=> query_embedding) > match_threshold
  order by d.embedding <=> query_embedding
  limit match_count;
end;
$$;

drop function if exists @@schema@@.match_conversations(@@vector_schema@@.vector, double precision, integer, text, text, text);

create function @@schema@@.match_conversations(
  query_embedding @@vector_schema@@.vector(@@dim@@),
  match_threshold double precision default 0.2,
  match_count integer default 10,
  filter_extension text default null,
  filter_date text default null,
  filter_recipient text default null
)
returns table (id bigint, content text, metadata jsonb, similarity double precision)
language plpgsql
stable
set search_path = @@schema@@, @@vector_schema@@, public
as $$
begin
  begin
    perform set_config('hnsw.iterative_scan', 'strict_order', true);
  exception when others then
    null;
  end;

  return query
  select d.id, d.content, d.metadata,
         (1 - (d.embedding <=> query_embedding))::double precision
  from @@schema@@.@@audio_table@@ d
  where (filter_extension is null or d.metadata->>'extension' = filter_extension)
    and (filter_date is null or d.metadata->>'date_formatted' = filter_date)
    and (filter_recipient is null or d.metadata->>'phone_number' = filter_recipient)
    and coalesce(d.metadata->>'source_status', 'active') <> 'missing'
    and 1 - (d.embedding <=> query_embedding) > match_threshold
  order by d.embedding <=> query_embedding
  limit match_count;
end;
$$;
