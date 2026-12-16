-- Sisu Phase 1 (2026-12-15, Nathan): contests use the SERVER's receipt time.
--
-- canvass_knocks.created_at is the knock time the phone sends (log_canvass_knock clamps it to now − 30 days ..
-- now + 5 min; the canvass route now caps it at 7 days back). A phone with its clock set back can place a knock in a
-- past window. Heats (threshold contests) must place a knock by when the server got it, so this adds that instant.
--
-- NOT APPLIED. The owner applies it. Additive and nullable:
--  - The column is added with NO default first, so every existing row stays NULL (their receipt time is unknown —
--    never stamped with the migration's time). Readers use created_at for a NULL row.
--  - Then the default is set, so every new knock (log_canvass_knock and the CSV import insert, which never name the
--    column) gets the server clock.
-- Code works before this is applied: lib/door-counts.ts `loadBoardDoors` falls back to created_at on the
-- missing-column error, so deploy order does not matter.
--
-- Index: heats read by (org_id, received_at). Plain CREATE INDEX takes a short write lock on canvass_knocks
-- (~12k rows today); run it off-hours, or as CREATE INDEX CONCURRENTLY outside a transaction.

ALTER TABLE public.canvass_knocks ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;
ALTER TABLE public.canvass_knocks ALTER COLUMN received_at SET DEFAULT NOW();

COMMENT ON COLUMN public.canvass_knocks.received_at IS
  'When the server received the knock (server clock). NULL for knocks logged before 2026-12-15. Contests (Sisu heats) window on this; screens use created_at (the knock time).';

CREATE INDEX IF NOT EXISTS idx_canvass_knocks_org_received
  ON public.canvass_knocks (org_id, received_at);

-- Rollback:
--   DROP INDEX IF EXISTS public.idx_canvass_knocks_org_received;
--   ALTER TABLE public.canvass_knocks DROP COLUMN IF EXISTS received_at;
