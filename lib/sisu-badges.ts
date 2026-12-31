/**
 * How Sisu badges and person pages read (client-safe, pure): medal art, the sentence for every badge, how far along the
 * counted ones are, filter groups and "you vs them".
 */
import type { BadgeCriteriaType } from '@/lib/types/incentive'

const MEDALS = new Set(['crown', 'diamond', 'fire', 'lightning', 'medal', 'rocket', 'shield', 'star', 'target', 'trophy'])
/** The medal art of an icon key (public/sisu/medals); a key we have no art for is the plain medal. */
export const medalSrc = (iconKey: string | null | undefined): string => `/sisu/medals/${iconKey && MEDALS.has(iconKey) ? iconKey : 'medal'}.webp`

export const BADGE_GROUPS = ['Wins', 'Sales', 'Streaks', 'Activity'] as const
export type BadgeGroup = (typeof BADGE_GROUPS)[number]
export function badgeGroup(criteriaType: string): BadgeGroup {
  if (criteriaType === 'spiff_winner' || criteriaType === 'top_leaderboard') return 'Wins'
  if (criteriaType === 'first_closed_sale' || criteriaType === 'closed_sales_milestone' || criteriaType === 'close_rate_threshold') return 'Sales'
  if (criteriaType.startsWith('streak_')) return 'Streaks'
  return 'Activity'
}

// ─── What a badge takes ────────────────────────────────────────────────────────

export type BadgeRuleInput = { criteria_type: BadgeCriteriaType | string; criteria_value?: number | string | null; description?: string | null; earned?: boolean; by_hand?: boolean }
export type RuleWords = { inspection: string; inspections: string }
const ROOFING_WORDS: RuleWords = { inspection: 'inspection', inspections: 'inspections' }

/** The rules the app counts and awards by itself (app/api/sisu/sync). Every other badge is handed out by a manager. */
export function isCountedRule(badge: BadgeRuleInput): boolean {
  const t = badge.criteria_type
  return t.startsWith('first_') || (Number(badge.criteria_value ?? 0) > 0 && (t === 'doors_knocked_milestone' || t === 'closed_sales_milestone'))
}

/**
 * The one sentence for what a badge takes; every type has one. The company's own description wins. "Knock ..." while it is
 * still to get, "Knocked ..." once the app awarded it from the count.
 */
export function badgeRule(badge: BadgeRuleInput, words: RuleWords = ROOFING_WORDS): string {
  const own = badge.description?.trim()
  if (own) return own
  const n = Number(badge.criteria_value ?? 0)
  const done = !!badge.earned && !badge.by_hand
  const say = (todo: string, did: string) => (done ? did : todo)
  const times = (one: string, many: string) => (n === 1 ? one : many)
  switch (badge.criteria_type) {
    case 'first_inspection_set':
      return say(`Set your first ${words.inspection}`, `Set a first ${words.inspection}`)
    case 'first_closed_sale':
      return say('Close your first sale', 'Closed a first sale')
    case 'doors_knocked_milestone':
      return n > 0 ? `${say('Knock', 'Knocked')} ${n} ${times('door', 'doors')} in one week` : say('Reach a door-knocking milestone', 'Reached a door-knocking milestone') // roofing-ok: a door badge exists only where the company knocks doors
    case 'closed_sales_milestone':
      return n > 0 ? `${say('Close', 'Closed')} ${n} ${times('sale', 'sales')} in one month` : say('Reach a sales milestone', 'Reached a sales milestone')
    case 'inspections_set_milestone':
      return n > 0 ? `${say('Set', 'Set')} ${n} ${times(words.inspection, words.inspections)} in one week` : say(`Reach an ${words.inspection} milestone`, `Reached an ${words.inspection} milestone`)
    case 'streak_weekly_inspections':
      return `${say('Hit', 'Hit')} the weekly ${words.inspection} goal ${n > 0 ? n : 'several'} weeks in a row`
    case 'streak_weekly_sales':
      return `${say('Hit', 'Hit')} the weekly sales goal ${n > 0 ? n : 'several'} weeks in a row`
    case 'close_rate_threshold':
      return `${say('Reach', 'Reached')} a ${n > 0 ? `${n}%` : 'strong'} close rate`
    case 'spiff_winner':
      return say('Finish 1st in a contest or heat', 'Finished 1st in a contest or heat')
    case 'top_leaderboard':
      return say('Finish 1st on the leaderboard', 'Finished 1st on the leaderboard')
    default:
      return say('Earn it from your manager', 'Earned from a manager')
  }
}

