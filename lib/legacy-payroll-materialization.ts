import type { SupabaseClient } from '@supabase/supabase-js'
import type { CompPlanForCalc } from '@/lib/calculate-commission-from-plan'
import { buildCommissionPayrollSnapshot } from '@/lib/commission-payroll'
import { collectionInvoiceFields, loadJobInvoiceFacts, type JobInvoiceFacts } from './job-invoice-tax'
import { evaluateJobCollection } from '@/lib/job-collection'
import { roundMoney } from '@/lib/money'
import { loadJobCostLedger } from '@/lib/job-cost-ledger'
import { fetchSupabaseAllPages, oneRowPerId, selectIn } from '@/lib/supabase-fetch-all-pages'
import {
  buildAdditiveParticipantsForJob,
  loadDerivedCommissionContext,
  resolveDerivedCommissionRatesForSaleDate,
} from '@/lib/job-derived-commission-lines'
import {
  buildMonthlyTierMetricMaps,
  collectParticipants,
  computeRawCommissionForParticipant,
  loadActiveCompPlanForUser,
  loadAdditiveDealCommissionParticipants,
  loadProducerCommissionOverrides,
  monthKeyFromSaleDate,
  periodSitsAndCloseRateForParticipant,
  poolKey,
  producerOverrideKey,
  producerStorageRoleForParticipant,
  resolveAdditiveParticipantAmount,
  resolveProducerOverrideAmount,
  scaleCommissionsToPool,
  type PayrollParticipant,
} from '@/lib/payroll-export'

type PeriodRow = {
  id: string
  cutoff_at: string
  scheduled_pay_date: string
  status: string
}

type JobRow = {
  /** Sales tax billed on the job's invoices (lib/job-invoice-tax.ts); owed on top of sale_amount. */
  invoice_tax_cents?: number | null
  /** A time & materials job's invoiced total (tax included) = what it owes (lib/job-invoice-tax.ts); null = fixed price. */
  tm_invoiced_cents?: number | null
  /** A time & materials job still being billed (draft invoice / clocked days not approved): not paid yet. */
  tm_pending?: boolean | null
  id: string
  job_number: string
  status: string
  sale_date: string | null
  sale_amount: number | null
  commission_comp_base: number | null
  commission_pre_tax_subtotal: number | null
  dealer_fee_amount: number | null
  salesperson_id: string | null
  project_id: string | null
  completed_at: string | null
  allow_close_with_balance: boolean | null
  close_balance_by?: string | null
  close_balance_at?: string | null
}

type JobStateRow = {
  job_id: string
  install_completed_at: string | null
  fully_funded_at: string | null
  costs_ready_at: string | null
}

type PaymentRow = {
  job_id: string
  amount_cents: number
  funding_status: string
  paid_at: string | null
  created_at: string
}

type CostRow = {
  job_id: string
  amount: number
  approved: boolean
  deduct_from_commission_base: boolean
  created_at: string
  updated_at: string
}

export type MaterializePayrollPeriodResult = {
  periodId: string
  eligibleJobs: number
  snapshotsCreated: number
  payoutLinesCreated: number
  skippedJobs: Array<{ jobId: string; reason: string }>
  /**
   * Jobs flagged self-generated that ALSO carry a separate setter. The derived 6%
   * self-gen line was suppressed on these (paying both would stack past the 18% pool
   * cap and scale every other line down); a human must fix the attribution.
   */
  selfGenSetterConflictJobIds: string[]
}

/**
 * True when Postgres rejected a payroll write because the job (or job/rep/role) is
 * already paid in a different period — raised by the single-period triggers in
 * supabase/migrations/202610210002_payroll_no_cross_period_double_pay.sql.
 */
export function isPayrollAlreadyPaidError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return code === '23505' && typeof message === 'string' && message.startsWith('payroll_already_paid:')
}

