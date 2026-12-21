-- Prize request idempotency (iPhone app): one request per (company, person, request_key). Additive and nullable;
-- WRITTEN, NOT APPLIED (owner approves). The app code works without it (audit-row lookup) and starts using the key
-- column as soon as it exists (a unique violation on the key returns the request that key already made).
ALTER TABLE public.sisu_prize_redemptions ADD COLUMN IF NOT EXISTS request_key text NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sisu_prize_redemptions_request_key_uidx
  ON public.sisu_prize_redemptions (org_id, user_id, request_key)
  WHERE request_key IS NOT NULL;
