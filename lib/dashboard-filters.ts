/**
 * The dashboard's page-wide filters (Nathan, 2026-12-23, from Evan's "Live analytics cockpit"): a Division and a date range,
 * kept in the URL so a link, a refresh and the Back button all land on the same view. Pure and client-safe.
 *
 * Division = the company's own trades list (`org_trades`, lib/org-trades.ts: roofing / gutters / siding for one company, lawn care /
 * landscaping / clean-up for another), the same list the job board, the schedule and Profit by division read. Never a second list.
 *
 * Which card honors which filter is said HERE (`cardFilterSupport`), from the card's own source, so a card can never claim a filter
 * its numbers ignore. A card that cannot honor an active filter keeps its own numbers and says so in small text (`filterNote`):
 * "All divisions", "This month".
 *
 * URL: `?division=<trade slug>&dates=week|month|30d|quarter|custom&from=YYYY-MM-DD&to=YYYY-MM-DD&focus=1`.
 * Nothing set = every card on its own dates, every division (the dashboard exactly as before).
 */
import type { CardData, DashboardCard } from '@/lib/dashboard-cards'
import { BILLING_LOOKBACK_DAYS } from '@/lib/service-billing'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'

export const DATE_RANGES = ['week', 'month', '30d', 'quarter', 'custom'] as const
export type DateRangeKey = (typeof DATE_RANGES)[number]
export const DATE_RANGE_LABELS: Record<DateRangeKey, string> = { week: 'This week', month: 'This month', '30d': 'Last 30 days', quarter: 'This quarter', custom: 'Custom dates' }
/** A custom range is at most a year and a day (one read per card; the report runner caps rows anyway). */
export const MAX_CUSTOM_DAYS = 366

export type DashboardFilters = {
  /** A trade slug from the company's list; null = all divisions. */
  division: string | null
  /** null = each card on its own dates. */
  dates: DateRangeKey | null
  /** Custom range only: first and last company day (inclusive). */
  from: string | null
  to: string | null
  /** Focus mode: no menu, only the cards (a wall screen or a meeting). */
  focus: boolean
}
export const NO_FILTERS: DashboardFilters = Object.freeze({ division: null, dates: null, from: null, to: null, focus: false }) as DashboardFilters

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/
const SLUG_RE = /^[a-z][a-z0-9_]{0,39}$/
/** A real calendar day (Feb 30 is not one: it would roll into March). */
const isYmd = (v: unknown): v is string => typeof v === 'string' && YMD_RE.test(v) && Number(v.slice(5, 7)) >= 1 && Number(v.slice(5, 7)) <= 12 && Number(v.slice(8, 10)) >= 1 && Number(v.slice(8, 10)) <= 31 && addDaysYmd(v, 0) === v

type ParamSource = URLSearchParams | Record<string, string | string[] | undefined> | null | undefined
function param(src: ParamSource, k: string): string | null {
  if (!src) return null
  if (typeof (src as URLSearchParams).get === 'function') return (src as URLSearchParams).get(k)
  const v = (src as Record<string, string | string[] | undefined>)[k]
  return Array.isArray(v) ? v[0] ?? null : v ?? null
}

/**
 * Tolerant read of the URL. A division that is not one of `divisions` (the company's trade slugs) is dropped; a custom range needs
 * two real days, from ≤ to, at most MAX_CUSTOM_DAYS long — anything else falls back to no date filter (never an error page).
 */
export function parseDashboardFilters(src: ParamSource, divisions: readonly string[]): DashboardFilters {
  const div = param(src, 'division')
  const division = div && SLUG_RE.test(div) && divisions.includes(div) ? div : null
  const raw = param(src, 'dates')
  let dates: DateRangeKey | null = (DATE_RANGES as readonly string[]).includes(raw ?? '') ? (raw as DateRangeKey) : null
  let from: string | null = null
  let to: string | null = null
  if (dates === 'custom') {
    const f = param(src, 'from')
    const t = param(src, 'to')
    if (isYmd(f) && isYmd(t) && f <= t && daysBetweenYmd(f, t) < MAX_CUSTOM_DAYS) { from = f; to = t }
    else dates = null
  }
  return { division, dates, from, to, focus: param(src, 'focus') === '1' }
}

/** The query string for a set of filters (no leading "?"; empty when nothing is set). Round-trips with parseDashboardFilters. */
export function filtersToQuery(f: DashboardFilters, extra: Record<string, string | null | undefined> = {}): string {
  const q = new URLSearchParams()
  if (f.division) q.set('division', f.division)
  if (f.dates) q.set('dates', f.dates)
  if (f.dates === 'custom' && f.from && f.to) { q.set('from', f.from); q.set('to', f.to) }
  if (f.focus) q.set('focus', '1')
  for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v)
  return q.toString()
}

