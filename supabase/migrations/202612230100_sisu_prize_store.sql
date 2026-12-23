-- Prize store (2026-12-23): prize photo and stock limit, owner point adjustments, prize dollar costs and monthly budget.
-- ADDITIVE. NOT APPLIED (owner approves). The app works without it (those features stay hidden with a plain note).
-- Undo: supabase/rollbacks/202612230100_sisu_prize_store_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.sisu_store_items ADD COLUMN IF NOT EXISTS image_url text NULL;
-- Total units ever offered; NULL = no limit. "Left" is computed from the requests, never decremented.
ALTER TABLE public.sisu_store_items ADD COLUMN IF NOT EXISTS stock integer NULL CHECK (stock >= 0);

-- An owner's adjustment is a new ledger row (the ledger stays append-only). Same rule as before plus 'adjustment'.
ALTER TABLE public.sisu_points_ledger DROP CONSTRAINT IF EXISTS sisu_points_ledger_source_check;
ALTER TABLE public.sisu_points_ledger ADD CONSTRAINT sisu_points_ledger_source_check
  CHECK (source IN ('contest_place', 'redemption', 'adjustment'));

-- Dollars are kept apart from the prize rows because every member may read those. ref_id = a prize, a request (its cost
-- when asked for), or the company itself (the monthly budget). No signed-in access at all: service role only.
CREATE TABLE IF NOT EXISTS public.sisu_prize_costs (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  ref_id uuid NOT NULL,
  cost_cents integer NOT NULL CHECK (cost_cents >= 0),
  updated_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, ref_id)
);
ALTER TABLE public.sisu_prize_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sisu_prize_costs FROM anon, authenticated;

-- A request for a prize: the stock check and the insert in ONE statement order under the prize row's lock, so two requests
-- can never both keep the last unit (lib/sisu-store-db.ts requestRedemption; it falls back to insert + re-count before
-- this exists). The points check stays in the app (re-checked after insert). request_key needs 202612210060; without that
-- column the app calls again with p_request_key NULL, which never touches it.
CREATE OR REPLACE FUNCTION public.sisu_request_prize(p_org uuid, p_user uuid, p_item uuid, p_name text, p_points integer, p_status text, p_request_key text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  it record;
  used integer;
  new_id uuid;
BEGIN
  IF p_status NOT IN ('requested', 'approved') THEN RAISE EXCEPTION 'sisu_bad_status'; END IF;
  SELECT id, active, stock INTO it FROM public.sisu_store_items WHERE id = p_item AND org_id = p_org FOR UPDATE;
  IF NOT FOUND OR NOT it.active THEN RAISE EXCEPTION 'sisu_prize_gone'; END IF;
  IF it.stock IS NOT NULL THEN
    SELECT count(*) INTO used FROM public.sisu_prize_redemptions
      WHERE org_id = p_org AND item_id = p_item AND status IN ('requested', 'approved', 'handed_out');
    IF used >= it.stock THEN RAISE EXCEPTION 'sisu_out_of_stock'; END IF;
  END IF;
  IF p_request_key IS NULL THEN
    INSERT INTO public.sisu_prize_redemptions (org_id, user_id, item_id, item_name, points, status, decided_at)
      VALUES (p_org, p_user, p_item, p_name, p_points, p_status, CASE WHEN p_status = 'approved' THEN now() END)
      RETURNING id INTO new_id;
  ELSE
    INSERT INTO public.sisu_prize_redemptions (org_id, user_id, item_id, item_name, points, status, decided_at, request_key)
      VALUES (p_org, p_user, p_item, p_name, p_points, p_status, CASE WHEN p_status = 'approved' THEN now() END, p_request_key)
      RETURNING id INTO new_id;
  END IF;
  RETURN new_id;
END $$;

-- Delivered: the debit (keyed by the request, so once ever) and the status flip in ONE transaction under the request's row
-- lock. Returns 'delivered', 'already' (it was delivered before; the debit is made sure of), 'not_found', or the status
-- that blocks it. A heat prize (points 0) takes nothing off.
CREATE OR REPLACE FUNCTION public.sisu_deliver_prize(p_org uuid, p_id uuid, p_actor uuid, p_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  SELECT id, user_id, item_name, points, status INTO r FROM public.sisu_prize_redemptions WHERE id = p_id AND org_id = p_org FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF r.status NOT IN ('approved', 'handed_out') THEN RETURN r.status; END IF;
  IF r.points > 0 THEN
    INSERT INTO public.sisu_points_ledger (org_id, user_id, delta, reason, source, source_key, redemption_id, created_by)
      VALUES (p_org, r.user_id, -r.points, 'Prize: ' || r.item_name, 'redemption', 'redemption:' || r.id::text, r.id, p_actor)
      ON CONFLICT ON CONSTRAINT sisu_points_ledger_source_key_uniq DO NOTHING;
  END IF;
  IF r.status = 'handed_out' THEN RETURN 'already'; END IF;
  UPDATE public.sisu_prize_redemptions SET status = 'handed_out', handed_out_by = p_actor, handed_out_at = p_at WHERE id = p_id AND org_id = p_org;
  RETURN 'delivered';
END $$;

REVOKE ALL ON FUNCTION public.sisu_request_prize(uuid, uuid, uuid, text, integer, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sisu_deliver_prize(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sisu_request_prize(uuid, uuid, uuid, text, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.sisu_deliver_prize(uuid, uuid, uuid, timestamptz) TO service_role;
COMMIT;
