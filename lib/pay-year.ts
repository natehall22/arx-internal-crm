/**
 * What each person was paid in one calendar year, by PAY DATE, split by how they were paid (lib/paid-as.ts). For the accountant.
 *
 *  - Payroll = approved weeks whose pay day is in the year, from the ONE week total (`PAY_LINE_SOURCES`), so it is the sum of their
 *    checks. A week worked in December and paid in January is January's. Weeks not approved are not counted.
 *  - Advance paid outside payroll and taken back on a check: that check was smaller than what they earned, so what came off is added
 *    back exactly when the payroll file calls it an after-tax deduction (`exportAmounts`, the owner's own setting). One rule for both.
 *  - Outside = pay recorded on a job as made outside the CRM (owners only, `mayManageExternalPay`) and contest cash handed over by hand.
 *  - Gift cards and store prizes are listed apart ("may count too"), never inside "paid". A prize with no cost on file is counted, not priced.
 *  - The type of a check is the one in force on the last day of its pay week. A person who switched has one row per type.
 * Reads only. A failed read throws: a total that is quietly short is worse than none.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { contractorLimitCents, NOT_SET, PAID_AS_LABEL, paidAsOn, totalsByPaidAs, type PaidAs, type PaidAsTotal } from '@/lib/paid-as'
import { loadPaidAs, loadW9 } from '@/lib/paid-as-db'
import { excelCsvCell } from '@/lib/csv'
import { outsidePayOfYear } from '@/lib/external-pay-records'
import type { SuperAdminProfile } from '@/lib/super-admin'
import { roundMoney } from '@/lib/money'
import { loadWeekPeople } from '@/lib/payroll-hours'
import { loadUnits, placePeriod } from '@/lib/payroll-pay-week'
import { PERIOD_COLS, type PeriodRow } from '@/lib/payroll-periods'
import { exportAmounts, readAdpSettings } from '@/lib/payroll-provider-export'
import { cutoffYmd } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { PAY_LINE_SOURCES, payableTotal, personTotalsFromTables } from '@/lib/payroll-week-total'
import { heatWinOwedByHand } from '@/lib/sisu-cash'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { ymdInZone } from '@/lib/timezone'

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
  /** 1099 only: at or over the year's limit; 'extras' = only if the gifts count; null = not known for this year, or not a contractor. */
  limit: 'over' | 'extras' | 'under' | null
}

