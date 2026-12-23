/**
 * Pay this week: the screen's plain-words view of the week the server already computed (lib/payroll-pay-week.ts). Pure, client-safe.
 * No money here: every amount is read from the week as it is (PAY_LINE_SOURCES totals, the Approve transaction's own `canApprove`).
 */
import type { PayWeek, PayWeekNeed } from '@/lib/payroll-pay-week'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const parse = (ymd: string) => {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
  return { y, m, d }
}

/** "Dec 10–16", "Nov 30 – Dec 6", "Dec 28, 2026 – Jan 3, 2027" (calendar dates as stored; no clock involved). */
export function weekRangeWords(start: string, end: string): string {
  const a = parse(start)
  const b = parse(end)
  if (a.y !== b.y) return `${MONTHS[a.m - 1]} ${a.d}, ${a.y} – ${MONTHS[b.m - 1]} ${b.d}, ${b.y}`
  if (a.m !== b.m) return `${MONTHS[a.m - 1]} ${a.d} – ${MONTHS[b.m - 1]} ${b.d}`
  return `${MONTHS[a.m - 1]} ${a.d}–${b.d}`
}

/** "Fri Dec 25": a calendar date's own weekday (noon UTC, so no zone can move it). */
export function dayWords(ymd: string): string {
  const { y, m, d } = parse(ymd)
  return `${DAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]} ${MONTHS[m - 1]} ${d}`
}

/**
 * The one top line: "Pay week Dec 10–16" + "Payday Fri Dec 18". `todayYmd` is the COMPANY's date (never the phone's calendar):
 * an open week whose payday has gone by says so ("Payday was …"), so a week left unapproved is never mistaken for this week.
 */
export function weekHeadline(week: Pick<PayWeek, 'period' | 'state'>, todayYmd: string): { range: string; payday: string; overdue: boolean } {
  const overdue = week.state === 'draft' && week.period.payDate.slice(0, 10) < todayYmd
  return {
    range: `Pay week ${weekRangeWords(week.period.weekStart, week.period.weekEnding)}`,
    payday: `${overdue ? 'Payday was' : 'Payday'} ${dayWords(week.period.payDate)}`,
    overdue,
  }
}

export type PayWeekScreenState = 'approved' | 'fix' | 'ready' | 'nothing'

/**
 * Which state the page shows. Approve appears only when the server says Approve has something to DO (`canApprove`: money to pay,
 * jobs to snapshot or balances to carry) or names why it is blocked (`blockedBy`); otherwise there is nothing to pay and no Approve
 * button at all. Open items never change whether Approve may run (an item left undone waits for next week, as before).
 */
export function payWeekScreen(week: Pick<PayWeek, 'state' | 'canApprove' | 'blockedBy' | 'needs' | 'warnings'>, skipped: Record<string, boolean> = {}) {
  const draft = week.state === 'draft'
  const openNeeds = draft ? week.needs.filter((n) => !(n.kind === 'bonus' && skipped[n.id])) : []
  const showApprove = draft && (week.canApprove || !!week.blockedBy)
  const fixCount = draft ? openNeeds.length + week.warnings.length : 0
  const state: PayWeekScreenState = !draft ? 'approved' : fixCount > 0 ? 'fix' : showApprove ? 'ready' : 'nothing'
  return { state, showApprove, openNeeds, fixCount }
}

/** "Evan Waltz has no pay plan, so they are paid nothing" when the item is about one person; the server's own words otherwise. */
export function plansHeadline(n: Extract<PayWeekNeed, { kind: 'plans' }>): { text: string; names: string[] } {
  if (n.names.length === 1 && /^1 person has /.test(n.text)) return { text: n.text.replace(/^1 person has /, `${n.names[0]} has `), names: [] }
  return { text: n.text, names: n.names }
}

/** Previous / next week, from the server's own list of closed weeks (nothing after the latest closed week). */
export function neighbourWeeks(week: Pick<PayWeek, 'period' | 'earlier'>): { prev: string | null; next: string | null } {
  const cur = week.period.weekEnding
  const older = week.earlier.filter((e) => e.weekEnding < cur).sort((a, b) => (a.weekEnding < b.weekEnding ? 1 : -1))
  const newer = week.earlier.filter((e) => e.weekEnding > cur).sort((a, b) => (a.weekEnding < b.weekEnding ? -1 : 1))
  return { prev: older[0]?.id ?? null, next: newer[0]?.id ?? null }
}
