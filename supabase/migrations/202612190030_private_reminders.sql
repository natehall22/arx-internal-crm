-- Private reminders (2026-12-19, Precision Maintenance owner request): a reminder can be marked private so only its maker, its
-- assignee and the people listed in visible_user_ids see it; owner / admin / operations no longer see it in "Everyone's reminders".
-- Same reader-list shape as private notes (activities.visible_user_ids, 202612010010). The ONE rule is `canReadReminder` in
-- lib/reminders.ts.
--
-- Additive and nullable: NULL / false = a normal reminder (every row today). The table stays service-role only (RLS on, no
-- policies, no grants since 202611300191), so there is no member read policy to tighten. Same-company / active checks on the
-- listed ids happen in the app (lib/reminders.ts `cleanViewerIds`).
--
-- Deploy order: either. The code falls back to "not private" when these columns are missing, and refuses to SAVE a private
-- reminder (plain 409) until this is applied.
--
-- Rollback: ALTER TABLE public.reminders DROP CONSTRAINT IF EXISTS reminders_visible_users_private,
--   DROP CONSTRAINT IF EXISTS reminders_visible_users_max, DROP COLUMN IF EXISTS visible_user_ids, DROP COLUMN IF EXISTS is_private;

ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS is_private boolean;
ALTER TABLE public.reminders ADD COLUMN IF NOT EXISTS visible_user_ids uuid[];

COMMENT ON COLUMN public.reminders.is_private IS 'true = only the maker, the assignee and visible_user_ids see it (lib/reminders.ts canReadReminder). NULL/false = normal.';
COMMENT ON COLUMN public.reminders.visible_user_ids IS 'Extra readers of a private reminder (active users of the same company, checked by the app). NULL unless is_private.';

-- The list belongs to private rows only, and is capped like private notes. New table rows only (no existing row has a list).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reminders_visible_users_private') THEN
    ALTER TABLE public.reminders ADD CONSTRAINT reminders_visible_users_private
      CHECK (visible_user_ids IS NULL OR is_private IS TRUE) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reminders_visible_users_max') THEN
    ALTER TABLE public.reminders ADD CONSTRAINT reminders_visible_users_max
      CHECK (visible_user_ids IS NULL OR cardinality(visible_user_ids) <= 50) NOT VALID;
  END IF;
END $$;
