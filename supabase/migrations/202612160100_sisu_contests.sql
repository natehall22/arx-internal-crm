-- Sisu Phase 2: competitive contests, points ledger, prize store (owner decisions, Nathan 2026-12-15/16).
-- ADDITIVE ONLY (new tables, new nullable columns, a widened CHECK). NOT APPLIED — the owner approves migrations.
-- The code fails safe before this runs: contests / store are hidden with an admin message (lib/sisu-contests-db.ts
-- `contestsAvailable`), heats behave exactly as in Phase 1, and no cash line is attempted.
--
-- Why new tables and not more columns on spiff_programs / spiff_achievements (checked, Tesla step 1/2):
--  * spiff_programs.trigger_metric is a NOT NULL enum without "contacts", and threshold is NOT NULL: a contest would
--    carry a fake threshold, and every one of the seven heat readers (sync, settle, /sisu, the iPhone payload, the admin
--    list, payout queue, edit) would have to learn to skip contests. One missed reader = a contest settled as a
--    threshold-0 heat, i.e. every entrant "qualified" with the cash amount stamped on them. A separate table keeps heats
--    untouched and makes that mistake impossible.
--  * Heats DO get two nullable columns on spiff_achievements (counted sales for the KR-97 flag) — that is extension.
--
-- RLS: company-scoped reads; NO insert/update/delete policies for signed-in users (every write is made by the service
-- client inside the ONE gated function — create contest, settle, redemption — with an audit row).
-- Money is hidden as the screens hide it (review M4): `sisu_contests.rewards` (cash per place) and
-- `sisu_contest_entrants.cash_amount` are readable through a user-token client ONLY by the company's owners / admins
-- (`sisu_is_org_admin`), plus a person's OWN entrant row. Managers and reps read boards through the app (service client,
-- which strips amounts). Ledger / redemptions (points, no money): own rows or admin / manager, like spiff_achievements.
--
-- Assertions (run as a rep / a sales manager in a rolled-back transaction after applying):
--   SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '{"sub":"<rep uuid>"}';
--   SELECT count(*) FROM sisu_contests;                                     -- expect 0
--   SELECT count(*) FROM sisu_contest_entrants WHERE user_id <> '<rep uuid>'; -- expect 0
--   (same with a sales_manager uuid: both 0; with an owner / admin uuid: the company's rows)

SET LOCAL lock_timeout = '5s';

-- Owner / admin of their own company (role owner or admin, or the super-admin flag), active. SECURITY DEFINER so the
-- policies can read users without recursing through users' own RLS.
CREATE OR REPLACE FUNCTION public.sisu_is_org_admin(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
     WHERE u.id = auth.uid() AND u.org_id = p_org AND COALESCE(u.active, true)
       AND (u.role IN ('owner', 'admin') OR COALESCE(u.is_super_admin, false))
  )
$$;
REVOKE ALL ON FUNCTION public.sisu_is_org_admin(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.sisu_is_org_admin(uuid) TO authenticated;

-- 1. Contests -----------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sisu_contests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  format text NOT NULL CHECK (format IN ('blitz', 'h2h', 'team', 'season')),
  metric text NOT NULL CHECK (metric IN ('doors', 'contacts', 'set', 'sat', 'sales')),
  starts_at timestamptz NOT NULL,
  -- Exclusive end ([starts_at, ends_at)).
  ends_at timestamptz NOT NULL,
  CONSTRAINT sisu_contests_window CHECK (ends_at > starts_at),
  -- A season's weekly heats point at the season.
  parent_id uuid NULL REFERENCES public.sisu_contests(id) ON DELETE CASCADE,
  -- [{ place, cash, points, prize }] — validated by lib/sisu-contest-rules.ts cleanContestInput (amounts from here only).
  rewards jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settling', 'settled', 'cancelled')),
  -- Idempotency flips (conditional updates; see lib/sisu-contests-db.ts).
  start_alerted_at timestamptz NULL,
  settle_claimed_at timestamptz NULL,
  placed_at timestamptz NULL,
  settled_at timestamptz NULL,
  refreshed_at timestamptz NULL,
  -- Settled, but a cash line could not go on a pay week yet (retried hourly; the owner sees it on Today).
  cash_waiting_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sisu_contests_org_window_idx ON public.sisu_contests (org_id, status, ends_at);
CREATE INDEX IF NOT EXISTS sisu_contests_parent_idx ON public.sisu_contests (parent_id) WHERE parent_id IS NOT NULL;
ALTER TABLE public.sisu_contests ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.sisu_contests FROM anon, authenticated;
DROP POLICY IF EXISTS sisu_contests_org_select ON public.sisu_contests;
CREATE POLICY sisu_contests_org_select ON public.sisu_contests
  FOR SELECT USING (org_id = get_user_org_id(auth.uid()) AND public.sisu_is_org_admin(org_id));

-- 2. Entrants (one row per person per contest; frozen at creation) + their final result ----------------------------------
CREATE TABLE IF NOT EXISTS public.sisu_contest_entrants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  contest_id uuid NOT NULL REFERENCES public.sisu_contests(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  -- Team format: the manager whose chain team this person competes for.
  team_manager_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  -- Live standings (refreshed by the board / the hourly job) and the "passed you" rate limit.
  value numeric(14, 2) NULL,
  rank integer NULL,
  passed_alert_at timestamptz NULL,
  -- Final result (written once, by the runner that claimed the settle).
  place integer NULL,
  points_awarded integer NULL,
  cash_amount numeric(10, 2) NULL,
  prize text NULL,
  prize_status text NULL CHECK (prize_status IS NULL OR prize_status IN ('awarded', 'handed_out')),
  prize_handed_out_at timestamptz NULL,
  prize_handed_out_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  -- KR-97: the sales that counted toward a placed result, and the flag when one is later cancelled (never clawed back).
  counted_sale_ids uuid[] NULL,
  sale_cancelled_at timestamptz NULL,
  flag_reviewed_at timestamptz NULL,
  flag_reviewed_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  -- The results message was sent (once; a run that stops part-way is finished by the next).
  result_notified_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sisu_contest_entrants_once UNIQUE (org_id, contest_id, user_id)
);
CREATE INDEX IF NOT EXISTS sisu_contest_entrants_user_idx ON public.sisu_contest_entrants (org_id, user_id);
CREATE INDEX IF NOT EXISTS sisu_contest_entrants_flag_idx ON public.sisu_contest_entrants (org_id) WHERE sale_cancelled_at IS NOT NULL AND flag_reviewed_at IS NULL;
ALTER TABLE public.sisu_contest_entrants ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.sisu_contest_entrants FROM anon, authenticated;
DROP POLICY IF EXISTS sisu_contest_entrants_select ON public.sisu_contest_entrants;
CREATE POLICY sisu_contest_entrants_select ON public.sisu_contest_entrants
  FOR SELECT USING (org_id = get_user_org_id(auth.uid()) AND (user_id = auth.uid() OR public.sisu_is_org_admin(org_id)));

-- 3. Points ledger (append-only; balance = SUM(delta)) -------------------------------------------------------------------
-- ON DELETE: a person is never deleted (users are deactivated; RESTRICT keeps it so). A deleted company takes its rows
-- (CASCADE). A contest is never deleted once it has entrants with places (cancel is a status); SET NULL keeps the row and
-- its reason text if one ever is. The append-only trigger also refuses the UPDATE that SET NULL would do, so such a
-- delete fails loudly instead of silently rewriting the ledger.
CREATE TABLE IF NOT EXISTS public.sisu_points_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  delta integer NOT NULL CHECK (delta <> 0),
  reason text NOT NULL,
  -- contest_place | redemption
  source text NOT NULL CHECK (source IN ('contest_place', 'redemption')),
  -- Once ever: contest:<id>:<user> / redemption:<id>.
  source_key text NOT NULL,
  contest_id uuid NULL REFERENCES public.sisu_contests(id) ON DELETE SET NULL,
  redemption_id uuid NULL,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sisu_points_ledger_source_key_uniq UNIQUE (org_id, source_key)
);
CREATE INDEX IF NOT EXISTS sisu_points_ledger_user_idx ON public.sisu_points_ledger (org_id, user_id);
ALTER TABLE public.sisu_points_ledger ENABLE ROW LEVEL SECURITY;
-- TRUNCATE skips row triggers, so the append-only trigger would not stop it: nobody but the service role may truncate.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sisu_points_ledger FROM anon, authenticated;
DROP POLICY IF EXISTS sisu_points_ledger_select ON public.sisu_points_ledger;
CREATE POLICY sisu_points_ledger_select ON public.sisu_points_ledger
  FOR SELECT USING (org_id = get_user_org_id(auth.uid()) AND (user_id = auth.uid() OR is_admin_or_manager(auth.uid())));
CREATE OR REPLACE FUNCTION public.sisu_points_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'sisu_points_ledger is append-only';
END $$;
DROP TRIGGER IF EXISTS sisu_points_ledger_append_only ON public.sisu_points_ledger;
CREATE TRIGGER sisu_points_ledger_append_only BEFORE UPDATE OR DELETE ON public.sisu_points_ledger
  FOR EACH ROW EXECUTE FUNCTION public.sisu_points_ledger_append_only();

-- 4. Prize store items and redemptions -----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sisu_store_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  points integer NOT NULL CHECK (points > 0),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sisu_store_items_org_idx ON public.sisu_store_items (org_id, active);
ALTER TABLE public.sisu_store_items ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.sisu_store_items FROM anon, authenticated;
DROP POLICY IF EXISTS sisu_store_items_org_select ON public.sisu_store_items;
CREATE POLICY sisu_store_items_org_select ON public.sisu_store_items
  FOR SELECT USING (org_id = get_user_org_id(auth.uid()));

CREATE TABLE IF NOT EXISTS public.sisu_prize_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  item_id uuid NULL REFERENCES public.sisu_store_items(id) ON DELETE SET NULL,
  -- Snapshot at request time (an item edit never changes a request).
  item_name text NOT NULL,
  points integer NOT NULL CHECK (points > 0),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'handed_out', 'declined', 'cancelled')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at timestamptz NULL,
  handed_out_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  handed_out_at timestamptz NULL
);
CREATE INDEX IF NOT EXISTS sisu_prize_redemptions_org_status_idx ON public.sisu_prize_redemptions (org_id, status);
CREATE INDEX IF NOT EXISTS sisu_prize_redemptions_user_idx ON public.sisu_prize_redemptions (org_id, user_id);
ALTER TABLE public.sisu_prize_redemptions ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.sisu_prize_redemptions FROM anon, authenticated;
DROP POLICY IF EXISTS sisu_prize_redemptions_select ON public.sisu_prize_redemptions;
CREATE POLICY sisu_prize_redemptions_select ON public.sisu_prize_redemptions
  FOR SELECT USING (org_id = get_user_org_id(auth.uid()) AND (user_id = auth.uid() OR is_admin_or_manager(auth.uid())));