/**
 * Deletes a job snapshot only while it has no payout lines, in one atomic DB call
 * (payroll_discard_lineless_job_snapshot, serialized with line inserts for the job).
 * Used when the line write for a just-written snapshot fails. The "no lines" condition
 * matters: if a concurrent lock of the SAME period already wrote this snapshot's lines
 * (which is why our insert hit the unique index), deleting it would cascade away real
 * pay. Best effort: a cleanup failure is logged and the original error is reported.
 * If it does fail, the lineless snapshot is retried by the next lock of this period.
 */
async function discardSnapshotIfLineless(
  supabase: SupabaseClient,
  orgId: string,
  snapshotId: string,
  jobNumber: string
): Promise<void> {
  const { error } = await supabase.rpc('payroll_discard_lineless_job_snapshot', {
    p_org_id: orgId,
    p_snapshot_id: snapshotId,
  })
  if (error) console.error('materializePayrollPeriod: snapshot cleanup failed', { jobNumber, error })
}

function latestIso(values: Array<string | null | undefined>): string | null {
  const valid = values
    .filter((v): v is string => Boolean(v) && Number.isFinite(new Date(v as string).getTime()))
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())
  return valid[0] ?? null
}

function paidAtIso(payment: PaymentRow): string {
  // paid_at is a DATE in the current schema. created_at supplies the actual
  // recorded timestamp and avoids moving a cleared payment after a cutoff.
  return payment.created_at || `${payment.paid_at}T00:00:00.000Z`
}

export function derivePayrollEligibility(input: {
  job: JobRow
  state?: JobStateRow
  payments: PaymentRow[]
  costs: CostRow[]
}): { eligibleAt: string | null; reason: string | null; deductibleCosts: number } {
  const installAt = input.state?.install_completed_at || input.job.completed_at
  if (!installAt && input.job.status !== 'complete' && input.job.status !== 'collected') {
    return { eligibleAt: null, reason: 'not_installed', deductibleCosts: 0 }
  }

  const cleared = input.payments.filter((p) => p.funding_status === 'cleared')
  // One "paid in full" rule (lib/job-collection.ts): payments within $0.05, or a super
  // admin forced it with a reason. A job with no sale amount is not paid — it is broken.
  const collection = evaluateJobCollection({
    saleAmount: input.job.sale_amount,
    invoiceTaxCents: input.job.invoice_tax_cents,
    timeAndMaterialsInvoicedCents: input.job.tm_invoiced_cents ?? null,
    timeAndMaterialsPending: input.job.tm_pending ?? null,
    payments: input.payments,
    allowCloseWithBalance: input.job.allow_close_with_balance,
    closeBalanceBy: input.job.close_balance_by,
  })
  if (!collection.paidInFull) return { eligibleAt: null, reason: 'not_funded', deductibleCosts: 0 }

  const blockingCosts = input.costs.filter(
    (line) => line.deduct_from_commission_base && !line.approved
  )
  if (blockingCosts.length > 0) {
    return { eligibleAt: null, reason: 'missing_costs', deductibleCosts: 0 }
  }

  const fundedAt =
    input.state?.fully_funded_at ||
    latestIso(cleared.map(paidAtIso)) ||
    (collection.forcedPaidInFull ? input.job.close_balance_at || installAt : null)
  const costsAt =
    input.state?.costs_ready_at ||
    latestIso(input.costs.filter((c) => c.approved).map((c) => c.updated_at || c.created_at)) ||
    installAt

  if (!installAt || !fundedAt || !costsAt) {
    return { eligibleAt: null, reason: 'missing_eligibility_timestamp', deductibleCosts: 0 }
  }

  const eligibleAt = latestIso([installAt, fundedAt, costsAt])
  const deductibleCosts = roundMoney(
    input.costs
      .filter((line) => line.approved && line.deduct_from_commission_base)
      .reduce((sum, line) => sum + (Number(line.amount) || 0), 0)
  )
  return { eligibleAt, reason: null, deductibleCosts }
}

function monthBounds(jobs: JobRow[], fallbackDate: string): { from: string; to: string } {
  const months = jobs
    .map((j) => j.sale_date?.slice(0, 7))
    .filter((v): v is string => Boolean(v))
    .sort()
  const first = months[0] || fallbackDate.slice(0, 7)
  const last = months[months.length - 1] || fallbackDate.slice(0, 7)
  const [year, month] = last.split('-').map(Number)
  const lastDay = new Date(year, month, 0).getDate()
  return { from: `${first}-01`, to: `${last}-${String(lastDay).padStart(2, '0')}` }
}

