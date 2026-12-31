/**
 * What each person was paid in one calendar year, by PAY DATE, split by how they were paid (lib/paid-as.ts). For the accountant.
 *
 *  - Payroll = approved weeks whose pay day is in the year, from the ONE week total (`PAY_LINE_SOURCES`), so it is the sum of their
 *    checks. A week worked in December and paid in January is January's. Weeks not approved are not counted.
 *  - Advance paid outside payroll and taken back on a check: that check was smaller than what they earned, so what came off is added
 *    back exactly when the payroll file calls it an after-tax deduction (`exportAmounts`, the owner's own setting). One rule for both.
 *  - Outside = pay recorded on a job as made outside the CRM (owners only, `mayManageExternalPay`) and contest cash handed over by hand.
 *  - Gift cards and store prizes are listed apart ("may count too"), never inside "paid". A prize with no cost on file is counted, not priced.
 *  - The type of a check is the one in force on the last day of its pay week. A person who switched has one row per type. Outside pay goes by
 *    the pay week its job was finished in; when that is not known, by the day it was paid (`byDayPaid` counts those for people who switched).
 *  - An outside payment that names no person is in nobody's total and is never held against the 1099 limit (one line can be several
 *    people's money): each is listed with its job, on the page and in the file.
 *  - A payday is the SCHEDULED one. Jan 1 is a bank holiday, so checks scheduled Jan 1 to 5 are named, on both sides of the year.
 *    LATER: a real "paid on" date, and splitting an outside payment by person. Neither is built.
 *  - Speed: the totals (`loadPayYear`) never wait for the weeks past payday (`loadLateWeeks`, its own request); `withLateWeeks` puts them together.
 * Reads only. A failed read throws: a total that is quietly short is worse than none.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { contractorLimitCents, newYearWords, NOT_SET, PAID_AS_LABEL, paidAsOn, totalsByPaidAs, type PaidAs, type PaidAsTotal } from '@/lib/paid-as'
import { loadPaidAs, loadW9 } from '@/lib/paid-as-db'
import { loadPeriodUnitHolders } from '@/lib/comp-plan-period-unit-earnings'
import { excelCsvCell } from '@/lib/csv'
import { hasOutsidePayInYear, outsidePayOfYear } from '@/lib/external-pay-records'
import type { SuperAdminProfile } from '@/lib/super-admin'
import { mapLimit } from '@/lib/map-limit'
import { roundMoney } from '@/lib/money'
import { withTimeout } from '@/lib/host-handoff'
import { hasCommissionChangesWaiting } from '@/lib/payroll-commission-change'
import { loadWeekPeople } from '@/lib/payroll-hours'
import { loadPayWeekFull, loadUnits, toPeriod } from '@/lib/payroll-pay-week'
import { newPlanReads } from '@/lib/payroll-period-materialization'
import { PERIOD_COLS, type PeriodRow } from '@/lib/payroll-periods'
import { exportAmounts, readAdpSettings } from '@/lib/payroll-provider-export'
import { cutoffYmd, lastCutoffAtOrBefore, nextWeekCutoff } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { PAY_LINE_SOURCES, payableTotal, personTotalsFromTables } from '@/lib/payroll-week-total'
import { heatWinOwedByHand } from '@/lib/sisu-cash'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { ymdInZone, zonedInstant } from '@/lib/timezone'

type Row = Record<string, unknown>

export type PayYearRow = {
  userId: string
  name: string
  paidAs: PaidAs | null
  /** On approved checks. */
  payroll: number
  outside: number
  /** payroll + outside. */
  paid: number
  /** Gift cards and prizes that may count too. `amount` null = this viewer may not see prize dollars. */
  extras: { count: number; amount: number | null; noValue: number }
  w9: { onFile: boolean; onCrew: boolean }
  /** 1099 only: at or over the year's limit; 'extras' = only if the gifts count; 'hidden' = under it without the outside pay this viewer may not see; null = not known for this year, or not a contractor. */
  limit: 'over' | 'extras' | 'under' | 'hidden' | null
}

