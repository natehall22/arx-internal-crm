/** The words and starting values of Admin → Sisu → Heats / Cycles / Badges. */
import type { BadgeCriteriaType, HeatRewardType, HeatStatus, HeatTriggerMetric, IncentiveCycleCadence } from '@/lib/types/incentive'
import { todayYmd } from '@/lib/timezone'
import { addDaysYmd } from '@/lib/service-plans'

export const TRIGGER_METRIC_LABELS: Record<HeatTriggerMetric, string> = {
  inspections_set: 'Inspections Set',
  inspections_sat: 'Inspections Sat',
  closed_sales: 'Closed Sales',
  closed_revenue: 'Closed Revenue ($)',
  doors_knocked: 'Doors Knocked',
  close_rate: 'Close Rate (%)',
  upgrade_attached: 'Upgrade Attached',
  soft_wash_sales: 'Soft wash sales',
}

export const THRESHOLD_LABELS: Record<HeatTriggerMetric, string> = {
  inspections_set: 'Number of inspections',
  inspections_sat: 'Number of sat inspections',
  closed_sales: 'Number of closed sales',
  closed_revenue: 'Revenue target ($)',
  doors_knocked: 'Number of doors knocked',
  close_rate: 'Close rate target (%)',
  upgrade_attached: 'Number of upgrades attached',
  soft_wash_sales: 'Number of soft wash sales',
}

/** How a reward type reads on its button. */
export const REWARD_TYPE_LABELS: Record<HeatRewardType, string> = { cash: 'Cash', gift_card: 'Gift Card', recognition: 'Recognition Only', prize: 'Prize' }
/** A reward with no dollar amount (recognition, or a prize: a thing handed out). */
export const rewardHasNoAmount = (t: HeatRewardType) => t === 'recognition' || t === 'prize'
/** One line for a heat's reward in the list and the review step ("Prize · Company hat", "$100", "Recognition"). */
export function rewardSummary(h: { reward_type: HeatRewardType; reward_amount: number | string | null; reward_note: string | null }): string {
  if (h.reward_type === 'recognition') return 'Recognition'
  if (h.reward_type === 'prize') return h.reward_note ? `Prize · ${h.reward_note}` : 'Prize'
  return `$${h.reward_amount || 0}${h.reward_type === 'gift_card' ? ' (gift card)' : ''}`
}

export type HeatOptionsState = { metrics: HeatTriggerMetric[]; rewardTypes: HeatRewardType[]; prizeItems: Array<{ id: string; name: string }> }

export const BADGE_CRITERIA_LABELS: Record<BadgeCriteriaType, string> = {
  // Auto-awarded by the sync engine (api/sisu/sync)
  first_inspection_set: 'First Inspection Set',
  first_closed_sale: 'First Closed Sale',
  doors_knocked_milestone: 'Doors Knocked Milestone (weekly threshold)',
  closed_sales_milestone: 'Closed Sales Milestone (this month)',
  // Shown in UI; auto-award not wired yet — use manual award or wait for engine
  inspections_set_milestone: 'Inspections Set Milestone (this week)',
  streak_weekly_inspections: 'Streak: Weekly Inspections',
  streak_weekly_sales: 'Streak: Weekly Sales',
  close_rate_threshold: 'Close Rate Threshold',
  // Manual-only: these are awarded by admins — no automated trigger exists
  spiff_winner: 'Heat Winner',
  top_leaderboard: 'Top Leaderboard',
}

export const ELIGIBLE_ROLE_OPTIONS = [
  { value: 'setter', label: 'Field Marketer / Setter' },
  { value: 'sales_rep', label: 'Closer' },
  { value: 'sales_manager', label: 'Sales Manager' },
]

export const CRITERIA_VALUE_REQUIRED: BadgeCriteriaType[] = [
  'inspections_set_milestone',
  'closed_sales_milestone',
  'doors_knocked_milestone',
  'streak_weekly_inspections',
  'streak_weekly_sales',
  'close_rate_threshold',
]

// ─── types ───────────────────────────────────────────────────────────────────

export interface SimpleUser {
  id: string
  full_name: string
  role: string
}

export interface HeatFormState {
  name: string
  description: string
  trigger_metric: HeatTriggerMetric
  threshold: string
  reward_type: HeatRewardType
  reward_amount: string
  reward_note: string
  eligible_roles: string[]
  is_public: boolean
  starts_at: string
  ends_at: string
  status: HeatStatus
}

export interface CycleFormState {
  cadence: IncentiveCycleCadence
  label: string
  starts_at: string
  ends_at: string
}

export interface BadgeFormState {
  name: string
  description: string
  icon_key: string
  color_hex: string
  criteria_type: BadgeCriteriaType
  criteria_value: string
  is_active: boolean
}

// ─── defaults ────────────────────────────────────────────────────────────────

export function defaultHeatForm(timeZone: string, rewardTypes: readonly HeatRewardType[] = ['cash']): HeatFormState {
  const today = todayYmd(timeZone)
  const oneWeek = addDaysYmd(todayYmd(timeZone), 7)
  return {
    name: '',
    description: '',
    trigger_metric: 'inspections_set',
    threshold: '',
    reward_type: rewardTypes.includes('cash') ? 'cash' : 'recognition',
    reward_amount: '',
    reward_note: '',
    eligible_roles: [],
    is_public: true,
    starts_at: today,
    ends_at: oneWeek,
    status: 'draft',
  }
}

export function defaultCycleForm(timeZone: string): CycleFormState {
  const today = todayYmd(timeZone)
  const oneWeek = addDaysYmd(todayYmd(timeZone), 7)
  return {
    cadence: 'weekly',
    label: '',
    starts_at: today,
    ends_at: oneWeek,
  }
}

export function defaultBadgeForm(): BadgeFormState {
  return {
    name: '',
    description: '',
    icon_key: 'star',
    color_hex: '#F59E0B',
    criteria_type: 'first_inspection_set',
    criteria_value: '',
    is_active: true,
  }
}
