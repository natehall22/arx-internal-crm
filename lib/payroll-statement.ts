import type { SupabaseClient } from '@supabase/supabase-js'
import {
  computePeriodUnitEarningsForUser,
  loadStoredUnitEarnings,
  resolvePayrollPeriodWindow,
  type CompPlanForPeriodUnitPay,
  type PeriodUnitEarningsResult,
} from '@/lib/comp-plan-period-unit-earnings'
import { computeHourlyEarnings } from '@/lib/weekly-payroll/hourly-earnings'
import { loadActiveCompPlanForUser, producerStorageRoleForParticipant } from '@/lib/payroll-export'
import { roundMoney } from '@/lib/money'
import { paidAsOn, type PaidAs } from '@/lib/paid-as'
import { loadPaidAsOrNone } from '@/lib/paid-as-db'
import { cutoffYmd } from '@/lib/payroll-week-schedule'
import { loadPeriodAdjustments } from '@/lib/payroll-adjustments'
import { placePeriod } from '@/lib/payroll-pay-week'
import { adjustmentReasonVisible, jobLineLabel, streetOf } from '@/lib/payroll-pay-sheet'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { loadMinimumDecisions, weeklyMinimumMath } from '@/lib/payroll-weekly-minimum'
import { cutoffYmdEt } from '@/lib/weekly-payroll/cutoff'
import { orgTodayYmd } from '@/lib/project-tools/org-today'

/**
 * The `deal_commission_roles.role` that would override a given payout line.
 *
 * Producer lines (`sales_rep` / `owner` / `setter`) are stored under the table's own
 * names — `sales_rep` and `owner` both as `closer` — so matching a payout line to its
 * override row on the raw role string alone silently missed every closer override.
 * Additive roles (`inspector`, `custom`, …) are stored under their own name already.
 */
function overrideStorageRoleForPayoutLine(participantRole: string): string {
  if (participantRole === 'sales_rep' || participantRole === 'owner' || participantRole === 'setter') {
    return producerStorageRoleForParticipant(participantRole)
  }
  return participantRole
}

export type PayrollStatementDealRow = {
  jobId: string
  jobNumber: string | null
  customerName: string | null
  /** Street only (before the first comma); set only when the job has an address. */
  address?: string
  holdStatus: 'held_till_install' | 'released' | 'paid' | null
  ntpDate: string | null
  installDate: string | null
  commissionableAmount: number | null
  role: string
  ntpCommission: number
  revenueCommission: number
  premierPricingCommission: number
  /**
   * `null` when no override row exists (or it was cleared) — distinct from `0`, which
   * is an explicit "pay nothing on this deal" and is what takes a producer off a
   * re-split job. Collapsing the two would hide a deliberate zero from the admin who
   * set it, and render it as an empty input they could resave as a no-op.
   */
  overrideAmount: number | null
  dealTotal: number
}

export type PayrollStatementChargebackRow = {
  chargebackId: string
  appliedAmount: number
  reason: string | null
  jobId: string | null
  /** "26-0037 · Jane Smith · 9917 Brigstock Ct" (`jobLineLabel`); present only when the chargeback's job was found. */
  jobLabel?: string
}

export type PayrollStatementBonusLine = {
  id: string
  bonusType: string
  description: string | null
  amount: number
}

/**
 * `jobId` / `customer` / `jobNumber` are present only on a fix tied to a job (absent otherwise, so a statement with no such fix is
 * byte-identical to before): the pay documents show that fix as the job's Commission, with its customer.
 */
export type PayrollStatementAdjustment = { id: string; kind: string; reason: string; amount: number; jobId?: string; customer?: string; jobNumber?: string; /** street only */ address?: string }

