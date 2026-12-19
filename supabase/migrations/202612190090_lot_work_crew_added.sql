-- Crew-added lot work (2026-12-19, Nathan; new-construction lots). Additive and nullable only. NOT applied by the builder.
--
-- On a builder's lot the crew lead decides in the field that a house needs more (extra plants, another pallet of sod, more mulch).
-- The crew adds the item from the lot's own price list on the crew phone page; no customer signature, the office bills it to the
-- builder with the rest of the lot's work. The line itself is an ordinary lot_work_lines row (price from the lot's list on the
-- server, the crew never sees it); these columns only say WHO in the field added it, and carry the crew's short note.
--   crew_sub_id  the crew (sub_contractors.id) whose phone link added the line; NULL = added in the office
--   crew_label   the crew's name at the time ("Smith Sod Crew"): shown as "Added by crew · <name>"
--   note         optional short note ("corner lot needed 2 more")
--   client_key   the phone's key for ONE add attempt (reused on a retry after a lost answer): a second insert with the same key
--                hits the unique index below and the writer returns the line already made, never a second one
-- Written only by lib/lot-work-db.ts (addLotWorkLine with a crew actor). A crew may change / remove ONLY its own line, on the day it
-- added it, while it is not on an invoice (conditional update on crew_sub_id + line_date + invoice_id IS NULL).
--
-- Deploy: apply any time. Before it is applied the crew "Add item" answers "needs a database update" and the office card shows no tag;
-- nothing else changes (every read of these columns is separate and tolerant).
-- Rollback: DROP INDEX public.lot_work_lines_crew_key; ALTER TABLE public.lot_work_lines DROP COLUMN client_key, DROP COLUMN note, DROP COLUMN crew_label, DROP COLUMN crew_sub_id;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.lot_work_lines
  ADD COLUMN IF NOT EXISTS crew_sub_id uuid NULL REFERENCES public.sub_contractors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS crew_label text NULL CHECK (crew_label IS NULL OR char_length(crew_label) BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS note text NULL CHECK (note IS NULL OR char_length(note) <= 300),
  ADD COLUMN IF NOT EXISTS client_key text NULL CHECK (client_key IS NULL OR char_length(client_key) BETWEEN 8 AND 64);

CREATE INDEX IF NOT EXISTS lot_work_lines_crew ON public.lot_work_lines (org_id, crew_sub_id, line_date) WHERE crew_sub_id IS NOT NULL AND removed_at IS NULL;

-- One line per add attempt (lot_work_lines is new and small; a plain CREATE INDEX inside the transaction is fine).
CREATE UNIQUE INDEX IF NOT EXISTS lot_work_lines_crew_key ON public.lot_work_lines (job_id, crew_sub_id, client_key) WHERE client_key IS NOT NULL;

COMMIT;
