-- Job checklists with super sign-off (2026-12-22, redesign phase 3; owner decisions in docs/rules/jobs-and-production.md "Job checklist").
--
-- 1. production_jobs.job_checklist jsonb NULL: the job's ONE checklist, [{ label, done, kind?, by?, at?, signoff? }] — the visit
--    checklist's item shape (lib/visit-checklist.ts) with the optional job fields. NULL = nobody has changed it yet: the job shows the
--    templates of its trades (orgs.settings.jobChecklists, no column). Written ONLY by lib/job-checklist-db.ts applyJobChecklistAction
--    (service role, compare-and-set on updated_at). Not secret (no price); field roles never read production_jobs.
-- 2. production_job_changes.source also allows 'checklist' (every tick / added item / sign-off is a job History line). The constraint
--    is replaced NOT VALID: existing rows already pass the narrower list, nothing is scanned.
--
-- Additive, nullable. The code runs before this is applied: the checklist is hidden everywhere and its writes answer 503.
-- Rollback: ALTER TABLE production_jobs DROP COLUMN job_checklist; restore the source CHECK from 202612010040 (after deleting
-- rows with source 'checklist').

begin;
set local lock_timeout = '5s';

alter table public.production_jobs
  add column if not exists job_checklist jsonb null;

do $$ begin
  alter table public.production_jobs
    add constraint production_jobs_job_checklist_shape
    check (job_checklist is null or (jsonb_typeof(job_checklist) = 'array' and jsonb_array_length(job_checklist) <= 60)) not valid;
exception when duplicate_object then null; end $$;

comment on column public.production_jobs.job_checklist is
  'The job checklist (lib/job-checklist.ts): [{label, done, kind?, by?, at?, signoff?}]. NULL = not started (shows the trade templates). Written only by lib/job-checklist-db.ts.';

alter table public.production_job_changes drop constraint if exists production_job_changes_source_check;
alter table public.production_job_changes
  add constraint production_job_changes_source_check
  check (source in ('job_edit', 'status', 'schedule', 'cancel', 'uncancel', 'billing', 'owner', 'category', 'checklist')) not valid;

commit;