export const hasActiveFilters = (f: DashboardFilters): boolean => !!f.division || !!f.dates

/* ------------------------------------------------------------------------ *
 * The span a date filter covers, in the company's calendar days
 * ------------------------------------------------------------------------ */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayText = (ymd: string) => `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}`

/** "Dec 1 – 23", "Nov 24 – Dec 23", "Dec 23", with the year only when the span is not in `today`'s year. */
export function spanLabel(from: string, to: string, today: string): string {
  const year = (ymd: string) => (ymd.slice(0, 4) !== today.slice(0, 4) ? `, ${ymd.slice(0, 4)}` : '')
  if (from === to) return `${dayText(from)}${year(from)}`
  const sameMonth = from.slice(0, 7) === to.slice(0, 7)
  const left = from.slice(0, 4) !== to.slice(0, 4) ? `${dayText(from)}${year(from)}` : dayText(from)
  return `${left} – ${sameMonth ? Number(to.slice(8, 10)) : dayText(to)}${year(to)}`
}

export type FilterSpan = { from: string; to: string; label: string }

/**
 * The company days a date filter covers. `today` is the company's own today (lib/timezone.ts `ymdInZone`); the week is Sunday
 * through Saturday like every other dashboard week; the quarter is the calendar quarter. null = no date filter.
 */
