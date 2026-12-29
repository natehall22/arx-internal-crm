-- DB test for migration 202612040030 (pipeline tickers). Run by run-pipeline-tickers.sh (drops schemas public and arx_private).
\i supabase/tests/pipeline_tickers.schema.sql
\set ON_ERROR_STOP 1
DO $$
DECLARE
  a uuid := 'aaaaaaaa-0000-4000-8000-00000000000a'; b uuid := 'bbbbbbbb-0000-4000-8000-00000000000b';
  me uuid := '00000000-0000-4000-8000-000000000001'; other uuid := '00000000-0000-4000-8000-000000000002';
  w0 timestamptz := '2026-12-06 05:00+00'; w1 timestamptz := '2026-12-13 05:00+00';
  p0 timestamptz := '2026-11-29 05:00+00'; p1 timestamptz := '2026-12-03 05:00+00';
  old timestamptz := '2026-01-05 12:00+00'; inweek timestamptz := '2026-12-08 12:00+00'; inprev timestamptz := '2026-11-30 12:00+00';
  r record; got jsonb; ids uuid[];
  function_text text;
BEGIN
  INSERT INTO users VALUES (me, a, NULL), (other, a, NULL);
  -- leads (name + phone so lead_in_pipeline is true)
  INSERT INTO leads (id, org_id, owner_user_id, status, channel, homeowner_name, phone, created_at, category) VALUES
   ('10000000-0000-4000-8000-000000000001', a, me,    'new',           'outbound', 'L1', '1', inweek, NULL),
   ('10000000-0000-4000-8000-000000000002', a, me,    'new',           'outbound', 'L2', '1', inprev, NULL),
   ('10000000-0000-4000-8000-000000000003', a, me,    'contacted',     'outbound', 'L3', '1', inweek, 'roof'),
   ('10000000-0000-4000-8000-000000000004', a, me,    'new',           'outbound', 'L4', '1', old, NULL),
   ('10000000-0000-4000-8000-000000000005', a, me,    'estimate_sent', 'outbound', 'L5', '1', old, NULL),
   ('10000000-0000-4000-8000-000000000006', a, other, 'new',           'inbound',  'L6', '1', inweek, NULL),
   ('10000000-0000-4000-8000-000000000007', b, me,    'new',           'outbound', 'L7', '1', inweek, NULL),
   ('10000000-0000-4000-8000-000000000008', a, me,    'new',           'outbound', NULL, NULL, inweek, NULL); -- a bare pin: not pipeline
  INSERT INTO scheduled_appointments (id, org_id, lead_id, status, created_at) VALUES
   ('20000000-0000-4000-8000-000000000001', a, '10000000-0000-4000-8000-000000000003', 'scheduled', inweek),
   ('20000000-0000-4000-8000-000000000002', a, '10000000-0000-4000-8000-000000000002', 'cancelled', inweek);
  INSERT INTO opportunities (id, org_id, lead_id, owner_user_id, status, created_at, inspection_outcome_at, updated_at) VALUES
   ('30000000-0000-4000-8000-000000000004', a, '10000000-0000-4000-8000-000000000004', me, 'open', inweek, NULL, old),
   ('30000000-0000-4000-8000-000000000005', a, '10000000-0000-4000-8000-000000000005', me, 'open', old, NULL, old),
   ('30000000-0000-4000-8000-000000000006', a, NULL, me, 'won', old, NULL, old),
   ('30000000-0000-4000-8000-000000000007', a, NULL, me, 'lost', old, inweek, old),
   ('30000000-0000-4000-8000-000000000008', a, NULL, other, 'open', old, NULL, old);
  INSERT INTO proposals (id, org_id, opportunity_id, status, sent_at, created_at) VALUES
   ('40000000-0000-4000-8000-000000000005', a, '30000000-0000-4000-8000-000000000005', 'sent', inweek, old),
   ('40000000-0000-4000-8000-000000000006', a, '30000000-0000-4000-8000-000000000006', 'accepted', inprev, old),
   ('40000000-0000-4000-8000-000000000007', a, '30000000-0000-4000-8000-000000000007', 'declined', old, old),
   ('40000000-0000-4000-8000-000000000008', a, '30000000-0000-4000-8000-000000000008', 'draft', NULL, old);
  INSERT INTO order_form_contracts (id, org_id, opportunity_id, status, agreement_type, customer_signed_at) VALUES
   ('50000000-0000-4000-8000-000000000006', a, '30000000-0000-4000-8000-000000000006', 'completed', 'installation', inweek);

  -- Leads, whole company, stage tabs ON: L5 (its only deal has a sent quote) leaves the tab; L6 is hidden (inbound, not mine); pin, other org out.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, NULL, true, 'all', w0, w1, p0, p1);
  IF got <> '{"new_week":2,"new_prev":1,"not_contacted":3,"appt_week":1,"deal_week":1}'::jsonb THEN RAISE EXCEPTION 'leads stage tabs on: %', got; END IF;
  -- Stage tabs OFF: L5 is back (status estimate_sent, not new): same tiles (L5 is not new / not in a window)...
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, NULL, false, 'all', w0, w1, p0, p1);
  IF got <> '{"new_week":2,"new_prev":1,"not_contacted":3,"appt_week":1,"deal_week":1}'::jsonb THEN RAISE EXCEPTION 'leads stage tabs off: %', got; END IF;
  -- ...but L5's deal was created long ago, so make it new this week: stage tabs ON hides it, OFF shows it.
  UPDATE opportunities SET created_at = inweek WHERE id = '30000000-0000-4000-8000-000000000005';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, NULL, true, 'all', w0, w1, p0, p1);
  IF (got->>'deal_week')::int <> 1 THEN RAISE EXCEPTION 'quoted lead must leave the Leads tab: %', got; END IF;
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, NULL, false, 'all', w0, w1, p0, p1);
  IF (got->>'deal_week')::int <> 2 THEN RAISE EXCEPTION 'without stage tabs both deals count: %', got; END IF;
  UPDATE opportunities SET created_at = old WHERE id = '30000000-0000-4000-8000-000000000005';
  -- Inbound permission: L6 shows (and counts) for someone who may see inbound.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, true, NULL, true, 'all', w0, w1, p0, p1);
  IF (got->>'new_week')::int <> 3 OR (got->>'not_contacted')::int <> 4 THEN RAISE EXCEPTION 'inbound viewer: %', got; END IF;
  -- Own-leads scope (rep / setter): only mine, L6 (other's) never.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, other, 'own', NULL, false, true, NULL, false, 'all', w0, w1, p0, p1);
  IF got <> '{"new_week":1,"not_contacted":1}'::jsonb THEN RAISE EXCEPTION 'own scope: %', got; END IF;
  -- Inside sales: own + listed ids + inbound.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, other, 'inside', ARRAY['10000000-0000-4000-8000-000000000001']::uuid[], true, false, NULL, false, 'all', w0, w1, p0, p1);
  IF (got->>'new_week')::int <> 2 THEN RAISE EXCEPTION 'inside sales: %', got; END IF;
  -- Category limit: only the 'roof' lead (L3); "none" adds the uncategorised ones.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, ARRAY['roof'], false, 'all', w0, w1, p0, p1);
  IF got <> '{"new_week":1,"appt_week":1}'::jsonb THEN RAISE EXCEPTION 'category limit: %', got; END IF;
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, ARRAY['__none'], false, 'all', w0, w1, p0, p1);
  IF (got->>'not_contacted')::int <> 3 THEN RAISE EXCEPTION 'category none: %', got; END IF;
  -- Window edges are half open: a lead created exactly at w1 is next week, exactly at w0 is this week.
  UPDATE leads SET created_at = w1 WHERE id = '10000000-0000-4000-8000-000000000001';
  UPDATE leads SET created_at = w0 WHERE id = '10000000-0000-4000-8000-000000000002';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, false, NULL, false, 'all', w0, w1, p0, p1);
  IF (got->>'new_week')::int <> 2 OR got ? 'new_prev' THEN RAISE EXCEPTION 'edges: %', got; END IF;

  -- Deals, whole company.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_deal_stats(a, me, 'all', NULL, w0, w1, p0, p1);
  IF got <> '{"quotes_week":1,"quotes_prev":1,"waiting":1,"won_week":1,"lost_week":1}'::jsonb THEN RAISE EXCEPTION 'deals: %', got; END IF;
  -- The ids behind a tile are the count.
  SELECT array_agg(x) INTO ids FROM public.pipeline_deal_tile_ids(a, me, 'all', NULL, 'waiting', w0, w1, p0, p1) x;
  IF ids <> ARRAY['30000000-0000-4000-8000-000000000005']::uuid[] THEN RAISE EXCEPTION 'waiting ids: %', ids; END IF;
  -- A rep sees only deals on them (D8 belongs to someone else, a draft anyway); a won deal that is no longer won leaves its tile.
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_deal_stats(a, other, 'self', NULL, w0, w1, p0, p1);
  IF got IS NOT NULL THEN RAISE EXCEPTION 'rep with no deals: %', got; END IF;
  UPDATE opportunities SET status = 'open' WHERE id = '30000000-0000-4000-8000-000000000006';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_deal_stats(a, me, 'all', NULL, w0, w1, p0, p1);
  IF got ? 'won_week' THEN RAISE EXCEPTION 'reopened deal still won: %', got; END IF;
  -- Waiting never counts a won / lost deal.
  UPDATE proposals SET status = 'sent' WHERE id = '40000000-0000-4000-8000-000000000007';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_deal_stats(a, me, 'all', NULL, w0, w1, p0, p1);
  IF (got->>'waiting')::int <> 1 THEN RAISE EXCEPTION 'waiting (a lost deal with a sent quote must not count): %', got; END IF;
  -- Category limit on deals: customer first, else lead, else none.
  INSERT INTO customers VALUES ('60000000-0000-4000-8000-000000000001', a, 'roof');
  UPDATE opportunities SET customer_id = '60000000-0000-4000-8000-000000000001' WHERE id = '30000000-0000-4000-8000-000000000005';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_deal_stats(a, me, 'all', ARRAY['roof'], w0, w1, p0, p1);
  IF got <> '{"quotes_week":1,"waiting":1}'::jsonb THEN RAISE EXCEPTION 'deal category: %', got; END IF;
  -- Tile = list: the Leads list reads created_at, or the ids from pipeline_lead_when_ids, so the rows it shows are the tile's count.
  UPDATE leads SET created_at = inweek WHERE id = '10000000-0000-4000-8000-000000000001';
  UPDATE leads SET created_at = inprev WHERE id = '10000000-0000-4000-8000-000000000002';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_lead_stats(a, me, 'all', NULL, false, true, NULL, false, 'all', w0, w1, p0, p1);
  FOR r IN SELECT * FROM (VALUES ('new_week', 'created', w0, w1), ('new_prev', 'created', p0, p1), ('appt_week', 'appt', w0, w1), ('appt_prev', 'appt', p0, p1), ('deal_week', 'deal', w0, w1), ('deal_prev', 'deal', p0, p1)) v(tile, kind, f, t) LOOP
    IF coalesce((got->>r.tile)::int, 0) <> (SELECT count(*) FROM public.pipeline_leads l WHERE l.org_id = a
         AND CASE WHEN r.kind = 'created' THEN l.created_at >= r.f AND l.created_at < r.t
                  ELSE l.id IN (SELECT public.pipeline_lead_when_ids(a, r.kind, r.f, r.t)) END) THEN
      RAISE EXCEPTION 'tile % differs from the list filter: %', r.tile, got;
    END IF;
  END LOOP;
  -- A lost deal with no recorded outcome time is in no dated tile (never dated by its last edit).
  UPDATE opportunities SET inspection_outcome_at = NULL, updated_at = inweek WHERE id = '30000000-0000-4000-8000-000000000007';
  SELECT jsonb_object_agg(tile, n) INTO got FROM public.pipeline_deal_stats(a, me, 'all', NULL, w0, w1, p0, p1);
  IF got ? 'lost_week' THEN RAISE EXCEPTION 'undated lost deal counted: %', got; END IF;
  -- The stage: a saved quote is enough (a draft too); declined-only is a lead again; a lost deal keeps the rule it was filed under.
  DELETE FROM proposals; UPDATE opportunities SET customer_id = NULL;
  UPDATE opportunities SET status = 'open' WHERE id <> '30000000-0000-4000-8000-000000000007';
  UPDATE opportunities SET status = 'lost' WHERE id = '30000000-0000-4000-8000-000000000008';
  INSERT INTO proposals (id, org_id, opportunity_id, status, sent_at, created_at) VALUES
   ('40000000-0000-4000-8000-000000000101', a, '30000000-0000-4000-8000-000000000004', 'draft', NULL, inweek),
   ('40000000-0000-4000-8000-000000000102', a, '30000000-0000-4000-8000-000000000005', 'declined', NULL, inweek),
   ('40000000-0000-4000-8000-000000000103', a, '30000000-0000-4000-8000-000000000007', 'declined', old, old),
   ('40000000-0000-4000-8000-000000000104', a, '30000000-0000-4000-8000-000000000008', 'draft', NULL, inweek);
  SELECT jsonb_object_agg(right(id::text, 1), stage) INTO got FROM public.pipeline_visible_deals(a, me, 'all', NULL);
  IF got <> '{"4":"opportunity","5":"lead","6":"lead","7":"opportunity","8":"lead"}'::jsonb THEN RAISE EXCEPTION 'stage: %', got; END IF;
  -- The lead of the drafted deal leaves the Leads tab; its draft is neither sent nor waiting.
  IF EXISTS (SELECT 1 FROM public.pipeline_lead_tiles(a, me, 'all', NULL, false, true, NULL, true, 'all', old, w1, p0, p1) t WHERE t.id = '10000000-0000-4000-8000-000000000004') THEN RAISE EXCEPTION 'drafted lead still in Leads'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pipeline_visible_deals(a, me, 'all', NULL) d WHERE d.id = '30000000-0000-4000-8000-000000000004' AND d.quote_sent_at IS NULL AND NOT d.waiting) THEN RAISE EXCEPTION 'a draft counted as sent or waiting'; END IF;
  -- Service role only.
  IF has_function_privilege('authenticated', 'public.pipeline_deal_stats(uuid,uuid,text,text[],timestamptz,timestamptz,timestamptz,timestamptz)', 'execute') THEN RAISE EXCEPTION 'authenticated can call it'; END IF;
