-- Crew day flow (2026-12-19, Nathan: crew phone page follows the crew's desire paths). NOT applied by the builder; additive only.
--  1. crew_day_loads: "Pallets loaded on truck" — ONE row per company + crew + day, typed by the crew lead on the crew phone link
--     (End day shows loaded vs used = left on truck). Its own small table, not a column on crew_day_notes: that row is the office's note,
--     its `note` is NOT NULL and clearing the note DELETES the row, so a crew count stored there would vanish with an office edit.
--     Service role only (RLS on, no policies), like crew_day_notes.
--  2. time_entries.start_flag / start_distance_m: "Started away from the lot" (> 300 m from the lot) or "No location" (the phone gave
--     none), written once at a job clock-in when the company's "Flag job starts away from the lot" is on. Office-only (job labor card,
--     labor report). NULL = not checked (setting off, no lot location, or before this migration). Pay never reads them.
-- Before this migration: the load field is hidden on the phone (save answers "needs a database update"); start flags are skipped.
-- Rollback (nothing depends on them): DROP TABLE public.crew_day_loads;
--   ALTER TABLE public.time_entries DROP COLUMN start_flag, DROP COLUMN start_distance_m;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.crew_day_loads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  sub_id uuid NOT NULL REFERENCES public.sub_contractors(id) ON DELETE CASCADE,
  day date NOT NULL,
  pallets_loaded numeric(8, 2) NULL CHECK (pallets_loaded IS NULL OR (pallets_loaded >= 0 AND pallets_loaded <= 10000)),
  updated_by_label text NULL CHECK (updated_by_label IS NULL OR char_length(updated_by_label) <= 120),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crew_day_loads_once UNIQUE (org_id, sub_id, day)
);
ALTER TABLE public.crew_day_loads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crew_day_loads FROM anon, authenticated;

ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS start_flag text NULL;
ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS start_distance_m integer NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_entries_start_flag_check') THEN
    ALTER TABLE public.time_entries ADD CONSTRAINT time_entries_start_flag_check CHECK (start_flag IS NULL OR start_flag IN ('away', 'no_location')) NOT VALID;
  END IF;
END $$;
