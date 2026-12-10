-- Reasoning effort per model (providers/effort.py).
--
-- An admin lists the effort levels a model accepts (reasoning_efforts, any of none, minimal, low, medium,
-- high, xhigh; empty: the model takes no effort and none is sent) and whether users may leave the effort to
-- the provider ("auto": no effort is sent). A user picks the effort per conversation; without a choice the
-- model's lowest level is used, and a level the model doesn't accept falls to the nearest one below it.
-- Idempotent: safe to re-run.

alter table @@schema@@.llm_models add column if not exists reasoning_efforts text[] not null default '{}';
alter table @@schema@@.llm_models add column if not exists reasoning_auto boolean not null default false;

alter table @@schema@@.llm_models drop constraint if exists llm_models_reasoning_efforts_check;
alter table @@schema@@.llm_models add constraint llm_models_reasoning_efforts_check
  check (reasoning_efforts <@ array['none', 'minimal', 'low', 'medium', 'high', 'xhigh']::text[]);