/**
 * Builds immutable job snapshots and participant payout lines for all eligible,
 * previously-unpaid jobs through a payroll period cutoff. Safe to retry.
 */
export async function materializePayrollPeriod(
  supabase: SupabaseClient,
  input: { orgId: string; periodId: string; actorUserId: string; onlyJobIds?: string[] }
): Promise<MaterializePayrollPeriodResult> {
  const { orgId, periodId, actorUserId } = input
  const { data: periodData, error: periodError } = await supabase
    .from('payroll_periods')
    .select('id, cutoff_at, scheduled_pay_date, status')
    .eq('id', periodId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (periodError || !periodData) throw periodError || new Error('Payroll period not found')
  const period = periodData as PeriodRow
  if (period.status === 'paid' || period.status === 'cancelled') {
    throw new Error(`Cannot materialize a ${period.status} payroll period`)
  }

  /** `ids` null = every job of the company. */
  const jobsPage = (ids: string[] | null, from: number, to: number) => {
    let q = supabase
      .from('production_jobs')
      .select(
        'id, job_number, status, sale_date, sale_amount, commission_comp_base, commission_pre_tax_subtotal, dealer_fee_amount, salesperson_id, project_id, completed_at, allow_close_with_balance, close_balance_by, close_balance_at'
      )
      .eq('org_id', orgId)
      .not('sale_date', 'is', null)
      .lte('sale_date', period.cutoff_at.slice(0, 10))
      .in('status', ['complete', 'collected'])
      // Settled outside the CRM before cutover: the CRM never pays these (and the double-pay checks never see them).
      .is('payroll_settled_externally_at', null)
    if (ids) q = q.in('id', ids) // id-list-ok: read through selectIn below
    // Pages need an order; this is the one the pay-week planner uses.
    return q.order('sale_date', { ascending: true }).order('id', { ascending: true }).range(from, to)
  }
  // One row per job: a job edited between two pages must not be paid twice.
  const candidateJobs = oneRowPerId(input.onlyJobIds?.length
    ? await selectIn<JobRow>(Array.from(new Set(input.onlyJobIds)), (ids, from, to) => jobsPage(ids, from, to))
    : await fetchSupabaseAllPages<JobRow>((from, to) => jobsPage(null, from, to)))
  const jobIds = candidateJobs.map((j) => j.id)
  // Invoice sales tax is owed on top of sale_amount (lib/job-invoice-tax.ts); 0 for jobs without it.
  const invoiceTaxByJob = jobIds.length ? await loadJobInvoiceFacts(supabase, jobIds) : new Map<string, JobInvoiceFacts>()
  for (const job of candidateJobs) {
    job.invoice_tax_cents = invoiceTaxByJob.get(job.id)?.taxCents ?? 0
    job.tm_invoiced_cents = collectionInvoiceFields(invoiceTaxByJob.get(job.id)).timeAndMaterialsInvoicedCents
    job.tm_pending = collectionInvoiceFields(invoiceTaxByJob.get(job.id)).timeAndMaterialsPending
  }

  if (jobIds.length === 0) {
    return {
      periodId,
      eligibleJobs: 0,
      snapshotsCreated: 0,
      payoutLinesCreated: 0,
      skippedJobs: [],
      selfGenSetterConflictJobIds: [],
    }
  }

  const [
    existingSnapshots,
    stateData,
    paymentData,
    costData,
    periodLineData,
  ] = await Promise.all([
    selectIn<{ id: string; job_id: string; payroll_period_id: string }>(jobIds, (ids, from, to) =>
      supabase.from('payroll_job_snapshots').select('id, job_id, payroll_period_id').eq('org_id', orgId).in('job_id', ids).order('id').range(from, to)),
    // One row per job (its key is the job).
    selectIn<JobStateRow>(jobIds, (ids) =>
      supabase
        .from('job_payroll_state')
        .select('job_id, install_completed_at, fully_funded_at, costs_ready_at')
        .eq('org_id', orgId)
        .in('job_id', ids)),
    selectIn<PaymentRow>(jobIds, (ids, from, to) =>
      // org-scope-ok: the job ids were read for this company just above; older payments have no org_id
      supabase.from('job_payments').select('job_id, amount_cents, funding_status, paid_at, created_at').in('job_id', ids).order('id').range(from, to)),
    // The one cost ledger reader (lib/job-cost-ledger.ts): live lines only, so an archived
    // duplicate (26-0013's two $918 lending-fee lines) no longer counts or blocks.
    loadJobCostLedger(supabase, orgId, jobIds).then((ledger) => Array.from(ledger.values()).flatMap((entry) => entry.lines)),
    selectIn<{ payroll_job_snapshot_id: string }>(jobIds, (ids, from, to) =>
      supabase.from('payroll_payout_lines').select('payroll_job_snapshot_id').eq('org_id', orgId).eq('payroll_period_id', periodId).in('job_id', ids).order('id').range(from, to)),
  ])

  // A job counts as paid if it has a snapshot in ANOTHER period, or one in THIS period
  // that has payout lines. A lineless snapshot in this period is debris from a failed
  // write (nothing was paid), so the job is retried; the same-period upsert below
  // reuses that snapshot row.
  const snapshotIdsWithLinesHere = new Set(
    periodLineData.map((r) => r.payroll_job_snapshot_id)
  )
  const alreadySnapshotted = new Set(
    existingSnapshots
      .filter((r) => r.payroll_period_id !== periodId || snapshotIdsWithLinesHere.has(r.id))
      .map((r) => r.job_id)
  )
  const stateByJob = new Map(stateData.map((r) => [r.job_id, r]))
  const paymentsByJob = new Map<string, PaymentRow[]>()
  for (const row of paymentData) {
    paymentsByJob.set(row.job_id, [...(paymentsByJob.get(row.job_id) || []), row])
  }
  const costsByJob = new Map<string, CostRow[]>()
  for (const row of costData as CostRow[]) {
    costsByJob.set(row.job_id, [...(costsByJob.get(row.job_id) || []), row])
  }

  const skippedJobs: MaterializePayrollPeriodResult['skippedJobs'] = []
  const eligible = candidateJobs.flatMap((job) => {
    if (alreadySnapshotted.has(job.id)) {
      skippedJobs.push({ jobId: job.id, reason: 'already_snapshotted' })
      return []
    }
    const result = derivePayrollEligibility({
      job,
      state: stateByJob.get(job.id),
      payments: paymentsByJob.get(job.id) || [],
      costs: costsByJob.get(job.id) || [],
    })
    if (result.reason || !result.eligibleAt) {
      skippedJobs.push({ jobId: job.id, reason: result.reason || 'not_eligible' })
      return []
    }
    if (new Date(result.eligibleAt).getTime() > new Date(period.cutoff_at).getTime()) {
      skippedJobs.push({ jobId: job.id, reason: 'after_cutoff' })
      return []
    }
    return [{ job, eligibleAt: result.eligibleAt, deductibleCosts: result.deductibleCosts }]
  })

  if (eligible.length === 0) {
    return {
      periodId,
      eligibleJobs: 0,
      snapshotsCreated: 0,
      payoutLinesCreated: 0,
      skippedJobs,
      selfGenSetterConflictJobIds: [],
    }
  }

  const eligibleJobs = eligible.map((e) => e.job)
  const projectIds = Array.from(
    new Set(eligibleJobs.map((j) => j.project_id).filter((v): v is string => Boolean(v)))
  )
  const projects = await selectIn<{ id: string; opportunity_id: string | null }>(projectIds, (ids) =>
    supabase.from('projects').select('id, opportunity_id').eq('org_id', orgId).in('id', ids))
  const opportunityIds = Array.from(
    new Set(projects.map((p) => p.opportunity_id).filter((v): v is string => Boolean(v)))
  )
  const opportunities = await selectIn<{ id: string; owner_user_id: string | null; setter_user_id: string | null }>(opportunityIds, (ids) =>
    supabase.from('opportunities').select('id, owner_user_id, setter_user_id').eq('org_id', orgId).in('id', ids))
  const oppById = new Map(opportunities.map((o) => [o.id, o]))
  const oppByProjectId = new Map<string, { owner_user_id?: string | null; setter_user_id?: string | null } | null>()
  const oppIdByProjectId = new Map<string, string>()
  for (const project of projects) {
    oppByProjectId.set(
      project.id as string,
      project.opportunity_id ? oppById.get(project.opportunity_id as string) || null : null
    )
    if (project.opportunity_id) {
      oppIdByProjectId.set(project.id as string, project.opportunity_id as string)
    }
  }

  // Everything the derived lines need (inspection, manager override, self-gen),
  // loaded once for the whole period rather than per job. Shared with the payroll
  // preview route so the two can never drift. Each rate defaults to 0 = off, and a
  // rate of 0 skips its lookup entirely.
  const derivedContext = await loadDerivedCommissionContext(supabase, { orgId, opportunityIds })
  const selfGenSetterConflictJobIds: string[] = []

  // Per-job overrides that REPLACE a producer's comp-plan commission (see
  // loadProducerCommissionOverrides). Batched for the whole period rather than
  // re-queried per participant.
  const producerOverrides = await loadProducerCommissionOverrides(
    supabase,
    orgId,
    eligibleJobs.map((j) => j.id)
  )

  const bounds = monthBounds(eligibleJobs, period.cutoff_at)
  const tierMetrics = await buildMonthlyTierMetricMaps(supabase, orgId, bounds.from, bounds.to)

  const now = new Date().toISOString()
  const { data: periodSnapshot, error: periodSnapshotError } = await supabase
    .from('payroll_period_snapshots')
    .upsert(
      { org_id: orgId, payroll_period_id: periodId, locked_at: now, locked_by: actorUserId },
      { onConflict: 'payroll_period_id' }
    )
    .select('id')
    .single()
  if (periodSnapshotError || !periodSnapshot) {
    throw periodSnapshotError || new Error('Failed to create payroll period snapshot')
  }

  let snapshotsCreated = 0
  let payoutLinesCreated = 0
  const flatBonusApplied = new Set<string>()

  for (const item of eligible) {
    const job = item.job
    const payrollSnapshot = buildCommissionPayrollSnapshot(job)
    if (!payrollSnapshot.compBase || payrollSnapshot.compBase <= 0 || payrollSnapshot.poolCap == null) {
      skippedJobs.push({ jobId: job.id, reason: 'missing_commission_base' })
      continue
    }
    const opportunity = job.project_id ? oppByProjectId.get(job.project_id) || null : null
    const participants = collectParticipants(job, opportunity)
    if (participants.length === 0) {
      skippedJobs.push({ jobId: job.id, reason: 'missing_participants' })
      continue
    }

    const rawByUser = new Map<string, number>()
    const meta = new Map<
      string,
      { role: string; plan: CompPlanForCalc; calc: ReturnType<typeof computeRawCommissionForParticipant>; flatBonus: number }
    >()
    const saleDate = job.sale_date || period.cutoff_at.slice(0, 10)
    const monthKey = monthKeyFromSaleDate(job.sale_date)

    // Producers whose pay on THIS job was overridden by an admin. Their comp plan is
    // not consulted at all — the override is the whole answer — so they are collected
    // here and written as their own rows below, keeping `meta` (which snapshots a
    // resolved plan) untouched.
    const overriddenProducers: Array<{
      participant: PayrollParticipant
      resolved: { amount: number; basis: 'flat' | 'percent' }
    }> = []

    for (const participant of participants) {
      const override = producerOverrides.get(
        producerOverrideKey(
          job.id,
          participant.userId,
          producerStorageRoleForParticipant(participant.role)
        )
      )
      const overrideResolved = resolveProducerOverrideAmount(override, payrollSnapshot.compBase)
      if (overrideResolved) {
        overriddenProducers.push({ participant, resolved: overrideResolved })
        rawByUser.set(poolKey(participant.userId, participant.role), overrideResolved.amount)
        // Deliberately skips the comp plan AND the monthly flat-bonus bookkeeping:
        // an overridden line carries no plan-derived bonus, and the once-per-month
        // flat bonus slot stays unconsumed so it can still land on another job.
        continue
      }

      const assignment = await loadActiveCompPlanForUser(supabase, participant.userId, orgId, saleDate)
      const plan = assignment?.comp_plans as unknown as CompPlanForCalc | null
      if (!plan) continue
      const metrics = periodSitsAndCloseRateForParticipant({
        userId: participant.userId,
        monthKey,
        participantRole: participant.role,
        sitsBySetterMonth: tierMetrics.sitsBySetterMonth,
        sitsByOwnerMonth: tierMetrics.sitsByOwnerMonth,
        salesByOwnerMonth: tierMetrics.salesByOwnerMonth,
      })
      const calc = computeRawCommissionForParticipant({
        plan,
        commissionableAmount: payrollSnapshot.compBase,
        periodSits: metrics.periodSits,
        periodClosingRatePct: metrics.periodClosingRatePct,
        overridePercentage: assignment?.override_percentage ?? null,
      })
      if (calc.unsupported) continue
      const bonusKey = `${participant.userId}|${monthKey || ''}`
      const flatBonus =
        calc.volumeBonusFlat > 0 && !flatBonusApplied.has(bonusKey) ? calc.volumeBonusFlat : 0
      if (flatBonus > 0) flatBonusApplied.add(bonusKey)
      meta.set(participant.userId, { role: participant.role, plan, calc, flatBonus })
      // Per-COMPONENT pool-cap rule: a hybrid plan's per-sale percentage / $-per-job
      // amount counts inside the cap; its hourly and per-unit dollars never reach
      // calc.totalAmount at all. See lib/calculate-commission-from-plan.ts.
      rawByUser.set(
        poolKey(participant.userId, participant.role),
        calc.countsTowardPoolCap ? calc.totalAmount : 0
      )
    }

    // Additive per-job participants (inspector, manager overrides). These count
    // INSIDE the commission pool: they enter rawByUser before scaling, so if a job's
    // total sales pay would exceed the pool cap, every line — inspection included —
    // scales down together. Keyed by user+role so one person who both closes and
    // inspects a job keeps two independently-scaled lines.
    const explicitAdditive = await loadAdditiveDealCommissionParticipants(supabase, orgId, job.id)
    const jobOpportunityId = job.project_id ? oppIdByProjectId.get(job.project_id) ?? null : null
    const derived = buildAdditiveParticipantsForJob({
      explicit: explicitAdditive,
      context: derivedContext,
      opportunityId: jobOpportunityId,
      setterUserId: opportunity?.setter_user_id ?? null,
      salespersonId: job.salesperson_id ?? null,
      opportunityOwnerUserId: opportunity?.owner_user_id ?? null,
      saleDate: job.sale_date ?? null,
    })
    const additiveParticipants = derived.participants
    if (derived.selfGenSetterConflict) {
      selfGenSetterConflictJobIds.push(job.id)
      console.warn('materializePayrollPeriod: self-gen job also has a setter; 6% line suppressed', {
        orgId,
        periodId,
        jobId: job.id,
        jobNumber: job.job_number,
      })
    }
    // Captured as a local const: the guard above proves compBase is a positive
    // number, but TypeScript drops property narrowing inside the closures below.
    const additiveCommissionBase = payrollSnapshot.compBase
    const additivePayable = additiveParticipants.flatMap((participant) => {
      const resolved = resolveAdditiveParticipantAmount(participant, additiveCommissionBase)
      // A row with neither an override amount nor a percent pays nothing; skip it
      // rather than writing a $0 payout line.
      if (resolved.basis === 'none' || resolved.amount === 0) return []
      return [{ participant, resolved }]
    })
    for (const { participant, resolved } of additivePayable) {
      rawByUser.set(poolKey(participant.userId, participant.role), resolved.amount)
    }

    const scaled = scaleCommissionsToPool(rawByUser, payrollSnapshot.poolCap)
    const payoutRows = Array.from(meta.entries()).map(([userId, value]) => {
      const key = poolKey(userId, value.role)
      const gross = roundMoney((rawByUser.get(key) || 0) + value.flatBonus)
      const net = roundMoney((scaled.scaled.get(key) || 0) + value.flatBonus)
      return {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        user_id: userId,
        participant_role: value.role,
        gross_amount: gross,
        net_amount: net,
        chargeback_applied_amount: 0,
        comp_plan_snapshot: {
          plan: value.plan,
          calculation: value.calc,
          pool_cap_enforced: scaled.enforced,
        },
      }
    })
    // Overridden producers keep their ORIGINAL participant role (sales_rep / setter /
    // owner) on the payout line, so statements, pool keys and the retry-dedupe key
    // below all read exactly as they would without an override — only the amount
    // changes. A deliberate $0 still writes a line: "paid nothing on this deal" is an
    // auditable fact, and silently dropping it would look identical to a bug.
    const producerOverrideRows = overriddenProducers.map(({ participant, resolved }) => {
      const key = poolKey(participant.userId, participant.role)
      return {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        user_id: participant.userId,
        participant_role: participant.role,
        gross_amount: resolved.amount,
        net_amount: roundMoney(scaled.scaled.get(key) ?? resolved.amount),
        chargeback_applied_amount: 0,
        comp_plan_snapshot: {
          source: 'deal_commission_roles_producer_override',
          basis: resolved.basis,
          storage_role: producerStorageRoleForParticipant(participant.role),
          commission_base: payrollSnapshot.compBase,
          pool_cap_enforced: scaled.enforced,
          note: 'Comp plan bypassed: an explicit per-job override replaced this line.',
        },
      }
    })

    const additiveRows = additivePayable.map(({ participant, resolved }) => {
      const key = poolKey(participant.userId, participant.role)
      return {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        user_id: participant.userId,
        participant_role: participant.role,
        gross_amount: resolved.amount,
        net_amount: roundMoney(scaled.scaled.get(key) ?? resolved.amount),
        chargeback_applied_amount: 0,
        comp_plan_snapshot: {
          source: participant.sourceSnapshot ? 'derived_commission' : 'deal_commission_roles',
          basis: resolved.basis,
          override_amount: participant.overrideAmount,
          override_percent: participant.overridePercent,
          commission_base: payrollSnapshot.compBase,
          pool_cap_enforced: scaled.enforced,
          ...(participant.sourceSnapshot || {}),
        },
      }
    })

    const allPayoutRows = [...payoutRows, ...producerOverrideRows, ...additiveRows]
    if (allPayoutRows.length === 0) {
      skippedJobs.push({ jobId: job.id, reason: 'no_resolvable_participant_plans' })
      continue
    }

    const grossTotal = roundMoney(allPayoutRows.reduce((sum, row) => sum + row.gross_amount, 0))
    const netTotal = roundMoney(allPayoutRows.reduce((sum, row) => sum + row.net_amount, 0))
    const { data: jobSnapshot, error: jobSnapshotError } = await supabase
      .from('payroll_job_snapshots')
      .upsert(
        {
          org_id: orgId,
          payroll_period_snapshot_id: periodSnapshot.id,
          payroll_period_id: periodId,
          job_id: job.id,
          contract_total: job.sale_amount,
          signed_change_orders_total: 0,
          commissionable_change_orders_total: 0,
          dealer_fee: job.dealer_fee_amount || 0,
          deductible_costs_total: item.deductibleCosts,
          commission_base: payrollSnapshot.compBase,
          comp_plan_version: Object.fromEntries(
            Array.from(meta.entries()).map(([userId, value]) => [userId, value.plan])
          ),
          participants: allPayoutRows.map((row) => ({
            user_id: row.user_id,
            role: row.participant_role,
          })),
          gross_payout_total: grossTotal,
          net_payout_total: netTotal,
          pay_date: period.scheduled_pay_date,
          payload: {
            eligible_at: item.eligibleAt,
            commission_source: payrollSnapshot.source,
            pool_cap: payrollSnapshot.poolCap,
            derived_commission_rates: resolveDerivedCommissionRatesForSaleDate(
              derivedContext.rateHistory,
              job.sale_date
            ),
            self_gen_setter_conflict: derived.selfGenSetterConflict,
          },
        },
        { onConflict: 'payroll_period_id,job_id' }
      )
      .select('id')
      .single()
    if (isPayrollAlreadyPaidError(jobSnapshotError)) {
      // Another lock paid this job after `alreadySnapshotted` was read. The DB trigger
      // (202610210002_payroll_no_cross_period_double_pay.sql) rejected the write; skip
      // the job exactly as the up-front check would have.
      skippedJobs.push({ jobId: job.id, reason: 'already_paid_by_race' })
      continue
    }
    if (jobSnapshotError || !jobSnapshot) {
      throw jobSnapshotError || new Error(`Failed to snapshot job ${job.job_number}`)
    }
    const rowsWithSnapshot = allPayoutRows.map((row) => ({
      ...row,
      payroll_job_snapshot_id: jobSnapshot.id,
    }))
    // Snapshot and lines are separate PostgREST calls, so a failure here would leave a
    // snapshot with no lines: every later lock would treat the job as paid and it would
    // never be paid at all. Remove that snapshot before giving up on the job.
    let payoutError: unknown = null
    let missingRows: typeof rowsWithSnapshot = []
    // Keep the application retry-safe even before the additive unique-index
    // migration reaches an environment with legacy migration-history drift.
    const { data: existingPayoutRows, error: existingPayoutError } = await supabase
      .from('payroll_payout_lines')
      .select('user_id, participant_role')
      .eq('payroll_period_id', periodId)
      .eq('job_id', job.id)
    if (existingPayoutError) {
      payoutError = existingPayoutError
    } else {
      const existingPayoutKeys = new Set(
        (existingPayoutRows || []).map((row) => `${row.user_id}|${row.participant_role}`)
      )
      missingRows = rowsWithSnapshot.filter(
        (row) => !existingPayoutKeys.has(`${row.user_id}|${row.participant_role}`)
      )
      if (missingRows.length > 0) {
        const { error } = await supabase.from('payroll_payout_lines').insert(missingRows)
        payoutError = error
      }
    }
    if (payoutError) {
      await discardSnapshotIfLineless(supabase, orgId, jobSnapshot.id as string, job.job_number)
      if (isPayrollAlreadyPaidError(payoutError)) {
        skippedJobs.push({ jobId: job.id, reason: 'already_paid_by_race' })
        continue
      }
      throw payoutError
    }
    snapshotsCreated += 1
    payoutLinesCreated += missingRows.length

    // org-scope-ok: `job` was read for this company above, and the row carries its org_id
    const { error: stateUpdateError } = await supabase.from('job_payroll_state').upsert(
      {
        job_id: job.id,
        org_id: orgId,
        install_completed_at: stateByJob.get(job.id)?.install_completed_at || job.completed_at,
        fully_funded_at:
          stateByJob.get(job.id)?.fully_funded_at ||
          latestIso((paymentsByJob.get(job.id) || []).filter((p) => p.funding_status === 'cleared').map(paidAtIso)),
        costs_ready_at:
          stateByJob.get(job.id)?.costs_ready_at ||
          latestIso((costsByJob.get(job.id) || []).filter((c) => c.approved).map((c) => c.updated_at || c.created_at)) ||
          job.completed_at,
        payroll_eligible_at: item.eligibleAt,
        payroll_cutoff_at: period.cutoff_at,
        scheduled_pay_date: period.scheduled_pay_date,
        current_payroll_period_id: periodId,
        updated_at: now,
      },
      { onConflict: 'job_id' }
    )
    if (stateUpdateError) throw stateUpdateError
  }

  return {
    periodId,
    eligibleJobs: eligible.length,
    snapshotsCreated,
    payoutLinesCreated,
    skippedJobs,
    selfGenSetterConflictJobIds,
  }
}