export type PayrollStatementPayload = {
  period: {
    id: string
    label: string
    cutoffAt: string
    startAt: string
    endAt: string
    payDate: string
    status: string
  }
  rep: { id: string; name: string }
  deals: PayrollStatementDealRow[]
  hourly: {
    regularHours: number
    overtimeHours: number
    hourlyRate: number
    regularEarnings: number
    overtimeEarnings: number
    total: number
    notes: string | null
  } | null
  periodUnits: PeriodUnitEarningsResult | null
  totals: {
    grossCommission: number
    hourlyEarnings: number
    periodUnitEarnings: number
    bonusEarnings: number
    /** Signed fixes / carried balances on this week's check (payroll_adjustments). */
    adjustments: number
    chargebacksApplied: number
    netPayout: number
    hasDeficit: boolean
  }
  chargebacks: PayrollStatementChargebackRow[]
  bonuses: PayrollStatementBonusLine[]
  adjustments: PayrollStatementAdjustment[]
  /** How the person was paid that week (lib/paid-as.ts): what the statement may say about tax. Absent when nobody said. */
  paidAs?: PaidAs
  /** The company's pay-sheet words (`orgs.settings.paySheet.labels`), added by the statement API for the screen's `payWord` calls. */
  payLabels?: Record<string, string>
}

/** The one "what is this person paid" formula: statements, the Pay-this-week preview and the CSV all use it. */
/**
 * What a non-office viewer gets of a statement. Adjustment (fix / withholding) reasons stay (`adjustmentReasonVisible`); the weekly-minimum math
 * and chargeback reasons are dropped unless the company's pay sheet has show math on. System lines keep their own sentence. Pure.
 */
export function redactStatementReasons(s: PayrollStatementPayload, showMath: boolean): PayrollStatementPayload {
  if (showMath) return s
  return {
    ...s,
    // `adjustmentReasonVisible` is the one rule: fix / withholding reasons stay; only the weekly-minimum math is cleared here.
    adjustments: s.adjustments?.map((a) => (adjustmentReasonVisible(a.kind, showMath) ? a : { ...a, reason: '' })),
    chargebacks: s.chargebacks.map((c) => ({ ...c, reason: null })),
  }
}

/** How somebody is paid is for them and the payroll office. A manager reading a team statement gets it without. Pure. */
export function withoutPaidAs({ paidAs: _, ...rest }: PayrollStatementPayload): PayrollStatementPayload {
  return rest
}

export function computeNetPayout(parts: { commission: number; hourly: number; units: number; bonus: number; chargebacks: number; adjustments?: number }): number {
  return parts.commission + parts.hourly + parts.units + parts.bonus + (parts.adjustments ?? 0) - parts.chargebacks
}

