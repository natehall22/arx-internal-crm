/**
 * Naming note: this feature is branded "Heat" in the product (SisuHubNav's "Heats"
 * tab, matching the Sisu Setter Ramp naming convention) — "SPIFF" was
 * reference-only terminology that shouldn't have stuck in the code (renamed
 * 2026-08-25). The TYPE names below reflect that. The underlying Postgres tables
 * (`spiff_programs`, `spiff_achievements`) and their columns, plus the
 * `criteria_type: 'spiff_winner'` value already stored on 2 live incentive_badges
 * rows, still say "spiff" — renaming those is a real schema/data migration, not a
 * TypeScript rename, and is deliberately NOT done here. Field names below that
 * mirror a DB column (e.g. `spiff_program_id`, `payroll_cycle_id`) keep their DB
 * spelling for exactly that reason.
 */

export type HeatTriggerMetric =
  | 'inspections_set'
  | 'inspections_sat'
  | 'closed_sales'
  | 'closed_revenue'
  | 'doors_knocked'
  | 'close_rate'
  | 'upgrade_attached'
  | 'soft_wash_sales'

export type HeatRewardType = 'cash' | 'gift_card' | 'recognition' | 'prize'

export type HeatStatus = 'draft' | 'active' | 'completed' | 'cancelled'

export type BadgeCriteriaType =
  | 'first_inspection_set'
  | 'first_closed_sale'
  | 'inspections_set_milestone'
  | 'closed_sales_milestone'
  | 'doors_knocked_milestone'
  | 'streak_weekly_inspections'
  | 'streak_weekly_sales'
  | 'close_rate_threshold'
  | 'spiff_winner'
  | 'top_leaderboard'

/** Row shape from the `spiff_programs` table — see the naming note above. */
export interface Heat {
  id: string
  org_id: string
  created_by: string
  name: string
  description: string | null
  trigger_metric: HeatTriggerMetric
  threshold: number
  reward_type: HeatRewardType
  reward_amount: number | null
  reward_note: string | null
  eligible_roles: string[]
  is_public: boolean
  starts_at: string
  ends_at: string
  status: HeatStatus
  payroll_cycle_id: string | null
  created_at: string
  updated_at: string
}

/** Row shape from the `spiff_achievements` table — see the naming note above. */
export interface HeatAchievement {
  id: string
  org_id: string
  spiff_program_id: string
  user_id: string
  current_value: number
  qualified: boolean
  qualified_at: string | null
  payout_amount: number | null
  paid_at: string | null
  payroll_period_id: string | null
  created_at: string
  updated_at: string
  users?: { full_name: string; role: string }
}

export interface IncentiveBadge {
  id: string
  org_id: string
  name: string
  description: string | null
  icon_key: string
  color_hex: string
  criteria_type: BadgeCriteriaType
  criteria_value: number | null
  is_active: boolean
  sort_order: number
  image_url: string | null
  created_at: string
  updated_at: string
}

export interface UserBadge {
  id: string
  org_id: string
  user_id: string
  badge_id: string
  awarded_at: string
  awarded_by: string | null
  note: string | null
  incentive_badges: IncentiveBadge
}
