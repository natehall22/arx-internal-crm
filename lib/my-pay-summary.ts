/**
 * The dashboard's My pay card and the iPhone app's card: one person's current check, what is still coming, and their last check.
 * An open week is My pay's own week (lib/my-pay.ts, the payroll plan); an approved week is the pay statement's own total
 * (`buildPayrollStatement`), so the card, My pay and the statement cannot disagree. No pay rule lives here.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { EASTERN_TZ } from '@/lib/eastern-datetime'
import { roundMoney } from '@/lib/money'
import { loadMyWeek, type EarnedLine } from '@/lib/my-pay'
import { UNSAVED_WEEK_ID } from '@/lib/payroll-pay-week'
import { buildPayrollStatement } from '@/lib/payroll-statement'
import { addDaysYmd, localInstant, weekdayOfYmd } from '@/lib/payroll-week-schedule'
import { ymdInZone } from '@/lib/timezone'

export type MyPaySummary = {
  /** The current check. null = this company has never opened a pay week (not the same as $0). `periodId` null = the office has not opened this one yet. */
  current: { periodId: string | null; amount: number; state: 'estimate' | 'approved'; weekStart: string; weekEnd: string; payDate: string; /** Payday is behind us (company time). */ paydayPassed: boolean } | null
  /** Every other sold job: not finished, not paid for, or ready for the next check. An estimate. null = none. */
  coming: { amount: number; jobs: number } | null
  /** The latest earlier approved week with pay on it. */
  last: { periodId: string; amount: number; payDate: string } | null
}

/** Commission on jobs finished and paid for from Sunday to Saturday, Eastern (see `loadMyPaySummary`). */
export type CalendarWeekCommission = { total: number; start: string; end: string }

/** How many approved weeks back the last check is looked for. */
const WEEKS_BACK = 26

async function statementTotal(admin: SupabaseClient, orgId: string, periodId: string, userId: string): Promise<{ amount: number; payDate: string }> {
  const s = await buildPayrollStatement(admin, orgId, periodId, userId)
  if (!s) throw new Error('Pay statement not found')
  // A check is never below $0; what is owed is carried by payroll.
  return { amount: roundMoney(Math.max(0, s.totals.netPayout)), payDate: s.period.payDate }
}

/** Everything an approved week can pay a person from, each a child list of the week. */
const PAY_SOURCES = {
  payroll_payout_lines: 'payroll_payout_lines(user_id)',
  payroll_rep_hours: 'payroll_rep_hours(user_id)',
  payroll_bonus_lines: 'payroll_bonus_lines(user_id)',
  payroll_unit_earnings: 'payroll_unit_earnings(user_id)',
  payroll_week_minimums: 'payroll_week_minimums(user_id)',
  // Two links lead to a week (where it is paid, where it came from): this names the first.
  payroll_adjustments: 'payroll_adjustments!payroll_adjustments_payroll_period_id_fkey(user_id)',
} as const

/** One query finds the approved weeks this person has pay on, latest first. */
async function loadPaidWeekIds(admin: SupabaseClient, orgId: string, userId: string): Promise<string[]> {
  let q = admin.from('payroll_periods').select(`id, ${Object.values(PAY_SOURCES).join(', ')}`).eq('org_id', orgId).in('status', ['locked', 'paid'])
  // Only this person's rows come back in each child list.
  for (const child of Object.keys(PAY_SOURCES)) q = q.eq(`${child}.user_id`, userId)
  const { data, error } = await q.order('cutoff_at', { ascending: false }).limit(WEEKS_BACK)
  if (error) throw error
  return ((data ?? []) as unknown as Array<{ id: string } & Record<string, unknown[]>>).filter((p) => Object.keys(PAY_SOURCES).some((child) => p[child]?.length)).map((p) => p.id)
}

/** The same thing on weeks already approved: lines written since Sunday whose job became payable since Sunday. */
async function loadApprovedSince(admin: SupabaseClient, orgId: string, userId: string, sinceIso: string): Promise<EarnedLine[]> {
  const { data, error } = await admin.from('payroll_payout_lines').select('job_id, net_amount, payroll_job_snapshots(payload)').eq('org_id', orgId).eq('user_id', userId).gte('created_at', sinceIso)
  if (error) throw error
  return ((data ?? []) as unknown as Array<{ job_id: string; net_amount: number | string; payroll_job_snapshots: { payload?: { eligible_at?: string } } | null }>).flatMap((r) => {
    const at = r.payroll_job_snapshots?.payload?.eligible_at
    return at ? [{ jobId: r.job_id, at, amount: Number(r.net_amount) || 0 }] : []
  })
}

/** `userId` is always the signed-in person: the caller never takes it from a request. Any failed read throws. */
export async function loadMyPaySummary(admin: SupabaseClient, orgId: string, userId: string, now: Date): Promise<MyPaySummary & { calendarWeek: CalendarWeekCommission }> {
  const today = ymdInZone(now, EASTERN_TZ)
  const start = addDaysYmd(today, -weekdayOfYmd(today))
  const end = addDaysYmd(start, 6)
  const [from, to] = [start, addDaysYmd(start, 7)].map((d) => localInstant(d, '00:00', EASTERN_TZ).toISOString())
  // Each statement is built once. The latest paid week's is started while the current check is worked out: it is this check or the last one.
  const statements = new Map<string, ReturnType<typeof statementTotal>>()
  const statement = (periodId: string) => {
    let s = statements.get(periodId)
    if (!s) {
      statements.set(periodId, (s = statementTotal(admin, orgId, periodId, userId)))
      s.catch(() => undefined) // thrown where it is awaited
    }
    return s
  }
  const [mine, approved, paidWeekIds] = await Promise.all([
    loadMyWeek(admin, orgId, userId, now),
    loadApprovedSince(admin, orgId, userId, from),
    loadPaidWeekIds(admin, orgId, userId).then((ids) => {
      if (ids[0]) statement(ids[0])
      return ids
    }),
  ])
  const inWeek = (l: EarnedLine) => new Date(l.at) >= new Date(from) && new Date(l.at) < new Date(to)
  // A job on an approved week counts from its stored lines only.
  const stored = new Set(approved.map((l) => l.jobId))
  const calendarWeek = { total: roundMoney([...mine.earned.filter((l) => !stored.has(l.jobId)), ...approved].filter(inWeek).reduce((s, l) => s + l.amount, 0)), start, end }

  let current: MyPaySummary['current'] = null
  let coming: MyPaySummary['coming'] = null
  if (mine.period) {
    const { period, draft, paydayPassed } = mine
    const periodId = period.id === UNSAVED_WEEK_ID ? null : period.id
    const amount = draft || !periodId ? mine.amount : (await statement(periodId)).amount
    current = { periodId, amount, state: draft ? 'estimate' : 'approved', weekStart: period.weekStart, weekEnd: period.weekEnding, payDate: period.payDate, paydayPassed }
    if (mine.coming.length) coming = { amount: roundMoney(mine.coming.reduce((s, c) => s + c.amount, 0)), jobs: new Set(mine.coming.map((c) => c.jobId)).size }
  }
  let last: MyPaySummary['last'] = null
  for (const periodId of paidWeekIds) {
    if (periodId === current?.periodId) continue
    const paid = await statement(periodId)
    if (paid.amount <= 0) continue
    last = { periodId, ...paid }
    break
  }
  return { current, coming, last, calendarWeek }
}
