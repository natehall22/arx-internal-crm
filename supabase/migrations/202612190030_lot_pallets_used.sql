-- Pallets used on a lot job (2026-12-19, Nathan; Precision Maintenance sod crews). Additive and nullable only. NOT applied by the builder.
--
-- Sold pallets stay where they are (lot_work_lines, unit 'pallet'). What the crew actually laid is ONE number per lot job, so it
-- lives on the job itself (production_jobs), not on a work line: a lot's sod can be several lines (sizes, add-ons) but the crew
-- counts pallets on the ground once. Record only: nothing here changes a price, an invoice or a commission.
--   pallets_used           pallets actually laid (0 allowed = "none used"); NULL = nobody has entered it
--   pallets_used_note      short why ("corner lot", "ditch took 2")
--   pallets_used_by        the CRM user who entered it (users.id; RESTRICT like every users.id reference); NULL when a crew link entered it
--   pallets_used_by_label  who, in words ("Smith Sod Crew" for a crew link, a person's name otherwise): shown on the job page
--   pallets_used_at        when it was last entered
-- Written only by lib/lot-pallets-db.ts (writeLotPalletsUsed); every change also writes a production_job_changes row.
--
-- Deploy: apply any time (before or after the code). Before it is applied the code hides the field and never errors.
-- Rollback: ALTER TABLE public.production_jobs DROP COLUMN pallets_used_at, DROP COLUMN pallets_used_by_label, DROP COLUMN pallets_used_by, DROP COLUMN pallets_used_note, DROP COLUMN pallets_used;

BEGIN;

ALTER TABLE public.production_jobs
  ADD COLUMN IF NOT EXISTS pallets_used numeric(7,2) NULL CHECK (pallets_used IS NULL OR (pallets_used >= 0 AND pallets_used <= 10000)),
  ADD COLUMN IF NOT EXISTS pallets_used_note text NULL CHECK (pallets_used_note IS NULL OR char_length(pallets_used_note) <= 300),
  ADD COLUMN IF NOT EXISTS pallets_used_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS pallets_used_by_label text NULL CHECK (pallets_used_by_label IS NULL OR char_length(pallets_used_by_label) <= 120),
  ADD COLUMN IF NOT EXISTS pallets_used_at timestamptz NULL;

COMMIT;