/** An open week past its payday. `known` false = whether it owes anything could not be worked out (or has not been yet). */
export type LateWeek = { payDate: string; weekEnding: string; known: boolean }

export type PayYear = {
  year: number
  /** false = the "Paid as" database update is not applied: everybody reads "Not set". The totals are right either way. */
  ready: boolean
  limit: number | null
  rows: PayYearRow[]
  totals: PaidAsTotal[]
  /** Outside payments of the year that name nobody here: they are in no total. null = this viewer may not see outside pay. */
  outside: {
    unmatchedAmount: number
    unmatched: Array<{ id: string; paidOn: string; jobId: string | null; jobNumber: string | null; payee: string; amount: number }>
    /** Payments to people who switched type that go by the day they were paid, because the job's finish is not known. */
    byDayPaid: number
  } | null
  /** This viewer may not see outside pay AND the company has some this year. That there is some is all it ever says. */
  outsideHidden: boolean
  /** Open weeks past their payday that still have to be looked at (`loadLateWeeks`). They are not in `notApproved` or `newYear` until `withLateWeeks`. */
  late: LateWeek[]
  /** Weeks past their payday that nobody approved and that have something to pay, by payroll's own calculation: in no total. `known` false = that could not be worked out. An empty one is left out: it can never be approved. */
  notApproved: Array<{ payDate: string; weekEnding: string; known: boolean }>
  /** Checks scheduled Jan 1 to 5, of this year and of the next: the money may really have gone out in December. */
  newYear: Array<{ payDate: string; countsIn: number; approved: boolean; checks: Array<{ name: string; amount: number }> }>
  /** Per-unit pay of weeks approved before it was stored: worked out live, so it can move a little. */
  liveUnits: { weeks: number; amount: number }
}

