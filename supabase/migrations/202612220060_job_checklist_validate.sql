-- Follow-up to 202612220020_job_checklist.sql (2026-12-22): validate the two constraints it added NOT VALID, in their own migration so the
-- scan runs without the ACCESS EXCLUSIVE lock of the ALTER that added them (VALIDATE takes SHARE UPDATE EXCLUSIVE: reads and writes go on).
-- Apply AFTER 202612220020. Not applied. Nothing in the code depends on it.
-- Rollback: nothing to undo (a validated constraint behaves the same for new rows).

begin;
set local lock_timeout = '5s';

alter table public.production_job_changes validate constraint production_job_changes_source_check;
alter table public.production_jobs validate constraint production_jobs_job_checklist_shape;

commit;