export type PayYear = {
  year: number
  /** false = the "Paid as" database update is not applied: everybody reads "Not set". The totals are right either way. */
  ready: boolean
  limit: number | null
  rows: PayYearRow[]
  totals: PaidAsTotal[]
  /** Outside payments of the year that name nobody here: they are in no total. null = this viewer may not see outside pay. */
  outside: { unmatched: number; unmatchedAmount: number } | null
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

export async function loadPayYear(admin: SupabaseClient, orgId: string, year: number, see: { /** Who is asking: outside pay is the owners'. */ viewer: SuperAdminProfile; /** Prize dollars (reports:financials). */ prizeDollars: boolean }): Promise<PayYear> {
  const db = orgDb(admin, orgId)
  const [from, to] = [`${year}-01-01`, `${year}-12-31`]
  const limitCents = contractorLimitCents(year)
  const book = await loadPaidAs(admin, orgId)

  const [schedule, periods, orgRes] = await Promise.all([
    loadPayWeekSchedule(admin, orgId),
    fetchSupabaseAllPages<PeriodRow>((a, b) => db.from('payroll_periods').select(PERIOD_COLS).in('status', ['locked', 'paid']).gte('scheduled_pay_date', from).lte('scheduled_pay_date', to).order('id').range(a, b)),
    admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(),
  ])
  if (orgRes.error) throw orgRes.error
  const zone = schedule.timeZone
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

  // 1. Checks.
  const periodIds = periods.map((p) => p.id)
  const tables: Record<string, Row[]> = {}
  await Promise.all(PAY_LINE_SOURCES.map(async (src) => {
    const extra = src.kind === 'Bonus' ? ', status' : src.kind === 'Adjustment' ? ', status, kind, advance_id' : ''
    tables[src.table] = await selectIn<Row>(periodIds, (chunk, a, b) => db.from(src.table).select(`id, org_id, payroll_period_id, user_id, ${src.amount}${extra}`).in('payroll_period_id', chunk).order('id').range(a, b))
  }))
  const byPeriod = new Map<string, Record<string, Row[]>>()
  for (const [table, rows] of Object.entries(tables)) {
    for (const r of rows) {
      const mine = byPeriod.get(r.payroll_period_id as string) ?? {}
      ;(mine[table] ??= []).push(r)
      byPeriod.set(r.payroll_period_id as string, mine)
    }
  }
  const recoveries = (tables.payroll_adjustments ?? []).filter((r) => r.kind === 'advance_recovery' && r.status !== 'void' && r.advance_id)
  const advances = await selectIn<{ id: string; paid_adjustment_id: string | null }>(Array.from(new Set(recoveries.map((r) => r.advance_id as string))), (chunk) => db.from('payroll_advances').select('id, paid_adjustment_id').in('id', chunk))
  const offCheck = new Set(advances.filter((a) => !a.paid_adjustment_id).map((a) => a.id))
  const treatment = readAdpSettings(orgRes.data?.settings).advance

  for (const p of periods) {
    const weekEnding = cutoffYmd(p.cutoff_at, schedule)
    const own: Record<string, Row[]> = byPeriod.get(p.id) ?? {}
    // A week from before per-unit pay was stored at approval: worked out live, as its statement still is.
    if (!p.units_frozen_at) {
      const placed = await placePeriod(admin, orgId, p, schedule)
      const people = await loadWeekPeople(admin, orgId, { id: p.id, cutoff_at: p.cutoff_at, clock: placed.clock })
      const units = await loadUnits(admin, orgId, placed, people.map((x) => x.id))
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
      if (pay) add(userId, weekEnding, { payroll: pay })
    }
  }

  // 2. Pay recorded as made outside the CRM (owners only).
  let outside: PayYear['outside'] = null
  const paidOutside = await outsidePayOfYear(admin, orgId, see.viewer, year)
  if (paidOutside) {
    outside = { unmatched: 0, unmatchedAmount: 0 }
    let unmatched = 0
    for (const r of paidOutside) {
      if (r.user_id) add(r.user_id, String(r.paid_on).slice(0, 10), { outside: cents(r.amount) })
      else {
        outside.unmatched += 1
        unmatched += cents(r.amount)
      }
    }
    outside.unmatchedAmount = unmatched / 100
  }

  // 3. Contest wins handed over by hand: cash is pay, a gift card may count too. A win paid on payroll is already in the checks.
  const wins = await pages((a, b) => db.from('spiff_achievements').select('*').eq('qualified', true).gte('paid_at', stampFrom).lt('paid_at', stampTo).order('id').range(a, b))
  const heats = new Map((await selectIn<{ id: string; reward_type: string | null; reward_amount: number | string | null }>(Array.from(new Set(wins.map((w) => w.spiff_program_id as string))), (chunk) => db.from('spiff_programs').select('id, reward_type, reward_amount').in('id', chunk))).map((h) => [h.id, h]))
  for (const w of wins) {
    const day = inYear(w.paid_at)
    const heat = heats.get(w.spiff_program_id as string)
    if (!day || !heatWinOwedByHand(w as never, heat)) continue
    const worth = cents(w.payout_amount) || cents(heat?.reward_amount)
    if (heat?.reward_type === 'gift_card') add(w.user_id as string, day, { count: 1, amount: worth, noValue: worth ? 0 : 1 })
    else add(w.user_id as string, day, { outside: worth })
  }

  // 4. Prizes: the store's (with the cost on file, if any) and a contest's own (typed words, no cost).
  const [store, contest] = await Promise.all([
    pages((a, b) => db.from('sisu_prize_redemptions').select('id, user_id, handed_out_at').eq('status', 'handed_out').gte('handed_out_at', stampFrom).lt('handed_out_at', stampTo).order('id').range(a, b)),
    pages((a, b) => db.from('sisu_contest_entrants').select('id, user_id, prize_handed_out_at').eq('prize_status', 'handed_out').gte('prize_handed_out_at', stampFrom).lt('prize_handed_out_at', stampTo).order('id').range(a, b)),
  ])
  const costs = new Map<string, number>()
  if (see.prizeDollars && store.length) {
    try {
      for (const c of await selectIn<{ ref_id: string; cost_cents: number }>(store.map((r) => r.id as string), (chunk) => db.from('sisu_prize_costs').select('ref_id, cost_cents').in('ref_id', chunk))) costs.set(c.ref_id, c.cost_cents)
    } catch (e) {
      if (!isMissingTable(e as { code?: string })) throw e
    }
  }
  for (const r of store) {
    const day = inYear(r.handed_out_at)
    if (day) add(r.user_id as string, day, { count: 1, amount: costs.get(r.id as string) ?? 0, noValue: costs.has(r.id as string) ? 0 : 1 })
  }
  for (const r of contest) {
    const day = inYear(r.prize_handed_out_at)
    if (day && r.user_id) add(r.user_id as string, day, { count: 1, noValue: 1 })
  }

  const ids = Array.from(new Set(Array.from(sums.keys()).map((k) => k.split('|')[0])))
  const [names, w9] = await Promise.all([
    selectIn<{ id: string; full_name: string | null }>(ids, (chunk) => db.from('users').select('id, full_name').in('id', chunk)),
    book.ready ? loadW9(admin, orgId) : new Map<string, PayYearRow['w9']>(),
  ])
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
      limit: paidAs !== '1099' || limitCents === null ? null : paid >= limitCents ? 'over' : paid + seen >= limitCents ? 'extras' : 'under',
    }
  }).sort((a, b) => b.paid - a.paid || a.name.localeCompare(b.name))
  return { year, ready: book.ready, limit: limitCents === null ? null : limitCents / 100, rows, totals: totalsByPaidAs(rows.map((r) => ({ paidAs: r.paidAs, amount: r.paid }))), outside }
}

/** The file for the accountant. No tax ids, ever. */
export function payYearCsv(y: PayYear): string {
  const money = (n: number | null) => (n === null ? '' : n.toFixed(2))
  const limitWords = { over: 'Yes', extras: 'Only if gifts and prizes count', under: 'No' } as const
  const head = ['Name', 'Paid as', `Paid in ${y.year}`, 'On payroll', y.outside ? 'Outside payroll' : 'Outside payroll (contest cash only)', 'Gift cards and prizes (may count too)', 'Gifts with no value on file', 'W-9 on file', y.limit === null ? `1099 limit (${y.year} not known)` : `At or over the 1099 limit ($${y.limit.toLocaleString('en-US')})`]
  const lines = y.rows.map((r) => [r.name, r.paidAs ? PAID_AS_LABEL[r.paidAs] : NOT_SET, money(r.paid), money(r.payroll), money(r.outside), money(r.extras.amount), r.extras.noValue, r.paidAs === '1099' ? (r.w9.onFile ? 'Yes' : 'No') : '', r.limit ? limitWords[r.limit] : ''])
  return [head, ...lines].map((r) => r.map(excelCsvCell).join(',')).join('\n') + '\n'
}
