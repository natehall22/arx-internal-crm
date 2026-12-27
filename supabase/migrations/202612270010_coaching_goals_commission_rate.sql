-- Team Coaching → Save Goals writes the commission rate a manager typed for someone with no comp plan.
-- Migration 098 lists this column, but the live table was made without it, so every save failed.
-- Additive and nullable: nothing reads or writes differently until a rate is typed. applied 2026-12-27 (approved by Nathan).
ALTER TABLE public.coaching_goals ADD COLUMN IF NOT EXISTS commission_rate_override numeric(5,2);

COMMENT ON COLUMN public.coaching_goals.commission_rate_override IS 'Commission rate (percent) used for the goal math when the person has no comp plan. NULL = use the comp plan.';

NOTIFY pgrst, 'reload schema';

-- Rollback: ALTER TABLE public.coaching_goals DROP COLUMN IF EXISTS commission_rate_override;
