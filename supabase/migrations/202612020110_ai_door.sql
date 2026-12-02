-- The ONE AI door (lib/ai/door.ts): usage columns on the AI audit log + the monthly spend ledger with a locked reserve/settle.
-- Additive only. Safe before the code (nothing reads it yet) and the code is safe before it: without it every AI helper in
-- the CRM answers "AI is not set up yet" (the door's reserve call fails) and nothing else on the screen changes.
-- Prompts and AI answers are NEVER stored: only who, which task, which records were read, tokens, cost and time.
--
-- Rollback: drop function public.ai_spend_reserve(uuid, bigint, bigint, integer); drop function public.ai_spend_settle(uuid, uuid, bigint);
--   drop table public.ai_spend_reservations; drop table public.ai_spend_month;
--   alter table public.ai_audit_log drop column provider, drop column model, drop column input_tokens, drop column output_tokens,
--   drop column cost_microusd, drop column ms, drop column task;  (the AI helpers then refuse again; the connector is unaffected)

-- 1. Usage on the existing audit log (one writer: writeAudit in lib/ai-connector/audit.ts).
ALTER TABLE public.ai_audit_log
  ADD COLUMN IF NOT EXISTS task text,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS model text,
  ADD COLUMN IF NOT EXISTS input_tokens integer,
  ADD COLUMN IF NOT EXISTS output_tokens integer,
  ADD COLUMN IF NOT EXISTS cost_microusd bigint,
  ADD COLUMN IF NOT EXISTS ms integer;

-- 2. Spend per company per month (the company's own calendar month, arx_private.org_date).
CREATE TABLE IF NOT EXISTS public.ai_spend_month (
  org_id          uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  month           date NOT NULL,
  spent_microusd  bigint NOT NULL DEFAULT 0 CHECK (spent_microusd >= 0),
  runs            integer NOT NULL DEFAULT 0 CHECK (runs >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month),
  CHECK (month = date_trunc('month', month)::date)
);

-- A run in flight holds a reservation (its worst-case cost). A reservation older than its lease is a run that died
-- before settling: it stops counting and is cleared by the next reserve. Runs are capped well under the lease by the door.
CREATE TABLE IF NOT EXISTS public.ai_spend_reservations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  month           date NOT NULL,
  amount_microusd bigint NOT NULL CHECK (amount_microusd > 0),
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_spend_reservations_org_month_idx ON public.ai_spend_reservations (org_id, month);

ALTER TABLE public.ai_spend_month ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_spend_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_spend_month, public.ai_spend_reservations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_spend_month, public.ai_spend_reservations TO service_role;

-- 3. Reserve: under a row lock on the company's month, refuse when spent + live reservations + this run > cap.
CREATE OR REPLACE FUNCTION public.ai_spend_reserve(p_org_id uuid, p_amount bigint, p_cap bigint, p_lease_seconds integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_month date := date_trunc('month', arx_private.org_date(p_org_id, now()))::date;
  v_spent bigint;
  v_held bigint;
  v_id uuid;
BEGIN
  IF p_org_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_cap IS NULL OR p_cap < 0
     OR p_lease_seconds IS NULL OR p_lease_seconds < 1 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'ai_spend_reserve: bad arguments' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.ai_spend_month (org_id, month) VALUES (p_org_id, v_month) ON CONFLICT (org_id, month) DO NOTHING;
  SELECT spent_microusd INTO v_spent FROM public.ai_spend_month WHERE org_id = p_org_id AND month = v_month FOR UPDATE;
  DELETE FROM public.ai_spend_reservations WHERE org_id = p_org_id AND month = v_month AND expires_at <= now();
  SELECT coalesce(sum(amount_microusd), 0) INTO v_held FROM public.ai_spend_reservations WHERE org_id = p_org_id AND month = v_month;
  IF v_spent + v_held + p_amount > p_cap THEN
    RETURN jsonb_build_object('ok', false, 'month', v_month, 'used_microusd', v_spent + v_held);
  END IF;
  INSERT INTO public.ai_spend_reservations (org_id, month, amount_microusd, expires_at)
    VALUES (p_org_id, v_month, p_amount, now() + make_interval(secs => p_lease_seconds))
    RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'month', v_month, 'reservation_id', v_id);
END
$$;

-- 4. Settle: the run's real cost replaces its reservation (0 when nothing was spent). Once per reservation; a second call
-- (or a reservation already expired and cleared) still books the real cost against the month it was reserved in.
CREATE OR REPLACE FUNCTION public.ai_spend_settle(p_org_id uuid, p_reservation_id uuid, p_actual bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_month date;
BEGIN
  IF p_org_id IS NULL OR p_reservation_id IS NULL OR p_actual IS NULL OR p_actual < 0 THEN
    RAISE EXCEPTION 'ai_spend_settle: bad arguments' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.ai_spend_reservations WHERE id = p_reservation_id AND org_id = p_org_id RETURNING month INTO v_month;
  IF v_month IS NULL THEN
    IF p_actual = 0 THEN RETURN jsonb_build_object('ok', true, 'settled', false); END IF;
    v_month := date_trunc('month', arx_private.org_date(p_org_id, now()))::date;
  END IF;
  INSERT INTO public.ai_spend_month (org_id, month, spent_microusd, runs, updated_at)
    VALUES (p_org_id, v_month, p_actual, 1, now())
    ON CONFLICT (org_id, month) DO UPDATE
      SET spent_microusd = public.ai_spend_month.spent_microusd + EXCLUDED.spent_microusd,
          runs = public.ai_spend_month.runs + 1,
          updated_at = now();
  RETURN jsonb_build_object('ok', true, 'settled', true, 'month', v_month);
END
$$;

REVOKE ALL ON FUNCTION public.ai_spend_reserve(uuid, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_spend_settle(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_spend_reserve(uuid, bigint, bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_spend_settle(uuid, uuid, bigint) TO service_role;