export async function buildPayrollStatement(
  supabase: SupabaseClient,
  orgId: string,
  periodId: string,
  userId: string
): Promise<PayrollStatementPayload | null> {
  // Read in three steps: what the week and the person name, then the jobs on the lines, then those jobs' customers.
  const adjustmentsRead = loadPeriodAdjustments(supabase, orgId, periodId)
  const minimumsRead = loadMinimumDecisions(supabase, orgId, periodId)
  const scheduleRead = loadPayWeekSchedule(supabase, orgId)
  const paidAsRead = loadPaidAsOrNone(supabase, orgId, userId)
  // Awaited where they are used: a read that fails meanwhile is thrown there, never an unhandled rejection.
  for (const read of [adjustmentsRead, minimumsRead, scheduleRead]) read.catch(() => undefined)
  const [{ data: period, error: periodErr }, { data: rep }, { data: payoutLines, error: linesError }, { data: hoursRow, error: hoursError }, { data: bonusRows, error: bonusError }] = await Promise.all([
    supabase
      .from('payroll_periods')
      .select('id, period_label, cutoff_at, scheduled_pay_date, status, units_frozen_at')
      .eq('id', periodId)
      .eq('org_id', orgId)
      .maybeSingle(),
    supabase
      .from('users')
      .select('id, full_name')
      .eq('id', userId)
      .eq('org_id', orgId)
      .maybeSingle(),
    supabase
      .from('payroll_payout_lines')
      .select(
        'id, job_id, participant_role, gross_amount, net_amount, chargeback_applied_amount, hourly_earnings, total_earnings, payroll_job_snapshot_id'
      )
      .eq('payroll_period_id', periodId)
      .eq('user_id', userId)
      .eq('org_id', orgId),
    supabase
      .from('payroll_rep_hours')
      .select('regular_hours, overtime_hours, hourly_rate_snapshot, hourly_earnings, notes')
      .eq('payroll_period_id', periodId)
      .eq('user_id', userId)
      .eq('org_id', orgId)
      .maybeSingle(),
    supabase
      .from('payroll_bonus_lines')
      .select('id, bonus_type, description, amount')
      .eq('payroll_period_id', periodId)
      .eq('user_id', userId)
      .eq('org_id', orgId)
      .in('status', ['approved', 'paid']),
  ])

  if (periodErr || !period) return null
  // A money read that fails is an error, never a $0 statement.
  if (linesError || hoursError || bonusError) throw linesError || hoursError || bonusError

  const jobIds = Array.from(new Set((payoutLines || []).map((l) => l.job_id as string)))
  const payoutLineIds = (payoutLines || []).map((l) => l.id as string)

  const [{ data: jobs }, { data: roleRows }, { data: cbApps, error: cbError }] = await Promise.all([
    jobIds.length
      ? supabase
          .from('production_jobs')
          .select(
            'id, job_number, customer_id, address_text, commission_comp_base, ntp_date, commission_hold_status, completed_at, sale_date'
          )
          .eq('org_id', orgId)
          .in('id', jobIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    jobIds.length
      ? supabase
          .from('deal_commission_roles')
          .select('job_id, role, override_amount, premier_pricing_amount')
          .eq('org_id', orgId)
          .eq('user_id', userId)
          .in('job_id', jobIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    payoutLineIds.length > 0
      ? supabase
          .from('payroll_chargeback_applications')
          .select('applied_amount, payout_line_id, chargeback_id, payroll_chargebacks(reason, job_id)')
          .eq('payroll_period_id', periodId)
          .in('payout_line_id', payoutLineIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
  ])
  if (cbError) throw cbError

  const customerIds = Array.from(
    new Set((jobs || []).map((j) => j.customer_id as string | null).filter(Boolean))
  ) as string[]
  const customerNameById = new Map<string, string>()
  if (customerIds.length > 0) {
    const { data: customers } = await supabase
      .from('customers')
      .select('id, name')
      .eq('org_id', orgId)
      .in('id', customerIds)
    for (const c of customers || []) {
      customerNameById.set(c.id as string, (c.name as string) || '')
    }
  }

  const jobById = new Map((jobs || []).map((j) => [j.id as string, j]))
  const rolesByJob = new Map<string, Record<string, unknown>[]>()
  for (const r of roleRows || []) {
    const jid = r.job_id as string
    const list = rolesByJob.get(jid) || []
    list.push(r)
    rolesByJob.set(jid, list)
  }

  const bonuses: PayrollStatementBonusLine[] = (bonusRows ?? []).map((b) => ({
    id: b.id as string,
    bonusType: b.bonus_type as string,
    description: (b.description as string | null) ?? null,
    amount: Number(b.amount) || 0,
  }))

  const deals: PayrollStatementDealRow[] = (payoutLines || []).map((line) => {
    const job = jobById.get(line.job_id as string)
    const cid = job?.customer_id as string | null | undefined
    const explicit = (rolesByJob.get(line.job_id as string) || []).find(
      (r) => r.role === overrideStorageRoleForPayoutLine(line.participant_role as string)
    )
    const gross = Number(line.gross_amount) || 0
    const net = Number(line.net_amount) || 0
    const overrideAmt =
      explicit?.override_amount != null ? Number(explicit.override_amount) : null
    const premier = Number(explicit?.premier_pricing_amount) || 0
    const holdRaw = job?.commission_hold_status as string | null | undefined
    const installed = Boolean(job?.completed_at)
    let holdStatus: PayrollStatementDealRow['holdStatus'] = null
    if (holdRaw === 'held_till_install' && !installed) holdStatus = 'held_till_install'
    else if (holdRaw === 'released') holdStatus = 'released'
    else if (period.status === 'paid') holdStatus = 'paid'

    return {
      jobId: line.job_id as string,
      jobNumber: (job?.job_number as string) || null,
      customerName: cid ? customerNameById.get(cid) ?? null : null,
      ...(streetOf(job?.address_text as string | null) ? { address: streetOf(job?.address_text as string | null) } : {}),
      holdStatus,
      ntpDate: (job?.ntp_date as string) || null,
      installDate: job?.completed_at ? String(job.completed_at).slice(0, 10) : null,
      commissionableAmount:
        job?.commission_comp_base != null ? Number(job.commission_comp_base) : null,
      role: line.participant_role as string,
      ntpCommission: 0,
      revenueCommission: gross,
      premierPricingCommission: premier,
      overrideAmount: overrideAmt,
      dealTotal: net,
    }
  })

  const chargebacks: PayrollStatementChargebackRow[] = (cbApps || []).map((a) => {
    const cb = a.payroll_chargebacks as { reason?: string; job_id?: string } | null
    return {
      chargebackId: a.chargeback_id as string,
      appliedAmount: Number(a.applied_amount) || 0,
      reason: cb?.reason ?? null,
      jobId: cb?.job_id ?? null,
    }
  })

  let hourly: PayrollStatementPayload['hourly'] = null
  if (hoursRow) {
    const rate = Number(hoursRow.hourly_rate_snapshot) || 0
    const reg = Number(hoursRow.regular_hours) || 0
    const ot = Number(hoursRow.overtime_hours) || 0
    const computed = computeHourlyEarnings({ regularHours: reg, overtimeHours: ot, hourlyRate: rate })
    hourly = {
      regularHours: reg,
      overtimeHours: ot,
      hourlyRate: rate,
      regularEarnings: computed.regularEarnings,
      overtimeEarnings: computed.overtimeEarnings,
      total: Number(hoursRow.hourly_earnings) || computed.total,
      notes: (hoursRow.notes as string) || null,
    }
  }

  const saleDate = period.cutoff_at
    ? cutoffYmdEt(String(period.cutoff_at))
    : await orgTodayYmd(supabase, orgId)
  // An approved week reads the per-unit pay stored at approval — never a recalculation. A week locked before per-unit pay was
  // frozen (no units_frozen_at) keeps the old live calculation.
  // A week approved on the new path (units frozen) is placed on the company's own pay week; a legacy week keeps the legacy window,
  // byte-identical while PAYROLL_PAY_WEEK_ENABLED is off.
  const periodWindow = period.units_frozen_at
    ? await (async () => {
        const placed = await placePeriod(supabase, orgId, period as never, await scheduleRead)
        return { startIso: placed.windowStartIso, endIso: new Date(placed.cutoffAt).toISOString() }
      })()
    : await resolvePayrollPeriodWindow(supabase, orgId, periodId, String(period.cutoff_at))
  let periodUnits: PeriodUnitEarningsResult | null = null
  if (period.units_frozen_at && period.status !== 'open') {
    const stored = (await loadStoredUnitEarnings(supabase, orgId, periodId, [userId])).get(userId)
    periodUnits = stored ? (stored.detail ?? ({ total: stored.total, lines: [] } as unknown as PeriodUnitEarningsResult)) : null
  } else {
    const assignment = await loadActiveCompPlanForUser(supabase, userId, orgId, saleDate)
    const compPlan = assignment?.comp_plans as Record<string, unknown> | null
    if (compPlan && period.cutoff_at) {
      periodUnits = await computePeriodUnitEarningsForUser(supabase, {
        orgId,
        userId,
        plan: {
          plan_type: String(compPlan.plan_type || ''),
          unit_type: (compPlan.unit_type as string | null) ?? null,
          unit_rate: compPlan.unit_rate != null ? Number(compPlan.unit_rate) : null,
          hybrid_components: (compPlan.hybrid_components as CompPlanForPeriodUnitPay['hybrid_components']) ?? null,
        },
        startIso: periodWindow.startIso,
        endIso: periodWindow.endIso,
      })
    }
  }

  const grossCommission = deals.reduce((s, d) => s + d.dealTotal, 0)
  const hourlyEarnings = hourly?.total ?? 0
  const periodUnitEarnings = periodUnits?.total ?? 0
  const adjustmentRows = (await adjustmentsRead).filter((a) => a.userId === userId)
  // A fix tied to a job names that job's customer (company-scoped reads; a failed read just leaves the job number to stand in).
  const fixJobIds = Array.from(new Set([...adjustmentRows.map((a) => a.jobId), ...chargebacks.map((c) => c.jobId)].filter((id): id is string => !!id)))
  const fixJobs = new Map<string, { jobNumber: string | null; customer: string | null; address: string | null }>()
  if (fixJobIds.length > 0) {
    const { data: fjobs } = await supabase.from('production_jobs').select('id, job_number, customer_id, address_text').eq('org_id', orgId).in('id', fixJobIds)
    const fcids = Array.from(new Set((fjobs ?? []).map((j) => j.customer_id as string | null).filter((id): id is string => !!id)))
    const { data: fcust } = fcids.length > 0 ? await supabase.from('customers').select('id, name').eq('org_id', orgId).in('id', fcids) : { data: [] as Array<Record<string, unknown>> }
    const nameById = new Map((fcust ?? []).map((c) => [c.id as string, ((c.name as string) || '').trim()]))
    for (const j of fjobs ?? []) fixJobs.set(j.id as string, { jobNumber: (j.job_number as string) || null, customer: j.customer_id ? nameById.get(j.customer_id as string) || null : null, address: (j.address_text as string) || null })
  }
  const adjustments: PayrollStatementAdjustment[] = adjustmentRows.map((a) => {
    const fj = a.jobId ? fixJobs.get(a.jobId) : undefined
    return { id: a.id, kind: a.kind, reason: a.reason, amount: a.amount, ...(a.jobId ? { jobId: a.jobId, ...(fj?.customer ? { customer: fj.customer } : {}), ...(fj?.jobNumber ? { jobNumber: fj.jobNumber } : {}), ...(streetOf(fj?.address) ? { address: streetOf(fj?.address) } : {}) } : { ...(a.customer ? { customer: a.customer } : {}), ...(a.address ? { address: a.address } : {}) }) }
  })
  // A chargeback tied to a job is named like every other job line (the job found company-scoped above; unfound = no label).
  for (const c of chargebacks) {
    const fj = c.jobId ? fixJobs.get(c.jobId) : undefined
    const label = fj ? jobLineLabel({ jobNumber: fj.jobNumber, customer: fj.customer, address: fj.address }) : ''
    if (label) c.jobLabel = label
  }
  // A weekly-minimum top-up ("greater of $X or commission") stored when the week was approved shows as its own line with its math,
  // so the emailed statement adds up to the check (lib/payroll-weekly-minimum.ts). Open weeks show it on the Pay screen instead.
  if (period.status !== 'open') {
    const min = (await minimumsRead).get(userId)
    if (min && min.amount > 0) {
      adjustments.push({ id: `minimum-${periodId}`, kind: 'weekly_minimum', reason: `Weekly minimum — ${weeklyMinimumMath(min.detail?.minimum ?? min.amount, min.detail?.commission ?? 0, min.amount)}`, amount: roundMoney(min.amount) })
    }
  }
  const adjustmentTotal = roundMoney(adjustments.reduce((s, a) => s + a.amount, 0))
  const bonusEarnings = bonuses.reduce((s, b) => s + b.amount, 0)
  const chargebacksApplied = chargebacks.reduce((s, c) => s + c.appliedAmount, 0)
  const paidAs = paidAsOn((await paidAsRead).byUser.get(userId), cutoffYmd(period.cutoff_at as string, await scheduleRead))
  const netPayout = roundMoney(computeNetPayout({
    commission: grossCommission,
    hourly: hourlyEarnings,
    units: periodUnitEarnings,
    bonus: bonusEarnings,
    adjustments: adjustmentTotal,
    chargebacks: chargebacksApplied,
  }))

  return {
    period: {
      id: period.id as string,
      label: period.period_label as string,
      cutoffAt: period.cutoff_at as string,
      startAt: periodWindow.startIso,
      endAt: periodWindow.endIso,
      payDate: period.scheduled_pay_date as string,
      status: period.status as string,
    },
    rep: { id: userId, name: (rep?.full_name as string) || userId },
    deals,
    hourly,
    periodUnits,
    totals: {
      grossCommission,
      hourlyEarnings,
      periodUnitEarnings,
      bonusEarnings,
      adjustments: adjustmentTotal,
      chargebacksApplied,
      netPayout,
      hasDeficit: netPayout < 0,
    },
    chargebacks,
    bonuses,
    adjustments,
    ...(paidAs ? { paidAs } : {}),
  }
}
