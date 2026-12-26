/**
 * The dashboard's pay card and the iPhone app's pay card: one person's next check, what is still coming, and their last check.
 * An open week is My pay's own week (lib/my-pay.ts, the payroll plan); an approved week is the pay statement's own total
 * (`buildPayrollStatement`), so the card, My pay and the statement cannot disagree. No total is figured here.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { roundMoney } from '@/lib/money'
import { loadMyWeek } from '@/lib/my-pay'
import { buildPayrollStatement } from '@/lib/payroll-statement'
import { lastCutoffAtOrBefore, weekDays } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'

export type MyPaySummary = {
  /** The week the next check pays. null = the office has not opened a pay week yet (not the same as $0). */
  current: { periodId: string; amount: number; state: 'estimate' | 'approved'; weekStart: string; weekEnd: string; payDate: string } | null
  /** Sold jobs that cannot be paid yet (not finished, not paid for): an estimate. null = none. */
  coming: { amount: number; jobs: number } | null
  /** The latest earlier approved week with pay on it. */
  last: { periodId: string; amount: number; payDate: string } | null
  /** The company's pay week (YYYY-MM-DD), also when no week is open yet. */
  week: { start: string; end: string }
}

/** How many approved weeks back the last check is looked for. */
const WEEKS_BACK = 6

async function statementTotal(admin: SupabaseClient, orgId: string, periodId: string, userId: string): Promise<{ amount: number; payDate: string }> {
  const s = await buildPayrollStatement(admin, orgId, periodId, userId)
  if (!s) throw new Error('Pay statement not found')
  // A check is never below $0; what is owed is carried by payroll.
  return { amount: roundMoney(Math.max(0, s.totals.netPayout)), payDate: s.period.payDate }
}

/** `userId` is always the signed-in person: the caller never takes it from a request. Any failed read throws. */
export async function loadMyPaySummary(admin: SupabaseClient, orgId: string, userId: string, now: Date): Promise<MyPaySummary> {
  const mine = await loadMyWeek(admin, orgId, userId, now)
  let current: MyPaySummary['current'] = null
  let coming: MyPaySummary['coming'] = null
  let week: MyPaySummary['week']
  if (mine.period) {
    const { period, draft } = mine
    week = { start: period.weekStart, end: period.weekEnding }
    const amount = draft ? mine.amount : (await statementTotal(admin, orgId, period.id, userId)).amount
    current = { periodId: period.id, amount, state: draft ? 'estimate' : 'approved', weekStart: week.start, weekEnd: week.end, payDate: period.payDate }
    if (mine.coming.length) coming = { amount: roundMoney(mine.coming.reduce((s, c) => s + c.amount, 0)), jobs: new Set(mine.coming.map((c) => c.jobId)).size }
  } else {
    const schedule = await loadPayWeekSchedule(admin, orgId)
    const { start, end } = weekDays(lastCutoffAtOrBefore(now, schedule), schedule)
    week = { start, end }
  }

  let last: MyPaySummary['last'] = null
  const { data: past, error } = await admin.from('payroll_periods').select('id').eq('org_id', orgId).in('status', ['locked', 'paid']).order('cutoff_at', { ascending: false }).limit(WEEKS_BACK + 1)
  if (error) throw error
  for (const p of (past ?? []).filter((r) => r.id !== current?.periodId).slice(0, WEEKS_BACK)) {
    const paid = await statementTotal(admin, orgId, p.id as string, userId)
    if (paid.amount <= 0) continue
    last = { periodId: p.id as string, ...paid }
    break
  }
  return { current, coming, last, week }
}
