-- The chat conversation each report was generated in (null: generated outside a saved conversation, or
-- before this migration). No foreign key: conversations are deleted after CHAT_CONVERSATION_DELETE_HOURS,
-- while their reports are kept for REPORT_RETENTION_DAYS. Lets the chat list a conversation's reports
-- (GET /reports?conversation_id=).
-- Idempotent: safe to re-run.

alter table @@schema@@.reports add column if not exists conversation_id uuid;
create index if not exists reports_conversation_idx on @@schema@@.reports (user_id, conversation_id, created_at desc);
