/**
 * THE answer to "what does commission cost on this job" for every screen that shows a profit (the job Financials card,
 * the Job profit tracker). It is what PAYROLL computes — never a percentage typed into a screen:
 *
 *   paid     — the job's pay lines on approved weeks (`payroll_payout_lines.net_amount`, summed). What was actually paid.
 *   planned  — the job pays on the next pay week: `planPayrollPeriod`, the very function Pay this week previews and
 *              Approve writes (each person's own plan, the pool cap, minimums and all).
 *   estimate — the job is not payable yet (waiting on money / install): the same function prices it anyway.
 *   null     — the engine could not price it (no commission base, nobody credited): the screen shows "—", never a guess.
 *
 * Pay made OUTSIDE the CRM (`external_pay_records`, kind 'commission', not voided; lib/external-pay-records.ts) is part of what
 * was paid: it is added to the job's figure whatever its source. A job marked paid outside the CRM
 * (`production_jobs.payroll_settled_externally_at`) is never planned: with outside payments recorded it is 'paid' (their sum,
 * plus any CRM pay lines); with none, a "no commission" reason (`isNoCommissionReason`) is the owner's decision that it was $0 ('paid', 0),
 * and any other is 'unrecorded' (cents null: the amount is unknown, so no profit figure).
 * Outside pay is NOT CRM payroll: pay weeks, pay stubs and PAY_LINE_SOURCES never read it.
 *
 * The commission base itself is lib/job-commission-base.ts (signed contract + change orders, sales tax out, the dealer fee
 * NEVER deducted). Everything here is integer cents. Read-only: nothing is written.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { planPayrollPeriod } from '@/lib/payroll-period-materialization'
import { lateFundingUntil, nextCutoffAfter, payDateFor } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { isMissingTable } from '@/lib/supabase/errors'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { randomUUID } from 'crypto'

import { isNoCommissionReason, type JobCommission } from '@/lib/job-commission-actual-shared'

export { COMMISSION_SOURCE_LABEL, jobProfitCents, type JobCommission, type JobCommissionSource } from '@/lib/job-commission-actual-shared'

const toCents = (dollars: unknown): number => {
  const n = Number(dollars)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

/** Payroll could not price the jobs that are not paid yet (planner / schedule failure). Callers show an error state. */
export class CommissionUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CommissionUnavailableError'
  }
}

/**
 * What the CRM itself paid on each job: the pay lines of approved weeks (net_amount: what payroll pays after the 18% pool cap;
 * gross is the pre-cap figure) plus the job's applied commission change lines (signed fixes after the week was paid). Same two
 * sources payroll adds up. A job is in the map only if it has pay lines. `failed` = a read failed (callers that refuse on
 * "already paid" must fail closed on it). Pay made outside the CRM is NOT in here.
 */