-- 5. Audit (one row per contest create / cancel, redemption decision, prize handed out, flag reviewed) -------------------
CREATE TABLE IF NOT EXISTS public.sisu_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  actor_user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  action text NOT NULL,
  subject_id uuid NULL,
  detail jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sisu_audit_log_org_idx ON public.sisu_audit_log (org_id, created_at DESC);
ALTER TABLE public.sisu_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sisu_audit_log FROM anon, authenticated;

-- 6. Heats: "a heat is starting" sent once, and counted sales for the KR-97 flag (nullable) -------------------------------
ALTER TABLE public.spiff_programs ADD COLUMN IF NOT EXISTS start_alerted_at timestamptz NULL;
-- Heats already live when this is applied are marked as announced (no burst of late "has started" pushes).
UPDATE public.spiff_programs SET start_alerted_at = now() WHERE start_alerted_at IS NULL AND starts_at <= now();
-- A cash win that qualified after this migration in a company running payroll here is paid ONLY as a payroll line
-- (set at the qualify flip, lib/sisu-heats.ts); NULL = paid by hand as before (the Payout Queue shows it payable).
ALTER TABLE public.spiff_achievements ADD COLUMN IF NOT EXISTS cash_on_payroll boolean NULL;
ALTER TABLE public.spiff_achievements ADD COLUMN IF NOT EXISTS counted_sale_ids uuid[] NULL;
ALTER TABLE public.spiff_achievements ADD COLUMN IF NOT EXISTS sale_cancelled_at timestamptz NULL;
ALTER TABLE public.spiff_achievements ADD COLUMN IF NOT EXISTS flag_reviewed_at timestamptz NULL;
ALTER TABLE public.spiff_achievements ADD COLUMN IF NOT EXISTS flag_reviewed_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL;

-- 7. Payroll: contest and heat cash wins are pending bonus lines (crew-incentives placement path) -------------------------
-- Same list as live (checked 2026-12-16) plus sisu_contest / sisu_heat. NOT VALID: existing rows already pass; no scan
-- under the lock. Replacing a constraint needs the owner's click in Supabase.
ALTER TABLE public.payroll_bonus_lines DROP CONSTRAINT IF EXISTS payroll_bonus_lines_bonus_type_check;
ALTER TABLE public.payroll_bonus_lines ADD CONSTRAINT payroll_bonus_lines_bonus_type_check
  CHECK (bonus_type IN ('444_week1', '444_week2', 'setter_weekly_floor', 'manual',
    'crew_done_right', 'crew_beat_time', 'crew_review', 'crew_weekly_target', 'crew_deduction',
    'sisu_contest', 'sisu_heat')) NOT VALID;