export const MANAGER_GIVES = 'A manager gives this one.'
/** The sentence, saying so when nothing counts it: otherwise "10 of 10" could sit there and never arrive. */
export function badgeCriteriaHint(badge: BadgeRuleInput, words: RuleWords = ROOFING_WORDS): string {
  const rule = badgeRule(badge, words)
  return isCountedRule(badge) ? rule : `${rule.replace(/[.!\s]+$/, '')}. ${MANAGER_GIVES}`
}

// ─── How far along ─────────────────────────────────────────────────────────────

/** `salesMonth` / `doorsWeek` are the running month and week (only those can still reach the mark). */
export type BadgeCounter = 'salesMonth' | 'doorsWeek' | 'salesEver' | 'apptsEver'
export type BadgeCounts = Partial<Record<BadgeCounter, number | null>>
type Noun = 'sale' | 'door' | 'appointment'
export type BadgeProgress = { have: number; need: number; noun: Noun; when: 'this month' | 'this week' | 'in total' }

const COUNTED: Record<string, { counter: BadgeCounter; noun: Noun; when: BadgeProgress['when']; first?: boolean }> = {
  closed_sales_milestone: { counter: 'salesMonth', noun: 'sale', when: 'this month' },
  doors_knocked_milestone: { counter: 'doorsWeek', noun: 'door', when: 'this week' },
  first_closed_sale: { counter: 'salesEver', noun: 'sale', when: 'in total', first: true },
  first_inspection_set: { counter: 'apptsEver', noun: 'appointment', when: 'in total', first: true },
}
export const counterFor = (badge: BadgeRuleInput): BadgeCounter | null => (isCountedRule(badge) ? COUNTED[badge.criteria_type]?.counter ?? null : null)

/** null = the app cannot count this one (or the mark is already met): never show a number for it. */
export function badgeProgressOf(badge: BadgeRuleInput, counts: BadgeCounts): BadgeProgress | null {
  const counter = counterFor(badge)
  if (!counter) return null
  const rule = COUNTED[badge.criteria_type]
  const need = rule.first ? 1 : Number(badge.criteria_value)
  const have = counts[counter]
  return have == null || have >= need ? null : { have, need, noun: rule.noun, when: rule.when }
}
export const nounFor = (p: BadgeProgress, n: number): string => (n === 1 ? p.noun : `${p.noun}s`)
export const toGoWords = (p: BadgeProgress): string => `${(p.need - p.have).toLocaleString('en-US')} more ${nounFor(p, p.need - p.have)} to go`

/** The countable badge closest to done; null when there is none. */
export function closestBadge<T extends { progress: BadgeProgress | null }>(locked: readonly T[]): T | null {
  const open = locked.filter((b) => b.progress)
  const share = (b: T) => b.progress!.have / b.progress!.need
  return [...open].sort((a, b) => share(b) - share(a) || a.progress!.need - a.progress!.have - (b.progress!.need - b.progress!.have))[0] ?? null
}

// ─── You vs them ───────────────────────────────────────────────────────────────

export type VsRow = { id: string; name: string; value: number; photo?: string | null }
export type Matchup = { you: number; them: VsRow }

/**
 * "You vs Dana" from one board's rows (same metric, same period). On your own page: the person just ahead of you.
 * null = nothing to compare: either of you is not on this board (different role), nobody is ahead, or both are at 0.
 */
export function matchup(rows: readonly VsRow[], personId: string, viewerId: string): Matchup | null {
  const me = rows.find((r) => r.id === viewerId)
  if (!me) return null
  if (personId === viewerId) {
    const ahead = rows.filter((r) => r.value > me.value).sort((a, b) => a.value - b.value || a.name.localeCompare(b.name))[0]
    return ahead ? { you: me.value, them: ahead } : null
  }
  const them = rows.find((r) => r.id === personId)
  if (!them || (me.value <= 0 && them.value <= 0)) return null
  return { you: me.value, them }
}