export function filterSpan(f: Pick<DashboardFilters, 'dates' | 'from' | 'to'>, today: string): FilterSpan | null {
  if (!f.dates) return null
  let from: string
  let to: string
  if (f.dates === 'week') {
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay()
    from = addDaysYmd(today, -weekday)
    to = addDaysYmd(from, 6)
  } else if (f.dates === 'month') {
    from = `${today.slice(0, 7)}-01`
    to = addDaysYmd(`${addDaysYmd(`${today.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1)
  } else if (f.dates === '30d') {
    from = addDaysYmd(today, -29)
    to = today
  } else if (f.dates === 'quarter') {
    const m = Number(today.slice(5, 7))
    const qStart = Math.floor((m - 1) / 3) * 3 + 1
    from = `${today.slice(0, 4)}-${String(qStart).padStart(2, '0')}-01`
    const after = qStart + 3 > 12 ? `${Number(today.slice(0, 4)) + 1}-01-01` : `${today.slice(0, 4)}-${String(qStart + 3).padStart(2, '0')}-01`
    to = addDaysYmd(after, -1)
  } else {
    if (!f.from || !f.to) return null
    from = f.from
    to = f.to
  }
  return { from, to, label: spanLabel(from, to, today) }
}

/* ------------------------------------------------------------------------ *
 * Which card honors which filter
 * ------------------------------------------------------------------------ */

/**
 * How a card's numbers can be narrowed. `division`: 'trade' = the Revenue report's billed rows carry the trade's label (collected
 * rows carry none, so a collected card never claims it); 'jobType' = the job's `job_type` (its trade slug; a job of several
 * trades is "mixed" and in no single division, like Profit by division's "No division"). `dates` = the card's window can be
 * replaced by the filter's days.
 */
export type FilterSupport = { division: 'trade' | 'jobType' | false; dates: boolean }

const JOBS_BOARD: Record<string, FilterSupport> = {
  today: { division: 'jobType', dates: false },
  doneWeek: { division: 'jobType', dates: true },
  stages: { division: 'jobType', dates: false },
  progress: { division: 'jobType', dates: true },
  // Work distribution IS the split by division: it always shows every division (the one picked is marked), over the dates.
  divisions: { division: false, dates: true },
}
const PROJECTS: Record<string, FilterSupport> = {
  active: { division: 'jobType', dates: false },
  backlog: { division: 'jobType', dates: false },
}
const NONE: FilterSupport = { division: false, dates: false }

export function cardFilterSupport(card: Pick<DashboardCard, 'source'>): FilterSupport {
  const src = card.source
  if (src.kind === 'report') {
    const dates = src.range === 'week' || src.range === 'month'
    const division = src.spec.dataset === 'revenue' && src.spec.metric.kind === 'sum' && src.spec.metric.column === 'billed' && src.read === 'total' ? 'trade' as const : false as const
    return { division, dates }
  }
  if (src.kind === 'loader' && src.loader === 'jobsBoard') return JOBS_BOARD[src.measure] ?? NONE
  if (src.kind === 'loader' && src.loader === 'projects') return PROJECTS[src.measure] ?? NONE
  return NONE
}

/** The dates a card keeps when it cannot take the filter's dates, said in two or three words. */
const OWN_DATES: Record<string, string> = {
  'jobs-today': 'Today', 'jobs-by-stage': 'Right now', 'projects-active': 'Right now', 'projects-backlog': 'Right now', 'open-pipeline': 'Right now',
  'my-quotes-out': 'Right now', 'ar-aging': 'Right now', 'unpaid-overdue': 'Right now', 'unpaid-count': 'Right now', 'deals-by-stage': 'Right now',
  'needs-you': 'Today', 'my-appointments-today': 'Today', 'office-crews-today': 'Today', 'visits-left-today': 'Today', 'office-not-assigned': 'Right now',
  'billed-7d': 'Last 7 days', 'won-vs-lost': 'Last 30 days', 'win-rate': 'This month', 'monthly-goal': 'This month', 'profit-month': 'This month',
  'production-progress': 'Right now',
  'revenue-per-crew-hour': 'This week', 'visits-done-week': 'This week', 'visits-skipped-week': 'This week', 'visits-moved-week': 'This week',
  'quotes-sent-week': 'This week', 'quotes-won-week': 'This week', 'dollars-sold-week': 'This week', 'my-sales-goal': 'This week', salespeople: 'This week', crews: 'This week',
  'projects-cost-vs-estimate': 'Right now', 'qb-problems': 'Right now', 'renewals-open': 'Right now', 'next-season-plans': 'Right now', 'offseason-unpaid': 'Right now', 'weather-work': 'Next 7 days',
  'unbilled-visits': `Last ${BILLING_LOOKBACK_DAYS} days`, 'appointments-week': 'This week', 'inspections-set-week': 'This week',
  'active-plans': 'Right now', 'financial-performance': 'Its own periods', mrr: '12 months from this month', 'job-hours': 'Open jobs', 'classic-team-scoreboard': 'This week', 'ops-overview': 'Its own dates',
}
export function ownDatesNote(card: Pick<DashboardCard, 'key' | 'label'>): string {
  if (OWN_DATES[card.key]) return OWN_DATES[card.key]
  if (/\bthis week\b/i.test(card.label)) return 'This week'
  if (/\bthis month\b/i.test(card.label)) return 'This month'
  if (/\btoday\b/i.test(card.label)) return 'Today'
  return 'Its own dates'
}

const DATED_KINDS: ReadonlyArray<CardData['kind']> = ['tile', 'leaderboard', 'chart', 'list', 'goal']

/**
 * Every number says its dates (the menu's first choice is "Each box's own dates"). A box whose name and note name no period gets its own dates as its small line
 * ("Right now"). A card a page filter narrowed, or that already carries a note, is left alone: the bar or the note says it.
 */
export function sayDates(card: CardData): CardData {
  if (!DATED_KINDS.includes(card.kind) || card.filterNote || (card as { filtered?: boolean }).filtered) return card
  const said = `${card.label} ${'sub' in card ? card.sub ?? '' : ''}`
  if (/\b(this (week|month)|today|now|(last|next) \d+ (days|months))\b/i.test(said)) return card
  const note = OWN_DATES[card.key]
  return note ? { ...card, filterNote: note } : card
}

/** A card's name once the filter sets its dates: the period words go ("Sold this month" → "Sold"); the bar above says the dates. */
export function periodFreeLabel(label: string): string {
  const out = label.replace(/\s+this (week|month)\b/i, '').replace(/,\s*last 7 days$/i, '').trim()
  return out || label
}

/** The small line on a card that cannot honor an active filter ("All divisions · This month"); null when it honors all of them. */
export function filterNoteFor(card: Pick<DashboardCard, 'key' | 'label' | 'source'>, active: { division: boolean; dates: boolean }): string | null {
  const s = cardFilterSupport(card)
  const parts: string[] = []
  if (active.division && !s.division && !(card.source.kind === 'loader' && card.source.loader === 'jobsBoard' && card.source.measure === 'divisions')) parts.push('All divisions')
  if (active.dates && !s.dates) parts.push(ownDatesNote(card))
  return parts.length ? parts.join(' · ') : null
}

/** Does any of these cards take a page filter? (else the filter bar is not drawn: a sales rep's own numbers, a crew's day). */
export function anyCardTakesFilters(cards: ReadonlyArray<Pick<DashboardCard, 'source'> | undefined>): boolean {
  return cards.some((c) => {
    if (!c) return false
    const s = cardFilterSupport(c)
    return !!s.division || s.dates
  })
}
