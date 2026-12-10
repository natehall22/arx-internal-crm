-- Customer self-booking links for checkups (Nathan, 2026-12-10). Additive / nullable only; nothing existing changes.
--
-- A past customer with a due inspection gets an emailed link (/book/<token>) where they pick their own time. The token is
-- random (256-bit); only its SHA-256 is stored, so a database read never yields a working link. One live link per checkup:
-- issuing a new one overwrites the hash, so an older link stops working (lib/checkup-self-booking.ts, the one issuer; a working link is only replaced on purpose).
--
--   booking_token_hash        sha256 hex of the live link's token (NULL = no link)
--   booking_link_created_at   when that link was made
--   booking_link_expires_at   when that link stops working, fixed when it is made (the company's link days at that moment;
--                             a later settings change never revives or shortens a link already sent)
--   booking_link_created_by   who made it (NULL = a script / system)
--   customer_booked_at        when the customer last booked through the link (the booking itself is the usual
--                             status/booked_* columns, written by scheduleCheckup with updated_by NULL)
--
-- Deploy: apply BEFORE the code. Without it, "Copy booking link" answers "needs a database update" and /book shows
-- "not active"; nothing else reads these columns.
-- Rollback: DROP INDEX public.job_checkups_booking_token_hash_key; ALTER TABLE public.job_checkups DROP COLUMN ... (each column).

BEGIN;

ALTER TABLE public.job_checkups
  ADD COLUMN IF NOT EXISTS booking_token_hash text NULL CHECK (booking_token_hash IS NULL OR booking_token_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS booking_link_created_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS booking_link_expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS booking_link_created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS customer_booked_at timestamptz NULL;

CREATE UNIQUE INDEX IF NOT EXISTS job_checkups_booking_token_hash_key
  ON public.job_checkups (booking_token_hash) WHERE booking_token_hash IS NOT NULL;

COMMIT;