export async function loadCrmPaidCents(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<{ paid: Map<string, number>; failed: boolean }> {
  const paid = new Map<string, number>()
  if (jobIds.length === 0) return { paid, failed: false }
  let failed = false
  const orFailed = () => { failed = true; return [] }
  const lines = await selectIn<{ job_id: string; net_amount: number | string | null }>(jobIds, (ids, from, to) =>
    admin.from('payroll_payout_lines').select('job_id, net_amount').eq('org_id', orgId).in('job_id', ids).order('id').range(from, to)).catch(orFailed)
  for (const l of lines) {
    paid.set(l.job_id, (paid.get(l.job_id) ?? 0) + toCents(l.net_amount))
  }
  const changes = await selectIn<{ job_id: string; amount: number | string | null }>(jobIds, (ids, from, to) =>
    admin.from('payroll_adjustments').select('job_id, amount').eq('org_id', orgId).eq('kind', 'commission_change').eq('status', 'applied').in('job_id', ids).order('id').range(from, to)).catch(orFailed)
  for (const c of changes) {
    if (paid.has(c.job_id)) paid.set(c.job_id, (paid.get(c.job_id) ?? 0) + toCents(c.amount))
  }
  return { paid, failed }
}

/** Live (not voided) pay recorded outside the CRM of kind 'commission', per job, in cents. `missing` = table not there yet. */
export async function loadOutsideCommissionCents(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<{ cents: Map<string, number>; error: { message: string } | null; missing: boolean }> {
  const cents = new Map<string, number>()
  if (jobIds.length === 0) return { cents, error: null, missing: false }
  let data: Array<{ job_id: string; amount: number | string | null }>
  try {
    data = await selectIn(jobIds, (ids, from, to) =>
      admin.from('external_pay_records').select('job_id, amount').eq('org_id', orgId).eq('kind', 'commission').is('voided_at', null).in('job_id', ids).order('id').range(from, to))
  } catch (e) {
    const error = e as { code?: string; message: string }
    return { cents, error: isMissingTable(error) ? null : error, missing: isMissingTable(error) }
  }
  for (const e of data) cents.set(e.job_id, (cents.get(e.job_id) ?? 0) + toCents(e.amount))
  return { cents, error: null, missing: false }
}

export async function loadJobCommissions(admin: SupabaseClient, orgId: string, jobIds: string[], now: Date = new Date(), paidOnlyJobIds: ReadonlySet<string> = new Set()): Promise<Map<string, JobCommission>> {
  // `paidOnlyJobIds`: jobs that only show commission already paid (a cancelled job is never planned for the next pay week).
  const out = new Map<string, JobCommission>()
  if (jobIds.length === 0) return out

  // 1. Paid through the CRM (loadCrmPaidCents). A read failure here keeps the old behaviour (the planner prices the job).
  const { paid } = await loadCrmPaidCents(admin, orgId, jobIds)

  // 1b. Pay made outside the CRM, and which jobs were marked paid outside the CRM. A failed read is an error state, never a
  //     silent "nothing paid outside" (that would overstate profit). Before the migration the table is missing = none recorded.
  const [settledRead, externalRead] = await Promise.all([
    selectIn<{ id: string; payroll_settled_externally_at: string | null; settled_externally_reason?: string | null }>(jobIds, (ids) =>
      admin.from('production_jobs').select('id, payroll_settled_externally_at, settled_externally_reason').eq('org_id', orgId).in('id', ids)
    ).catch((e: Error) => { throw new CommissionUnavailableError(`could not read which jobs were paid outside the CRM: ${e.message}`) }),
    loadOutsideCommissionCents(admin, orgId, jobIds),
  ])
  if (externalRead.error) throw new CommissionUnavailableError(`could not read pay made outside the CRM: ${externalRead.error.message}`)
  const settled = new Map(settledRead.filter((j) => j.payroll_settled_externally_at).map((j) => [j.id, j.settled_externally_reason]))
  const external = externalRead.cents

  for (const [jobId, cents] of Array.from(paid)) out.set(jobId, { cents: cents + (external.get(jobId) ?? 0), source: 'paid' })
  for (const jobId of jobIds) {
    if (out.has(jobId) || !settled.has(jobId)) continue
    const ext = external.get(jobId)
    out.set(jobId, ext != null ? { cents: ext, source: 'paid' } : isNoCommissionReason(settled.get(jobId)) ? { cents: 0, source: 'paid' } : { cents: null, source: 'unrecorded' })
  }
  // Not planned (a cancelled job): only what was paid, outside the CRM included.
  for (const jobId of Array.from(paidOnlyJobIds)) {
    const ext = external.get(jobId)
    if (!out.has(jobId) && ext != null && jobIds.includes(jobId)) out.set(jobId, { cents: ext, source: 'paid' })
  }

  // 2. Everything else: the payroll planner on the next pay week (nothing is written, no week has to exist).
  //    Outside pay already made on such a job is added to its figure (payroll would still pay the job: both are real cost).
  const rest = jobIds.filter((id) => !out.has(id) && !paidOnlyJobIds.has(id))
  if (rest.length === 0) return out
  try {
    const schedule = await loadPayWeekSchedule(admin, orgId)
    const cutoff = nextCutoffAfter(now, schedule)
    const plan = await planPayrollPeriod(admin, {
      orgId,
      periodId: randomUUID(),
      onlyJobIds: rest,
      includeWaiting: true,
      timeZone: schedule.timeZone,
      lateFundingUntil: lateFundingUntil(cutoff, schedule)?.toISOString() ?? null,
      now,
      simulate: { period: { id: randomUUID(), cutoff_at: cutoff.toISOString(), scheduled_pay_date: payDateFor(cutoff, schedule) }, includeSettledExternally: false },
    })
    const sum = (rows: Array<{ net_amount: number | string | null }>) => rows.reduce((t, r) => t + toCents(r.net_amount), 0)
    const ext = (id: string) => external.get(id) ?? 0
    for (const j of plan.jobs) if (j.rows.length > 0) out.set(j.job.id, { cents: sum(j.rows) + ext(j.job.id), source: 'planned' })
    for (const w of plan.waiting) if (w.rows.length > 0 && !out.has(w.job.id)) out.set(w.job.id, { cents: sum(w.rows) + ext(w.job.id), source: 'estimate' })
    // Payroll could not price it, but money was paid outside the CRM: that is what was paid.
    for (const id of rest) if (!out.has(id) && external.has(id)) out.set(id, { cents: external.get(id)!, source: 'paid' })
  } catch (e) {
    // The engine could not run (no pay-week setup, a read failed): say so — the caller shows an error state. Never a silent $0
    // and never a made-up percentage. Jobs already PAID (above) are unaffected, but the caller must not present a partial list as complete.
    console.error('loadJobCommissions: planner failed', e)
    throw new CommissionUnavailableError(e instanceof Error ? e.message : 'payroll could not price these jobs')
  }
  return out
}
