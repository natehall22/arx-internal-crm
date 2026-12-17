-- DB test for opportunities.closed_at (migration 202612170100) and its backfill (202612170110). Run by
-- supabase/tests/run-opportunity-closed-at.sh on a THROWAWAY local Postgres (drops schema public). Never point it at Supabase.
\set ON_ERROR_STOP on
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS release_backups CASCADE;
CREATE SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TYPE public.opportunity_status AS ENUM ('open', 'in_progress', 'won', 'lost');
CREATE TABLE public.opportunities (
  id uuid PRIMARY KEY, org_id uuid NOT NULL, status public.opportunity_status NOT NULL DEFAULT 'open',
  inspection_outcome text, inspection_outcome_at timestamptz, notes text
);
CREATE TABLE public.activities (id bigserial PRIMARY KEY, org_id uuid NOT NULL, opportunity_id uuid, type text, body text, created_at timestamptz NOT NULL DEFAULT now());

\i supabase/migrations/202612170100_opportunity_closed_at.sql
-- re-runnable
\i supabase/migrations/202612170100_opportunity_closed_at.sql

DO $$
DECLARE o uuid := 'aaaaaaaa-0000-4000-8000-0000000000aa'; v timestamptz; old timestamptz := '2026-01-01T00:00:00Z';
BEGIN
  -- insert as lost: stamped
  INSERT INTO public.opportunities (id, org_id, status) VALUES ('00000000-0000-4000-8000-000000000001', o, 'lost');
  SELECT closed_at INTO v FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000001';
  IF v IS NULL THEN RAISE EXCEPTION 'insert lost: expected a stamp'; END IF;

  -- insert open: no stamp; open -> lost: stamped
  INSERT INTO public.opportunities (id, org_id, status) VALUES ('00000000-0000-4000-8000-000000000002', o, 'open');
  IF (SELECT closed_at FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000002') IS NOT NULL THEN RAISE EXCEPTION 'open: expected NULL'; END IF;
  UPDATE public.opportunities SET status = 'lost' WHERE id = '00000000-0000-4000-8000-000000000002';
  IF (SELECT closed_at FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000002') IS NULL THEN RAISE EXCEPTION 'open->lost: expected a stamp'; END IF;

  -- lost -> lost (status written again, e.g. a second "mark lost"): the date is kept
  UPDATE public.opportunities SET closed_at = old WHERE id = '00000000-0000-4000-8000-000000000002';
  UPDATE public.opportunities SET status = 'lost' WHERE id = '00000000-0000-4000-8000-000000000002';
  IF (SELECT closed_at FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000002') <> old THEN RAISE EXCEPTION 'lost->lost: date must be kept'; END IF;

  -- an edit that does not touch status keeps the date
  UPDATE public.opportunities SET notes = 'x' WHERE id = '00000000-0000-4000-8000-000000000002';
  IF (SELECT closed_at FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000002') <> old THEN RAISE EXCEPTION 'other edit: date must be kept'; END IF;

  -- lost -> open (reopened): cleared; in_progress too
  UPDATE public.opportunities SET status = 'open' WHERE id = '00000000-0000-4000-8000-000000000002';
  IF (SELECT closed_at FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000002') IS NOT NULL THEN RAISE EXCEPTION 'lost->open: expected NULL'; END IF;

  -- won -> lost: re-stamped (not the won date)
  INSERT INTO public.opportunities (id, org_id, status) VALUES ('00000000-0000-4000-8000-000000000003', o, 'won');
  UPDATE public.opportunities SET closed_at = old WHERE id = '00000000-0000-4000-8000-000000000003';
  UPDATE public.opportunities SET status = 'lost' WHERE id = '00000000-0000-4000-8000-000000000003';
  IF (SELECT closed_at FROM public.opportunities WHERE id = '00000000-0000-4000-8000-000000000003') <= old THEN RAISE EXCEPTION 'won->lost: expected a new stamp'; END IF;
  RAISE NOTICE 'trigger assertions passed';
END $$;

-- Backfill: preview / apply / undo, by activity note, then inspection outcome; undated left alone.
\i supabase/migrations/202612170110_opportunity_closed_at_backfill.sql
DO $$
DECLARE o uuid := 'bbbbbbbb-0000-4000-8000-0000000000bb'; r record; n int;
BEGIN
  ALTER TABLE public.opportunities DISABLE TRIGGER opportunity_closed_at; -- seed lost deals from before the stamp existed
  INSERT INTO public.opportunities (id, org_id, status, inspection_outcome, inspection_outcome_at) VALUES
    ('10000000-0000-4000-8000-000000000001', o, 'lost', NULL, NULL),
    ('10000000-0000-4000-8000-000000000002', o, 'lost', 'said_no', '2026-10-05T15:00:00Z'),
    ('10000000-0000-4000-8000-000000000003', o, 'lost', NULL, NULL),
    ('10000000-0000-4000-8000-000000000004', o, 'won', 'sale', '2026-10-06T15:00:00Z');
  ALTER TABLE public.opportunities ENABLE TRIGGER opportunity_closed_at;
  INSERT INTO public.activities (org_id, opportunity_id, type, body, created_at) VALUES
    (o, '10000000-0000-4000-8000-000000000001', 'status_change', 'Inside sales marked lost — no answer', '2026-09-01T15:00:00Z'),
    (o, '10000000-0000-4000-8000-000000000001', 'status_change', 'Opportunity marked as lost.', '2026-09-20T15:00:00Z'),
    (o, '10000000-0000-4000-8000-000000000001', 'note', 'Opportunity marked as lost.', '2026-11-20T15:00:00Z');

  SELECT count(*) INTO n FROM release_backups.opportunity_closed_at_backfill(o, 'preview');
  IF n <> 3 THEN RAISE EXCEPTION 'preview: expected 3 source rows, got %', n; END IF;
  IF EXISTS (SELECT 1 FROM public.opportunities WHERE org_id = o AND closed_at IS NOT NULL) THEN RAISE EXCEPTION 'preview wrote'; END IF;

  PERFORM release_backups.opportunity_closed_at_backfill(o, 'apply');
  IF (SELECT closed_at FROM public.opportunities WHERE id = '10000000-0000-4000-8000-000000000001') <> '2026-09-20T15:00:00Z' THEN RAISE EXCEPTION 'activity: expected the last status_change note'; END IF;
  IF (SELECT closed_at FROM public.opportunities WHERE id = '10000000-0000-4000-8000-000000000002') <> '2026-10-05T15:00:00Z' THEN RAISE EXCEPTION 'outcome: expected inspection_outcome_at'; END IF;
  IF (SELECT closed_at FROM public.opportunities WHERE id = '10000000-0000-4000-8000-000000000003') IS NOT NULL THEN RAISE EXCEPTION 'undated must stay NULL'; END IF;
  IF (SELECT closed_at FROM public.opportunities WHERE id = '10000000-0000-4000-8000-000000000004') IS NOT NULL THEN RAISE EXCEPTION 'won must not be touched'; END IF;

  -- someone re-dates one deal after apply: undo leaves it alone
  UPDATE public.opportunities SET closed_at = '2026-12-01T00:00:00Z' WHERE id = '10000000-0000-4000-8000-000000000002';
  SELECT * INTO r FROM release_backups.undo_opportunity_closed_at_backfill();
  IF r.restored <> 1 OR r.left_alone <> 1 THEN RAISE EXCEPTION 'undo: expected 1 restored / 1 left alone, got % / %', r.restored, r.left_alone; END IF;
  IF (SELECT closed_at FROM public.opportunities WHERE id = '10000000-0000-4000-8000-000000000001') IS NOT NULL THEN RAISE EXCEPTION 'undo: expected NULL'; END IF;
  RAISE NOTICE 'backfill assertions passed';
END $$;
