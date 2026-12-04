-- Testing aid: with ALLOW_SUPER_ADMIN_SELF_APPROVAL=true (refused in production), a super_admin may review
-- (approve or reject) their own code tool upload. The two-person check stays: it accepts a review by the
-- uploader only when the version is marked self_approved, so every self-review is visible in the data.
-- Whether the reviewer is a super_admin and the setting is on is checked by the app.
-- Idempotent: safe to re-run.

alter table @@schema@@.code_tool_versions add column if not exists self_approved boolean not null default false;

alter table @@schema@@.code_tool_versions drop constraint if exists code_tool_versions_two_people;
alter table @@schema@@.code_tool_versions add constraint code_tool_versions_two_people check (
  reviewed_by_user is null or uploaded_by_user is null or reviewed_by_user <> uploaded_by_user or self_approved
);

-- self_approved is set only together with the review
alter table @@schema@@.code_tool_versions drop constraint if exists code_tool_versions_self_approved_reviewed;
alter table @@schema@@.code_tool_versions add constraint code_tool_versions_self_approved_reviewed check (
  not self_approved or status in ('approved', 'rejected')
);