END $$;

-- 202612290010 (prepared): won / lost by the moment the deal was closed, else by the inspection answer; a signed agreement still first.
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS closed_at timestamptz;
\i supabase/migrations/202612290010_pipeline_closed_at.sql
DO $$
DECLARE o uuid; org uuid; t1 timestamptz := now() - interval '9 days'; t2 timestamptz := now() - interval '1 day'; w timestamptz; l timestamptz;
BEGIN
  SELECT id, org_id INTO o, org FROM opportunities LIMIT 1;
  UPDATE opportunities SET status = 'lost', inspection_outcome_at = t1, closed_at = t2 WHERE id = o;
  SELECT won_at, lost_at INTO w, l FROM public.pipeline_visible_deals(org, NULL, 'all', NULL) d WHERE d.id = o;
  IF w IS NOT NULL OR l <> t2 THEN RAISE EXCEPTION 'lost at a close visit: % %', w, l; END IF;
  UPDATE opportunities SET closed_at = NULL WHERE id = o;
  SELECT lost_at INTO l FROM public.pipeline_visible_deals(org, NULL, 'all', NULL) d WHERE d.id = o;
  IF l <> t1 THEN RAISE EXCEPTION 'no closed_at: as before: %', l; END IF;
  UPDATE opportunities SET status = 'won', closed_at = t2 WHERE id = o;
  SELECT won_at INTO w FROM public.pipeline_visible_deals(org, NULL, 'all', NULL) d WHERE d.id = o;
  IF w <> t2 THEN RAISE EXCEPTION 'won with no agreement: %', w; END IF;
  RAISE NOTICE 'pipeline_tickers assertions passed';
END $$;