/** Rows of a table that may not be there yet. */
async function pages(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Row[]> {
  try {
    return await fetchSupabaseAllPages<Row>(run)
  } catch (e) {
    if (isMissingTable(e as { code?: string })) return []
    throw e
  }
}

/** How long the late weeks may take to work out, all together. The year's own totals never wait for them. */
export const LATE_WEEKS_MS = 20_000
/** Weeks worked out side by side, late ones and older ones alike. */
export const WEEKS_AT_ONCE = 5

/**
 * Which open weeks past payday have anything to pay: the same reading the Approve button goes by, looked at and never written to. A bonus still
 * waiting for a yes on that week counts, and so does somebody paid by the hour with no hours typed in. null = it could not be worked out (a
 * failed read, no time left, or a commission change that still waits to be put on some week), and the page says so.
 */
async function weeksWithPay(admin: SupabaseClient, orgId: string, ids: string[], now: Date): Promise<Map<string, boolean | null>> {
  if (!ids.length) return new Map()
  const until = Date.now() + LATE_WEEKS_MS
  const orUnknown = async (read: () => Promise<boolean | null>): Promise<boolean | null> => {
    const left = until - Date.now()
    if (left <= 0) return null
    try {
      return await withTimeout(read(), left)
    } catch (e) {
      console.error('[pay year] open week not worked out', { orgId, error: e })
      return null
    }
  }
  const waitingP = orUnknown(() => hasCommissionChangesWaiting(admin, orgId))
  // The weeks price the same waiting jobs with the same people's plans: read once for all of them.
  const reads = newPlanReads()
  return new Map(await mapLimit(ids, WEEKS_AT_ONCE, async (id) => [id, await orUnknown(async () => {
    const { week } = await loadPayWeekFull(admin, orgId, now, id, { readOnly: true, reads })
    if (week.canApprove || week.blockedBy !== null || week.needs.some((n) => n.kind === 'hours' || (n.kind === 'bonus' && !n.fromWeek))) return true
    return (await waitingP) === false ? false : null
  })] as const))
}

/** The year's pay weeks by payday (to Jan 5 of the next year), and which are open past theirs. */
async function weeksOfYear(admin: SupabaseClient, orgId: string, year: number, now: Date) {
  const [schedule, weeks] = await Promise.all([
    loadPayWeekSchedule(admin, orgId),
    fetchSupabaseAllPages<PeriodRow>((a, b) => orgDb(admin, orgId).from('payroll_periods').select(PERIOD_COLS).in('status', ['open', 'locked', 'paid']).gte('scheduled_pay_date', `${year}-01-01`).lte('scheduled_pay_date', `${year + 1}-01-05`).order('id').range(a, b)),
  ])
  const today = ymdInZone(now, schedule.timeZone)
  weeks.sort((a, b) => payDay(a).localeCompare(payDay(b)) || String(a.cutoff_at).localeCompare(String(b.cutoff_at)))
  return { schedule, weeks, late: weeks.filter((p) => p.status === 'open' && payDay(p) < today) }
}
const payDay = (p: PeriodRow) => String(p.scheduled_pay_date).slice(0, 10)

/** The weeks past payday that have something to pay, or where that could not be worked out: the slow part, so it is its own request. */
export async function loadLateWeeks(admin: SupabaseClient, orgId: string, year: number, now = new Date()): Promise<LateWeek[]> {
  const { schedule, late } = await weeksOfYear(admin, orgId, year, now)
  const owes = await weeksWithPay(admin, orgId, late.map((p) => p.id), now)
  return late.filter((p) => owes.get(p.id) !== false).map((p) => ({ payDate: payDay(p), weekEnding: cutoffYmd(p.cutoff_at, schedule), known: owes.get(p.id) === true }))
}

/** Per-unit pay of approved weeks from before it was stored, worked out live as each week's statement still is. */
async function liveUnitsOf(admin: SupabaseClient, orgId: string, periods: PeriodRow[], schedule: Awaited<ReturnType<typeof loadPayWeekSchedule>>): Promise<Map<string, Map<string, number>>> {
  if (!periods.length) return new Map()
  const [holders, stored] = await Promise.all([
    loadPeriodUnitHolders(admin, orgId),
    fetchSupabaseAllPages<{ cutoff_at: string }>((a, b) => orgDb(admin, orgId).from('payroll_periods').select('id, cutoff_at').neq('status', 'cancelled').order('id').range(a, b)),
  ])
  const cutoffs = stored.map((c) => c.cutoff_at).sort((a, b) => Date.parse(b) - Date.parse(a))
  return new Map(await mapLimit(periods, WEEKS_AT_ONCE, async (p) => {
    const placed = toPeriod(p, schedule, cutoffs.find((c) => Date.parse(c) < Date.parse(p.cutoff_at)) ?? null)
    // Nobody could have been on a per-unit plan that week: nothing to read.
    if (!holders.any(placed.weekStart, placed.weekEnding)) return [p.id, new Map<string, number>()] as const
    const people = await loadWeekPeople(admin, orgId, { id: p.id, cutoff_at: p.cutoff_at, clock: placed.clock })
    return [p.id, await loadUnits(admin, orgId, placed, people.map((x) => x.id).filter((id) => holders.has(id, placed.weekStart, placed.weekEnding)))] as const
  }))
}

export async function loadPayYear(admin: SupabaseClient, orgId: string, year: number, see: { /** Who is asking: outside pay is the owners'. */ viewer: SuperAdminProfile; /** Prize dollars (reports:financials). */ prizeDollars: boolean }, now = new Date()): Promise<PayYear> {
  const db = orgDb(admin, orgId)
  const [from, to] = [`${year}-01-01`, `${year}-12-31`]
  const limitCents = contractorLimitCents(year)
  const [book, { schedule, weeks, late }, orgRes] = await Promise.all([
    loadPaidAs(admin, orgId),
    weeksOfYear(admin, orgId, year, now),
    admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(),
  ])
  if (orgRes.error) throw orgRes.error
  const zone = schedule.timeZone
  const periods = weeks.filter((p) => p.status !== 'open')
  /** Pay days of Jan 1 to 5 → each check, in cents. */
  const newYearChecks = new Map<string, Array<{ userId: string; cents: number }>>()
  const aroundNewYear = weeks.filter((p) => payDay(p).slice(5) <= '01-05' && !late.includes(p))
  const liveUnits = { weeks: 0, cents: 0 }
  // A day either side in UTC, then the company's own calendar day decides.
  const stampFrom = `${year - 1}-12-30T00:00:00Z`
  const stampTo = `${year + 1}-01-03T00:00:00Z`
  const inYear = (stamp: unknown): string | null => {
    const day = ymdInZone(new Date(String(stamp)), zone)
    return day >= from && day <= to ? day : null
  }

  type Sum = { payroll: number; outside: number; count: number; amount: number; noValue: number }
  const sums = new Map<string, Sum>()
  /** Cents, on the row of the type in force on `day`. */
  const add = (userId: string, day: string, part: Partial<Sum>) => {
    const key = `${userId}|${paidAsOn(book.byUser.get(userId), day) ?? ''}`
    const s = sums.get(key) ?? { payroll: 0, outside: 0, count: 0, amount: 0, noValue: 0 }
    for (const k of Object.keys(part) as Array<keyof Sum>) s[k] += part[k] ?? 0
    sums.set(key, s)
  }
  const cents = (v: unknown) => Math.round((Number(v) || 0) * 100)

  // Every read below needs only what is above, so they run side by side; the adding up after them keeps one fixed order.
  const readChecks = async () => {
    const tables: Record<string, Row[]> = {}
    await Promise.all(PAY_LINE_SOURCES.map(async (src) => {
      const extra = src.kind === 'Bonus' ? ', status' : src.kind === 'Adjustment' ? ', status, kind, advance_id' : ''
      tables[src.table] = await selectIn<Row>(periods.map((p) => p.id), (chunk, a, b) => db.from(src.table).select(`id, org_id, payroll_period_id, user_id, ${src.amount}${extra}`).in('payroll_period_id', chunk).order('id').range(a, b))
    }))
    const recoveries = (tables.payroll_adjustments ?? []).filter((r) => r.kind === 'advance_recovery' && r.status !== 'void' && r.advance_id)
    const advances = await selectIn<{ id: string; paid_adjustment_id: string | null }>(Array.from(new Set(recoveries.map((r) => r.advance_id as string))), (chunk) => db.from('payroll_advances').select('id, paid_adjustment_id').in('id', chunk))
    return { tables, recoveries, advances }
  }
  const readOutside = async () => {
    const paidOutside = await outsidePayOfYear(admin, orgId, see.viewer, year)
    const jobIds = Array.from(new Set((paidOutside ?? []).map((r) => r.job_id).filter((id): id is string => !!id)))
    return {
      paidOutside,
      outsideHidden: !paidOutside && (await hasOutsidePayInYear(admin, orgId, year)),
      jobs: new Map((await selectIn<{ id: string; job_number: string | null; completed_at: string | null }>(jobIds, (chunk) => db.from('production_jobs').select('id, job_number, completed_at').in('id', chunk))).map((j) => [j.id, j])),
    }
  }
  const readWins = async () => {
    const wins = await pages((a, b) => db.from('spiff_achievements').select('*').eq('qualified', true).gte('paid_at', stampFrom).lt('paid_at', stampTo).order('id').range(a, b))
    const heats = await selectIn<{ id: string; reward_type: string | null; reward_amount: number | string | null }>(Array.from(new Set(wins.map((w) => w.spiff_program_id as string))), (chunk) => db.from('spiff_programs').select('id, reward_type, reward_amount').in('id', chunk))
    return { wins, heats: new Map(heats.map((h) => [h.id, h])) }
  }
  const readStore = async () => {
    const store = await pages((a, b) => db.from('sisu_prize_redemptions').select('id, user_id, handed_out_at').eq('status', 'handed_out').gte('handed_out_at', stampFrom).lt('handed_out_at', stampTo).order('id').range(a, b))
    const costs = new Map<string, number>()
    if (see.prizeDollars && store.length) {
      try {
        for (const c of await selectIn<{ ref_id: string; cost_cents: number }>(store.map((r) => r.id as string), (chunk) => db.from('sisu_prize_costs').select('ref_id, cost_cents').in('ref_id', chunk))) costs.set(c.ref_id, c.cost_cents)
      } catch (e) {
        if (!isMissingTable(e as { code?: string })) throw e
      }
    }
    return { store, costs }
  }
  const [{ tables, recoveries, advances }, unitsOf, { paidOutside, outsideHidden, jobs }, { wins, heats }, { store, costs }, contest, w9] = await Promise.all([
    readChecks(),
    liveUnitsOf(admin, orgId, periods.filter((p) => !p.units_frozen_at), schedule),
    readOutside(),
    readWins(),
    readStore(),
    pages((a, b) => db.from('sisu_contest_entrants').select('id, user_id, prize_handed_out_at').eq('prize_status', 'handed_out').gte('prize_handed_out_at', stampFrom).lt('prize_handed_out_at', stampTo).order('id').range(a, b)),
    book.ready ? loadW9(admin, orgId) : new Map<string, PayYearRow['w9']>(),
  ])

  // 1. Checks.
  const byPeriod = new Map<string, Record<string, Row[]>>()
  for (const [table, rows] of Object.entries(tables)) {
    for (const r of rows) {
      const mine = byPeriod.get(r.payroll_period_id as string) ?? {}
      ;(mine[table] ??= []).push(r)
      byPeriod.set(r.payroll_period_id as string, mine)
    }
  }
  const offCheck = new Set(advances.filter((a) => !a.paid_adjustment_id).map((a) => a.id))
  const treatment = readAdpSettings(orgRes.data?.settings).advance

  for (const p of periods) {
    const weekEnding = cutoffYmd(p.cutoff_at, schedule)
    const own: Record<string, Row[]> = byPeriod.get(p.id) ?? {}
    // A week from before per-unit pay was stored at approval: worked out live, as its statement still is.
    if (!p.units_frozen_at) {
      const units = unitsOf.get(p.id) ?? new Map<string, number>()
      const live = Array.from(units.values()).reduce((s, v) => s + cents(v), 0)
      if (live && payDay(p) <= to) {
        liveUnits.weeks += 1
        liveUnits.cents += live
      }
      own.payroll_unit_earnings = Array.from(units, ([user_id, amount]) => ({ org_id: orgId, payroll_period_id: p.id, user_id, amount }))
    }
    const back = new Map<string, { all: number; off: number }>()
    for (const r of recoveries) {
      if (r.payroll_period_id !== p.id) continue
      const b = back.get(r.user_id as string) ?? { all: 0, off: 0 }
      const took = roundMoney(-(Number(r.amount) || 0))
      back.set(r.user_id as string, { all: roundMoney(b.all + took), off: offCheck.has(r.advance_id as string) ? roundMoney(b.off + took) : b.off })
    }
    for (const [userId, raw] of Array.from(personTotalsFromTables(own, orgId, p.id).entries())) {
      const b = back.get(userId)
      const deduction = b ? exportAmounts({ regularHours: 0, overtimeHours: 0, hourly: 0, commission: 0, bonus: 0, other: 0, advance: b.all, total: 0 }, b.off, treatment).deduction : 0
      const pay = cents(payableTotal(raw)) + cents(deduction)
      if (!pay) continue
      if (payDay(p) <= to) add(userId, weekEnding, { payroll: pay })
      if (aroundNewYear.includes(p)) newYearChecks.set(p.id, [...(newYearChecks.get(p.id) ?? []), { userId, cents: pay }])
    }
  }

  // 2. Pay recorded as made outside the CRM (owners only).
  let outside: PayYear['outside'] = null
  /** Last day of the pay week a moment falls in. */
  const weekOf = (at: Date) => cutoffYmd(nextWeekCutoff(lastCutoffAtOrBefore(at, schedule), schedule), schedule)
  if (paidOutside) {
    outside = { unmatched: [], unmatchedAmount: 0, byDayPaid: 0 }
    let unmatched = 0
    for (const r of [...paidOutside].sort((a, b) => a.paid_on.localeCompare(b.paid_on))) {
      const paidOn = String(r.paid_on).slice(0, 10)
      const job = r.job_id ? jobs.get(r.job_id) : undefined
      if (!r.user_id) {
        outside.unmatched.push({ id: r.id, paidOn, jobId: r.job_id, jobNumber: job?.job_number ?? null, payee: r.payee_name ?? '', amount: cents(r.amount) / 100 })
        unmatched += cents(r.amount)
        continue
      }
      // The earlier of the two, both as pay weeks: money paid ahead of the work was paid under the type of its own day.
      const finished = job?.completed_at ? weekOf(new Date(job.completed_at)) : null
      const paidWeek = weekOf(zonedInstant(paidOn, '12:00', zone))
      if (!finished && (book.byUser.get(r.user_id)?.length ?? 0) > 1) outside.byDayPaid += 1
      add(r.user_id, finished && finished < paidWeek ? finished : paidWeek, { outside: cents(r.amount) })
    }
    outside.unmatchedAmount = unmatched / 100
  }

  // 3. Contest wins handed over by hand: cash is pay, a gift card may count too. A win paid on payroll is already in the checks.
  for (const w of wins) {
    const day = inYear(w.paid_at)
    const heat = heats.get(w.spiff_program_id as string)
    if (!day || !heatWinOwedByHand(w as never, heat)) continue
    const worth = cents(w.payout_amount) || cents(heat?.reward_amount)
    if (heat?.reward_type === 'gift_card') add(w.user_id as string, day, { count: 1, amount: worth, noValue: worth ? 0 : 1 })
    else add(w.user_id as string, day, { outside: worth })
  }

  // 4. Prizes: the store's (with the cost on file, if any) and a contest's own (typed words, no cost).
  for (const r of store) {
    const day = inYear(r.handed_out_at)
    if (day) add(r.user_id as string, day, { count: 1, amount: costs.get(r.id as string) ?? 0, noValue: costs.has(r.id as string) ? 0 : 1 })
  }
  for (const r of contest) {
    const day = inYear(r.prize_handed_out_at)
    if (day && r.user_id) add(r.user_id as string, day, { count: 1, noValue: 1 })
  }

  const ids = Array.from(new Set([...Array.from(sums.keys()).map((k) => k.split('|')[0]), ...Array.from(newYearChecks.values()).flat().map((c) => c.userId)]))
  const names = await selectIn<{ id: string; full_name: string | null }>(ids, (chunk) => db.from('users').select('id, full_name').in('id', chunk))
  const nameOf = new Map(names.map((n) => [n.id, n.full_name]))
  const rows = Array.from(sums, ([key, s]): PayYearRow => {
    const [userId, type] = key.split('|')
    const paidAs = (type || null) as PaidAs | null
    const paid = s.payroll + s.outside
    const seen = see.prizeDollars ? s.amount : 0
    return {
      userId,
      name: nameOf.get(userId) || 'Unnamed',
      paidAs,
      payroll: s.payroll / 100,
      outside: s.outside / 100,
      paid: paid / 100,
      extras: { count: s.count, amount: see.prizeDollars ? s.amount / 100 : null, noValue: s.noValue },
      w9: w9.get(userId) ?? { onFile: false, onCrew: false },
      limit: paidAs !== '1099' || limitCents === null ? null : paid >= limitCents ? 'over' : outsideHidden ? 'hidden' : paid + seen >= limitCents ? 'extras' : 'under',
    }
  }).sort((a, b) => b.paid - a.paid || a.name.localeCompare(b.name))
  return {
    year, ready: book.ready, limit: limitCents === null ? null : limitCents / 100, rows, totals: totalsByPaidAs(rows.map((r) => ({ paidAs: r.paidAs, amount: r.paid }))), outside, outsideHidden,
    late: late.map((p) => ({ payDate: payDay(p), weekEnding: cutoffYmd(p.cutoff_at, schedule), known: false })),
    notApproved: [],
    newYear: aroundNewYear.filter((p) => p.status === 'open' || newYearChecks.has(p.id)).map((p) => ({ payDate: payDay(p), countsIn: Number(payDay(p).slice(0, 4)), approved: p.status !== 'open', checks: (newYearChecks.get(p.id) ?? []).sort((a, b) => b.cents - a.cents).map((c) => ({ name: nameOf.get(c.userId) || 'Unnamed', amount: c.cents / 100 })) })),
    liveUnits: { weeks: liveUnits.weeks, amount: liveUnits.cents / 100 },
  }
}

/** The file for the accountant, after `withLateWeeks`. No tax ids, ever. */
export function payYearCsv(y: PayYear): string {
  const money = (n: number | null) => (n === null ? '' : n.toFixed(2))
  const limitWords = { over: 'Yes', extras: 'Only if gifts and prizes count', under: 'No', hidden: 'Not known, outside pay is hidden' } as const
  const head = ['Name', 'Paid as', `Paid in ${y.year}`, 'On payroll', !y.outsideHidden ? 'Outside payroll' : 'Outside payroll (contest cash only)', 'Gift cards and prizes (may count too)', 'Gifts with no value on file', 'W-9 on file', y.limit === null ? `1099 limit (${y.year} not known)` : `At or over the 1099 limit ($${y.limit.toLocaleString('en-US')})`]
  const lines = y.rows.map((r) => [r.name, r.paidAs ? PAID_AS_LABEL[r.paidAs] : NOT_SET, money(r.paid), money(r.payroll), money(r.outside), money(r.extras.amount), r.extras.noValue, r.paidAs === '1099' ? (r.w9.onFile ? 'Yes' : 'No') : '', r.limit ? limitWords[r.limit] : ''])
  // What is in nobody's total, each on its own line, so the file never looks complete when it is not.
  const apart: Array<Array<string | number>> = [
    ...(y.outsideHidden ? [['', '', '', '', 'Pay made outside the CRM is hidden. An owner’s file has it.']] : []),
    ...(y.outside?.unmatched ?? []).map((u) => [u.paidOn, u.jobNumber ? `Job ${u.jobNumber}` : '', u.payee, money(u.amount), 'Not matched to a person. In nobody’s total.']),
    ...y.notApproved.map((w) => [w.payDate, `Week ending ${w.weekEnding}`, '', '', w.known ? 'Past its payday and never approved. In nobody’s total.' : 'Past its payday and never approved. Could not work out if anything is owed.']),
    ...y.newYear.flatMap((w) => (w.checks.length ? w.checks : [{ name: '', amount: null }]).map((c) => [w.payDate, 'Payday Jan 1 to 5', c.name, money(c.amount), `${w.approved ? '' : 'Not approved yet. '}${newYearWords(w, y.year)}`])),
  ]
  const table = [head, ...lines, ...(apart.length ? [[], ['Date', 'Job or week', 'Name as typed', 'Amount', 'Note'], ...apart] : [])]
  return table.map((r) => r.map(excelCsvCell).join(',')).join('\n') + '\n'
}
