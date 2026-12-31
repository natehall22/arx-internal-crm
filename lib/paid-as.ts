/**
 * "Paid as": employee (W-2), contractor (1099) or an owner who takes draws. Client-safe, pure. The reads and writes are in
 * lib/paid-as-db.ts.
 *
 * A LABEL ONLY: no pay calculation, week total, approval or commission reads it (test-locked in lib/__tests__/paid-as.test.ts and payroll-pay-week-parity.test.ts).
 * It is kept per person with a start day. Pay takes the type in force on the LAST day of the pay week it was earned in, so a switch
 * counts from the pay week its day falls in and every check from before keeps its old type, whatever day that check is paid.
 */
import type { LateWeek } from '@/lib/pay-year'

export const PAID_AS = ['w2', '1099', 'owner'] as const
export type PaidAs = (typeof PAID_AS)[number]

export const isPaidAs = (v: unknown): v is PaidAs => (PAID_AS as readonly unknown[]).includes(v)

export const PAID_AS_LABEL: Record<PaidAs, string> = { w2: 'Employee (W-2)', '1099': 'Contractor (1099)', owner: 'Owner (draws)' }
/** The small mark beside a name, and the column in a file. */
export const PAID_AS_SHORT: Record<PaidAs, string> = { w2: 'W-2', '1099': '1099', owner: 'Owner' }
export const NOT_SET = 'Not set'

/** "From the start": every check the person ever had. */
export const PAID_AS_FROM_START = '2000-01-01'

export type PaidAsLine = { paidAs: PaidAs; /** YYYY-MM-DD */ startsOn: string }

/** The type in force on a day: the line that started last, on or before it. `lines` in any order, one per start day. */
export function paidAsOn(lines: readonly PaidAsLine[] | undefined, day: string): PaidAs | null {
  let best: PaidAsLine | null = null
  for (const l of lines ?? []) if (l.startsOn <= day && (!best || l.startsOn > best.startsOn)) best = l
  return best?.paidAs ?? null
}

/**
 * The line under the total on pay documents. True for what the CRM does: it never takes tax out. Nothing for owners or nobody set.
 * `advanceBack` = an advance repayment came off this check, so the total is no longer simply "pay before taxes".
 */
export function payTaxLine(paidAs: PaidAs | null | undefined, advanceBack = false): string | null {
  if (paidAs === '1099') return 'No taxes were taken out. You are responsible for your own taxes.'
  if (paidAs === 'w2') return advanceBack ? 'No taxes have been taken out yet. Your advance repayment already came out of this total.' : 'This is your pay before taxes.'
  return null
}

/** The word beside the total: an employee's total is not what lands in the bank, so it never reads "net" or "to pay". */
export const payTotalWord = (paidAs: PaidAs | null | undefined, usual: string, advanceBack = false): string => (paidAs === 'w2' ? (advanceBack ? 'Total, taxes not out yet' : 'Total before taxes') : usual)

/** An advance repayment is on the check (a pay line's `adjustmentKind`, a statement adjustment's `kind`). */
export const hasAdvanceBack = (lines: ReadonlyArray<{ adjustmentKind?: string; kind?: string }> | undefined): boolean => (lines ?? []).some((l) => (l.adjustmentKind ?? l.kind) === 'advance_recovery')

export const HOURLY_1099_NOTE = 'Hourly pay usually means W-2. Check with your accountant.'

/**
 * How much a business may pay one contractor in a calendar year before it has to send a 1099-NEC. Set by the IRS each year (IRS Pub. 15):
 * add the next year when the IRS publishes it. A year that is not here has no known limit and the screen says so; never guess one.
 */
const CONTRACTOR_LIMIT_CENTS: Record<number, number> = { 2025: 600_00, 2026: 2_000_00, 2027: 2_100_00 }
export const contractorLimitCents = (year: number): number | null => CONTRACTOR_LIMIT_CENTS[year] ?? null

/** Where a Jan 1 to 5 check is counted, for the page and the file. */
export function newYearWords(w: { countsIn: number; approved: boolean }, year: number): string {
  const where = !w.approved ? `It counts in ${w.countsIn} once approved.` : w.countsIn === year ? 'Already in the totals above.' : `Counted in ${w.countsIn}, not here.`
  return `${where} If the money went out in December, tell your accountant.`
}

export type PaidAsTotal = { paidAs: PaidAs | null; people: number; amount: number }

/** People and dollars per type, in the fixed order W-2, 1099, owner, not set; a type nobody has is left out. Summed in cents. */
export function totalsByPaidAs(rows: ReadonlyArray<{ paidAs: PaidAs | null; amount: number }>): PaidAsTotal[] {
  return [...PAID_AS, null].flatMap((paidAs) => {
    const mine = rows.filter((r) => r.paidAs === paidAs)
    return mine.length ? [{ paidAs, people: mine.length, amount: mine.reduce((s, r) => s + Math.round(r.amount * 100), 0) / 100 }] : []
  })
}

/** The year with its weeks past payday put in: `weeks` from `loadLateWeeks`, or null when that failed and none of them could be worked out. */
export function withLateWeeks<Y extends { year: number; late: LateWeek[]; notApproved: LateWeek[]; newYear: Array<{ payDate: string; countsIn: number; approved: boolean; checks: Array<{ name: string; amount: number }> }> }>(y: Y, weeks: LateWeek[] | null): Y {
  const found = weeks ?? y.late
  const newYear = found.filter((w) => w.payDate.slice(5) <= '01-05').map((w) => ({ payDate: w.payDate, countsIn: Number(w.payDate.slice(0, 4)), approved: false, checks: [] }))
  return { ...y, late: [], notApproved: found.filter((w) => w.payDate <= `${y.year}-12-31`), newYear: [...y.newYear, ...newYear].sort((a, b) => a.payDate.localeCompare(b.payDate)) }
}
