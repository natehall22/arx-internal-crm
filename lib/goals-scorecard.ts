import { sumCollectedCents } from '@/lib/job-collection'
import { loadBoardDoors } from '@/lib/door-counts'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchEffectiveSitOpportunitiesInPeriod } from '@/lib/dashboard-sit-metrics'
import {
  GOAL_CHANNEL_ATTRIBUTION_FOOTNOTE,
  GOAL_CHANNEL_LABELS,
  resolveLeadChannel,
  type GoalChannel,
} from '@/lib/goals-channel-attribution'
import {
  computeForecast,
  computeQuarterCompare,
  type ForecastGoals,
  type ForecastHistory,
  type ForecastResult,
  type GoalCoverage,
  type HistorySale,
  type HistorySit,
} from '@/lib/goals-forecast'
import { loadJobCommissions } from '@/lib/job-commission-actual'
import { loadClosedShort } from '@/lib/job-collection-db'
import { summarizeJobEconomics, type JobEconomicsRow } from '@/lib/goals-job-economics'
import { loadJobCostLedger, type JobCostSummary } from '@/lib/job-cost-ledger'
import {
  countInclusiveDays,
  getEasternDateRange,
  getEasternMonthEndDate,
  getEasternMonthRange,
  GOALS_TIMEZONE,
  listGoalMonthsInRange,
} from '@/lib/goals-period'
import {
  getSitOutcomeNormalizedIdSet,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { isRescheduledOutcomeId } from '@/lib/insurance-call-booking'
import { countsAsInspectionSet, INSPECTION_SET_APPOINTMENT_TYPE_OR } from '@/lib/inspection-set-metrics'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { goalDollars, goalFor, periodSpan, readSavedGoals, type SavedGoals } from '@/lib/revenue-goal'
import type { SoldRow } from '@/lib/sold-outlook'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { ymdInZone } from '@/lib/timezone'
import { isChangeOrderSaleRow } from '@/lib/reporting/sale-rows'

export type OrgMonthlyGoal = {
  id: string
  org_id: string
  month: string
  doors_target: number | null
  sets_target: number | null
  sits_target: number | null
  sales_target: number | null
  revenue_target: number | null
  notes: string | null
  updated_by: string | null
  updated_at: string
  updater?: { full_name: string | null; email: string | null } | null
}

export type ScorecardKpi = {
  key: string
  label: string
  value: number
  goal: number | null
  attainmentPct: number | null
  format: 'integer' | 'currency'
}

export type FunnelStage = {
  key: string
  label: string
  value: number
  conversionFromPrevious: number | null
  trailing90Conversion: number | null
}

export type ChannelRow = {
  channel: GoalChannel
  label: string
  sets: number
  sales: number
  revenue: number
}

export type ScorecardPayload = {
  month: string
  timezone: string
  kpis: ScorecardKpi[]
  funnel: FunnelStage[]
  channels: ChannelRow[]
  channelFootnote: string
  dataQuality: {
    jobsMissingCostData: number
    jobsInMonth: number
    /** Jobs payroll could not price yet: left out of the profit figures. */
    jobsNotPriced: number
    /** Payroll could not be asked at all: profit figures are not shown as if complete. */
    commissionError: boolean
  }
  goal: OrgMonthlyGoal | null
}

function attainmentPct(value: number, goal: number | null): number | null {
  if (goal == null || goal <= 0) return null
  return Math.round((value / goal) * 1000) / 10
}

async function loadSitOutcomeSet(
  supabase: SupabaseClient,
  orgId: string
): Promise<Set<string>> {
  const { data: org } = await supabase.from('orgs').select('settings').eq('id', orgId).single()
  return sitOutcomesOf(org?.settings)
}
/** The outcomes that count as a sit, from settings already read. */
export const sitOutcomesOf = (settings: unknown): Set<string> => getSitOutcomeNormalizedIdSet(((settings || {}) as { inspection_outcomes?: InspectionOutcomeConfigRow[] }).inspection_outcomes)

/**
 * Org-wide doors in a period: the board-door rule (lib/door-counts.ts `loadBoardDoors` — a pinned knock, bulk imports
 * out, a return visit within the company's repeat window counted once), the same doors as the dashboard and Sisu.
 * Paged, so a busy month is never cut at 1000 rows. Service-role client required.
 */
async function countDoorsInPeriod(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<number> {
  return (await loadBoardDoors(supabase, orgId, { start: startIso, end: endIso })).length
}

/** Door times (one per door, board-door rule) for forecast history. */
async function fetchAllDoorTimes(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<string[]> {
  return (await loadBoardDoors(supabase, orgId, { start: startIso, end: endIso })).map((d) => d.at).sort()
}

async function fetchInspectionSets(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
) {
  const data = await fetchSupabaseAllPages<{ id: string; lead_id: string | null; opportunity_id: string | null; scheduled_for: string; appointment_type: string | null; status: string | null }>((from, to) =>
    supabase
      .from('scheduled_appointments')
      .select('id, lead_id, opportunity_id, scheduled_for, appointment_type, status')
      .eq('org_id', orgId)
      .or(INSPECTION_SET_APPOINTMENT_TYPE_OR)
      .gte('scheduled_for', startIso)
      .lt('scheduled_for', endIso)
      .order('id')
      .range(from, to)
  )

  return data.filter(countsAsInspectionSet)
}

export async function fetchSignedContracts(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
) {
  // `rpt_sales`, the ONE definition of a sale: signed installation / repair agreements plus door soft wash sales.
  return fetchSupabaseAllPages<{ id: string; opportunity_id: string | null; customer_signed_at: string; project_cost: number | string | null; agreement_type: string | null; closer_user_id?: string | null; setter_user_id?: string | null }>((from, to) =>
    supabase
      .from('rpt_sales')
      .select('id:contract_id, opportunity_id, customer_signed_at:signed_at, project_cost:amount, agreement_type, closer_user_id, setter_user_id')
      .eq('org_id', orgId)
      .gte('signed_at', startIso)
      .lt('signed_at', endIso)
      .order('signed_at')
      .order('contract_id')
      .range(from, to)
  )
}

/** Two years of sold rows on the company's own calendar: the ONE history the likely finish rests on (Reports -> Forecast and Settings -> Goals). */
export async function loadSoldRows(supabase: SupabaseClient, orgId: string, timeZone: string, now: Date): Promise<SoldRow[]> {
  return soldRowsOf(await fetchSignedContracts(supabase, orgId, new Date(now.getTime() - SOLD_HISTORY_MS).toISOString(), now.toISOString()), timeZone)
}
export const SOLD_HISTORY_MS = 730 * 86_400_000
export type SignedRow = Awaited<ReturnType<typeof fetchSignedContracts>>[number]
/** `rpt_sales` rows as the likely finish reads them. */
export function soldRowsOf(rows: SignedRow[], timeZone: string): SoldRow[] {
  return rows.map((r) => ({ day: ymdInZone(new Date(r.customer_signed_at), timeZone), amount: Number(r.project_cost || 0), sale: !isChangeOrderSaleRow(r) }))
}

/** The goals saved on the old Forecast page: read where a month has none of its own (lib/revenue-goal.ts), never written. */
export async function loadSavedGoals(supabase: SupabaseClient, orgId: string): Promise<SavedGoals> {
  const { data, error } = await supabase.from('orgs').select('settings').eq('id', orgId).single()
  if (error) throw error
  return readSavedGoals(data?.settings)
}

/** Payments on this company's jobs in a span: every job id (in pages), then their payments, 200 jobs to a request. */
async function fetchJobPaymentRows<T>(supabase: SupabaseClient, orgId: string, columns: string, startDate: string, endDate: string): Promise<T[]> {
  const jobs = await fetchSupabaseAllPages<{ id: string }>((from, to) => supabase.from('production_jobs').select('id').eq('org_id', orgId).order('id').range(from, to))
  return selectIn<T>(jobs.map((j) => j.id), (ids, from, to) =>
    supabase
      // org-scope-ok: the job ids were read for this company just above
      .from('job_payments')
      .select(columns)
      .in('job_id', ids)
      .gte('paid_at', startDate)
      .lte('paid_at', endDate)
      .order('id')
      .range(from, to)
  )
}

async function fetchCollectedPayments(
  supabase: SupabaseClient,
  orgId: string,
  startDate: string,
  endDate: string
): Promise<number> {
  const payments = await fetchJobPaymentRows<{ amount_cents: number | null; paid_at: string; job_id: string; funding_status: string | null }>(supabase, orgId, 'amount_cents, paid_at, job_id, funding_status', startDate, endDate)

  // Pending payments are not money in hand (lib/job-collection.ts is the one rule).
  return sumCollectedCents(payments) / 100
}

async function fetchLeadMap(supabase: SupabaseClient, orgId: string, leadIds: string[]) {
  const map = new Map<string, { source: string | null; channel: string | null; canvass_disposition: string | null }>()
  if (leadIds.length === 0) return map

  const rows = await selectIn<{ id: string; source: string | null; channel: string | null; canvass_disposition: string | null }>(leadIds, (part) =>
    supabase.from('leads').select('id, source, channel, canvass_disposition').eq('org_id', orgId).in('id', part)
  )
  for (const row of rows) {
    map.set(row.id, row)
  }
  return map
}

async function resolveLeadIdsFromOpportunities(
  supabase: SupabaseClient,
  orgId: string,
  opportunityIds: string[]
): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>()
  if (opportunityIds.length === 0) return map
  const rows = await selectIn<{ id: string; lead_id: string | null }>(opportunityIds, (part) => supabase.from('opportunities').select('id, lead_id').eq('org_id', orgId).in('id', part))
  for (const row of rows) {
    map.set(row.id, row.lead_id)
  }
  return map
}

function buildChannelRows(
  sets: { lead_id: string | null; opportunity_id: string | null }[],
  // order_form_contracts has no lead_id column — resolved via opportunity_id only.
  sales: { opportunity_id: string | null; project_cost: number | string | null; agreement_type?: string | null }[],
  leadMap: Map<string, { source: string | null; channel: string | null; canvass_disposition: string | null }>,
  oppLeadMap: Map<string, string | null>
): ChannelRow[] {
  const channels: GoalChannel[] = ['canvass', 'inside_sales', 'other']
  const rows: ChannelRow[] = channels.map((channel) => ({
    channel,
    label: GOAL_CHANNEL_LABELS[channel],
    sets: 0,
    sales: 0,
    revenue: 0,
  }))

  const index = (channel: GoalChannel) => rows.findIndex((r) => r.channel === channel)

  const leadFor = (leadId: string | null, oppId: string | null) => {
    const resolvedLeadId = leadId || (oppId ? oppLeadMap.get(oppId) || null : null)
    if (!resolvedLeadId) return null
    return leadMap.get(resolvedLeadId) || null
  }

  for (const set of sets) {
    const lead = leadFor(set.lead_id, set.opportunity_id)
    const channel = resolveLeadChannel(lead || {})
    rows[index(channel)].sets += 1
  }

  for (const sale of sales) {
    const lead = leadFor(null, sale.opportunity_id)
    const channel = resolveLeadChannel(lead || {})
    const row = rows[index(channel)]
    if (!isChangeOrderSaleRow(sale)) row.sales += 1 // a signed change order adds dollars, never a sale
    row.revenue += Number(sale.project_cost || 0)
  }

  return rows
}

async function fetchMonthlyGoal(
  supabase: SupabaseClient,
  orgId: string,
  month: string
): Promise<OrgMonthlyGoal | null> {
  const { monthStart } = getEasternMonthRange(month)
  const { data, error } = await supabase
    .from('org_monthly_goals')
    .select(
      'id, org_id, month, doors_target, sets_target, sits_target, sales_target, revenue_target, notes, updated_by, updated_at'
    )
    .eq('org_id', orgId)
    .eq('month', monthStart)
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  let updater: OrgMonthlyGoal['updater'] = null
  if (data.updated_by) {
    const { data: userRow } = await supabase
      .from('users')
      .select('full_name, email')
      .eq('id', data.updated_by)
      .maybeSingle()
    updater = userRow ?? null
  }

  return { ...data, updater } as OrgMonthlyGoal
}

export async function getOrgMonthlyGoal(
  supabase: SupabaseClient,
  orgId: string,
  month: string
): Promise<OrgMonthlyGoal | null> {
  return fetchMonthlyGoal(supabase, orgId, month)
}

export async function buildScorecardPayload(
  supabase: SupabaseClient,
  orgId: string,
  month: string
): Promise<ScorecardPayload> {
  const { startIso, endIso, monthStart } = getEasternMonthRange(month)
  const trailingStart = new Date(new Date(startIso).getTime() - 90 * 86_400_000).toISOString()

  const sitOutcomeIdSet = await loadSitOutcomeSet(supabase, orgId)

  const [doors, sets, sits, saleRows, goal, trailingDoors, trailingSets, trailingSits, trailingSaleRows] =
    await Promise.all([
      countDoorsInPeriod(supabase, orgId, startIso, endIso),
      fetchInspectionSets(supabase, orgId, startIso, endIso),
      sitOutcomeIdSet.size === 0
        ? Promise.resolve([])
        : fetchEffectiveSitOpportunitiesInPeriod(supabase, {
            orgId,
            startIso,
            endIso,
            sitOutcomeIdSet,
          }),
      fetchSignedContracts(supabase, orgId, startIso, endIso),
      fetchMonthlyGoal(supabase, orgId, month),
      countDoorsInPeriod(supabase, orgId, trailingStart, endIso),
      fetchInspectionSets(supabase, orgId, trailingStart, endIso),
      sitOutcomeIdSet.size === 0
        ? Promise.resolve([])
        : fetchEffectiveSitOpportunitiesInPeriod(supabase, {
            orgId,
            startIso: trailingStart,
            endIso,
            sitOutcomeIdSet,
          }),
      fetchSignedContracts(supabase, orgId, trailingStart, endIso),
    ])

  // Sold dollars include signed change orders (their signed delta, on the day signed); sales COUNT agreements only.
  const contracts = saleRows.filter((c) => !isChangeOrderSaleRow(c))
  const trailingContracts = trailingSaleRows.filter((c) => !isChangeOrderSaleRow(c))
  const revenueSigned = saleRows.reduce((sum, c) => sum + Number(c.project_cost || 0), 0)

  const monthEndDate = new Date(endIso)
  monthEndDate.setUTCDate(monthEndDate.getUTCDate() - 1)
  const monthEndStr = monthEndDate.toLocaleDateString('en-CA', { timeZone: GOALS_TIMEZONE })
  const revenueCollected = await fetchCollectedPayments(supabase, orgId, monthStart, monthEndStr)

  const economicsJobs = () =>
    supabase
      .from('production_jobs')
      .select('id, sale_amount, sale_date, created_at, dealer_fee_amount, commission_comp_base, commission_pre_tax_subtotal')
      .eq('org_id', orgId)
      .neq('status', CANCELLED_JOB_STATUS)

  const monthJobs = await fetchSupabaseAllPages<JobEconomicsRow>((from, to) => economicsJobs().gte('sale_date', monthStart).lte('sale_date', monthEndStr).order('id').range(from, to))
  const undatedJobs = await fetchSupabaseAllPages<JobEconomicsRow>((from, to) => economicsJobs().is('sale_date', null).gte('created_at', startIso).lt('created_at', endIso).order('id').range(from, to))

  const jobs = [...monthJobs, ...undatedJobs]

  const jobIds = jobs.map((j) => j.id)
  const costsByJob = new Map<string, JobCostSummary>()
  if (jobIds.length > 0) {
    const ledger = await loadJobCostLedger(supabase, orgId, jobIds)
    for (const [jobId, entry] of Array.from(ledger.entries())) costsByJob.set(jobId, entry.summary)
  }

  // Payroll's own number per job. If payroll can't run, the screen says so (commissionError) instead of showing $0 commission.
  let commissionError = false
  const commissionByJob: Map<string, { cents: number | null }> = new Map()
  if (jobIds.length > 0) {
    try {
      for (const [id, c] of Array.from(await loadJobCommissions(supabase, orgId, jobIds))) commissionByJob.set(id, c)
    } catch (e) {
      commissionError = true
      console.error('goals economics: commissions failed', e)
    }
  }
  // Sold here is the signed price: a job billed by its invoices is not in it, so neither is what it failed to collect.
  const notCollected = new Map(Array.from(await loadClosedShort(supabase, orgId, jobIds)).filter(([, j]) => !j.byInvoice).map(([id, j]) => [id, j.cents]))
  const economics = summarizeJobEconomics(jobs, costsByJob, commissionByJob, notCollected)

  const leadIds = new Set<string>()
  for (const set of sets) if (set.lead_id) leadIds.add(set.lead_id)
  // order_form_contracts has no lead_id column — sales resolve to a lead only via opportunity_id below.

  const oppIds = new Set<string>()
  for (const set of sets) if (set.opportunity_id) oppIds.add(set.opportunity_id)
  for (const c of contracts) if (c.opportunity_id) oppIds.add(c.opportunity_id)

  const [leadMap, oppLeadMap] = await Promise.all([
    fetchLeadMap(supabase, orgId, Array.from(leadIds)),
    resolveLeadIdsFromOpportunities(supabase, orgId, Array.from(oppIds)),
  ])

  const funnel: FunnelStage[] = [
    {
      key: 'doors',
      label: 'Doors',
      value: doors,
      conversionFromPrevious: null,
      trailing90Conversion: null,
    },
    {
      key: 'sets',
      label: 'Sets',
      value: sets.length,
      conversionFromPrevious: doors > 0 ? sets.length / doors : null,
      trailing90Conversion: trailingDoors > 0 ? trailingSets.length / trailingDoors : null,
    },
    {
      key: 'sits',
      label: 'Sits',
      value: sits.length,
      conversionFromPrevious: sets.length > 0 ? sits.length / sets.length : null,
      trailing90Conversion: trailingSets.length > 0 ? trailingSits.length / trailingSets.length : null,
    },
    {
      key: 'sales',
      label: 'Sales',
      value: contracts.length,
      conversionFromPrevious: sits.length > 0 ? contracts.length / sits.length : null,
      trailing90Conversion: trailingSits.length > 0 ? trailingContracts.length / trailingSits.length : null,
    },
  ]

  // The same sold goal Reports -> Forecast shows for the month: its own, else the older monthly number.
  const soldGoal = goalDollars(goal?.revenue_target ?? null) ?? goalDollars((await loadSavedGoals(supabase, orgId)).month)
  const kpis: ScorecardKpi[] = [
    {
      key: 'doors',
      label: 'Doors',
      value: doors,
      goal: goal?.doors_target ?? null,
      attainmentPct: attainmentPct(doors, goal?.doors_target ?? null),
      format: 'integer',
    },
    {
      key: 'sets',
      label: 'Sets',
      value: sets.length,
      goal: goal?.sets_target ?? null,
      attainmentPct: attainmentPct(sets.length, goal?.sets_target ?? null),
      format: 'integer',
    },
    {
      key: 'sits',
      label: 'Sits',
      value: sits.length,
      goal: goal?.sits_target ?? null,
      attainmentPct: attainmentPct(sits.length, goal?.sits_target ?? null),
      format: 'integer',
    },
    {
      key: 'sales',
      label: 'Sales',
      value: contracts.length,
      goal: goal?.sales_target ?? null,
      attainmentPct: attainmentPct(contracts.length, goal?.sales_target ?? null),
      format: 'integer',
    },
    {
      key: 'revenueSigned',
      label: 'Sold',
      value: revenueSigned,
      goal: soldGoal,
      attainmentPct: attainmentPct(revenueSigned, soldGoal),
      format: 'currency',
    },
    {
      key: 'revenueCollected',
      label: 'Revenue (collected)',
      value: revenueCollected,
      goal: null,
      attainmentPct: null,
      format: 'currency',
    },
    {
      key: 'costs',
      label: 'Costs',
      value: economics.totalCosts,
      goal: null,
      attainmentPct: null,
      format: 'currency',
    },
    {
      key: 'netProfit',
      label: 'Net profit',
      value: economics.netProfit,
      goal: null,
      attainmentPct: null,
      format: 'currency',
    },
  ]

  return {
    month: monthStart.slice(0, 7),
    timezone: GOALS_TIMEZONE,
    kpis,
    funnel,
    channels: buildChannelRows(sets, saleRows, leadMap, oppLeadMap),
    channelFootnote: GOAL_CHANNEL_ATTRIBUTION_FOOTNOTE,
    dataQuality: {
      jobsMissingCostData: economics.jobsMissingCostData,
      jobsInMonth: economics.jobsInMonth,
      jobsNotPriced: economics.jobsMissingCommission,
      commissionError,
    },
    goal,
  }
}

/** Someone saved this month's goals after the form was opened. */
export class GoalChangedError extends Error {}

export async function upsertOrgMonthlyGoal(
  supabase: SupabaseClient,
  orgId: string,
  userId: string,
  input: {
    month: string
    doors_target?: number | null
    sets_target?: number | null
    sits_target?: number | null
    sales_target?: number | null
    revenue_target?: number | null
    notes?: string | null
    /** The row's `updated_at` when the form was opened (null = there was none). Left out = no check (a page opened before this existed). */
    expected_updated_at?: string | null
  }
): Promise<OrgMonthlyGoal> {
  const { monthStart } = getEasternMonthRange(input.month)

  const { data: existing, error: readError } = await supabase
    .from('org_monthly_goals')
    .select('*')
    .eq('org_id', orgId)
    .eq('month', monthStart)
    .maybeSingle()
  if (readError) throw readError
  // Every target is written, so a form opened before someone else saved (this page or Reports -> Forecast) would undo their change.
  if (input.expected_updated_at !== undefined && (existing?.updated_at ?? null) !== input.expected_updated_at) throw new GoalChangedError()

  const payload = {
    org_id: orgId,
    month: monthStart,
    doors_target: input.doors_target ?? null,
    sets_target: input.sets_target ?? null,
    sits_target: input.sits_target ?? null,
    sales_target: input.sales_target ?? null,
    revenue_target: input.revenue_target ?? null,
    notes: input.notes ?? null,
    updated_by: userId,
  }

  const changes: Record<string, { old: unknown; new: unknown }> = {}
  if (existing) {
    for (const key of [
      'doors_target',
      'sets_target',
      'sits_target',
      'sales_target',
      'revenue_target',
      'notes',
    ] as const) {
      if (existing[key] !== payload[key]) {
        changes[key] = { old: existing[key], new: payload[key] }
      }
    }
  } else {
    changes.created = { old: null, new: payload }
  }

  // Conditional: a save that landed between the read and here loses nothing.
  const { data: saved, error } = existing
    ? await supabase.from('org_monthly_goals').update(payload).eq('org_id', orgId).eq('id', existing.id).eq('updated_at', existing.updated_at).select('*').maybeSingle()
    : await supabase.from('org_monthly_goals').insert(payload).select('*').single()

  if (error?.code === '23505' || (!error && !saved)) throw new GoalChangedError()
  if (error) throw error

  if (Object.keys(changes).length > 0) {
    await supabase.from('org_monthly_goal_audit').insert({
      goal_id: saved.id,
      org_id: orgId,
      changed_by: userId,
      changes,
    })
  }

  const full = await fetchMonthlyGoal(supabase, orgId, input.month)
  if (!full) throw new Error('Goal save succeeded but reload failed')
  return full
}

/** A sit and a signed sale as the rates read them, with who each is credited to. */
export const sitOf = (row: { id: string; lead_id: string | null; setter_user_id: string | null; owner_user_id: string | null; inspection_outcome_at: string }): HistorySit => ({ at: row.inspection_outcome_at, opportunityId: row.id, leadId: row.lead_id, setterId: row.setter_user_id, closerId: row.owner_user_id })
export const saleOf = (c: SignedRow): HistorySale => ({ signedAt: c.customer_signed_at, projectCost: Number(c.project_cost || 0), opportunityId: c.opportunity_id, setterId: c.setter_user_id ?? null, closerId: c.closer_user_id ?? null })

type SetRow = { id: string; scheduled_for: string; opportunity_id: string | null; lead_id: string | null; appointment_type: string | null; status: string | null; canvasser_user_id?: string | null; closer_user_id?: string | null; outcome_not_recorded_at?: string | null }
type DealBits = { id: string; lead_id: string | null; inspection_outcome: string | null }
type OutcomeUpdate = { appointment_id: string | null; opportunity_id: string | null; lead_id: string | null; outcome: string | null; created_at?: string | null }
/**
 * What a caller has already asked for, so it is not read twice (Reports -> Forecast reads every deal, visit, result and sale of the
 * company for its open-deal rows). May hold MORE than the history's window: it is cut to it here. Left out = read here.
 */
export type HistoryReads = {
  doors: Promise<string[]>
  visits: Promise<SetRow[]>
  deals: Promise<DealBits[]>
  updates: Promise<OutcomeUpdate[]>
  contracts: Promise<SignedRow[]>
}

export async function buildForecastHistory(
  supabase: SupabaseClient,
  orgId: string,
  historyStartIso: string,
  historyEndIso: string,
  sitOutcomeIdSet: Set<string>,
  opts: { payments?: boolean; reads?: Partial<HistoryReads> } = {}
): Promise<ForecastHistory> {
  const { reads } = opts
  const ids = (list: (string | null)[]) => Array.from(new Set(list.filter((id): id is string => !!id)))
  const startMs = Date.parse(historyStartIso)
  const endMs = Date.parse(historyEndIso)
  const inWindow = (at: string) => { const t = Date.parse(at); return t >= startMs && t < endMs }

  const setRowsRead = reads?.visits
    ? reads.visits.then((rows) => rows.filter((r) => inWindow(r.scheduled_for)).sort((x, y) => Date.parse(x.scheduled_for) - Date.parse(y.scheduled_for) || (x.id < y.id ? -1 : 1)))
    : fetchSupabaseAllPages<SetRow>(async (from, to) =>
        supabase
          .from('scheduled_appointments')
          .select('id, scheduled_for, opportunity_id, lead_id, appointment_type, status, canvasser_user_id, closer_user_id, outcome_not_recorded_at')
          .eq('org_id', orgId)
          .or(INSPECTION_SET_APPOINTMENT_TYPE_OR)
          .gte('scheduled_for', historyStartIso)
          .lt('scheduled_for', historyEndIso)
          .order('scheduled_for', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      )
  // What is known about each set: did a door bring it, and did anyone save what happened? Looked for everywhere a result can be
  // saved: the visit's own update, the deal, and the lead (updates saved with no deal on them; a set with no deal: the lead's deals).
  const setsRead = setRowsRead.then((rows) => rows.filter(countsAsInspectionSet))
  const dealsRead = reads?.deals ?? setsRead.then(async (sets) => (await Promise.all([
    selectIn<DealBits>(ids(sets.map((r) => r.opportunity_id)), (part) => supabase.from('opportunities').select('id, lead_id, inspection_outcome').eq('org_id', orgId).in('id', part)),
    selectIn<DealBits>(ids(sets.filter((r) => !r.opportunity_id).map((r) => r.lead_id)), (part, from, to) => supabase.from('opportunities').select('id, lead_id, inspection_outcome').eq('org_id', orgId).in('lead_id', part).order('id').range(from, to)),
  ])).flat())
  const leadOfDealRead = dealsRead.then((deals) => new Map(deals.map((o) => [o.id, o.lead_id])))
  const leadIn = (leadOfDeal: Map<string, string | null>, r: { opportunity_id: string | null; lead_id: string | null }) => r.lead_id ?? (r.opportunity_id ? leadOfDeal.get(r.opportunity_id) ?? null : null)
  // Everything is asked for at once; a read waits only for the one whose ids it needs.
  const [doors, setRowsCounted, deals, leadOfDeal, leads, updates, sitRows, contracts] = await Promise.all([
    reads?.doors ?? fetchAllDoorTimes(supabase, orgId, historyStartIso, historyEndIso),
    setsRead,
    dealsRead,
    leadOfDealRead,
    Promise.all([setsRead, leadOfDealRead]).then(([sets, leadOfDeal]) => fetchLeadMap(supabase, orgId, ids(sets.map((r) => leadIn(leadOfDeal, r))))),
    reads?.updates
      ? reads.updates.then((rows) => rows.filter((u) => !!u.created_at && Date.parse(u.created_at) >= startMs))
      : fetchSupabaseAllPages<OutcomeUpdate>((from, to) => supabase.from('inspection_status_updates').select('id, appointment_id, opportunity_id, lead_id, outcome').eq('org_id', orgId).gte('created_at', historyStartIso).order('id').range(from, to)),
    sitOutcomeIdSet.size === 0
      ? Promise.resolve([])
      : fetchEffectiveSitOpportunitiesInPeriod(supabase, { orgId, startIso: historyStartIso, endIso: historyEndIso, sitOutcomeIdSet }),
    reads?.contracts ? reads.contracts.then((rows) => rows.filter((c) => inWindow(c.customer_signed_at))) : fetchSignedContracts(supabase, orgId, historyStartIso, historyEndIso),
  ])

  // "Rescheduled" says the visit moved, not how it went.
  const isResult = (outcome: string | null) => !!outcome?.trim() && !isRescheduledOutcomeId(outcome)
  const results = updates.filter((u) => isResult(u.outcome))
  const knownVisits = new Set(results.map((u) => u.appointment_id))
  const knownDeals = new Set<string | null>([...sitRows.map((r) => r.id), ...deals.filter((o) => isResult(o.inspection_outcome)).map((o) => o.id), ...results.map((u) => u.opportunity_id)])
  // An update tied to another deal of the same lead is about that deal, never this one.
  const orphanLeads = new Set(results.filter((u) => !u.opportunity_id).map((u) => u.lead_id))
  const knownLeads = new Set<string | null>([...sitRows.map((r) => r.lead_id), ...deals.filter((o) => isResult(o.inspection_outcome)).map((o) => o.lead_id), ...results.map((u) => u.lead_id)])
  const leadOf = (r: { opportunity_id: string | null; lead_id: string | null }) => leadIn(leadOfDeal, r)
  // A no-show is a result.
  const resultSaved = (r: { id: string; opportunity_id: string | null; lead_id: string | null; status: string | null }) => {
    if (r.status === 'no_show' || knownVisits.has(r.id)) return true
    const lead = leadOf(r)
    return r.opportunity_id ? knownDeals.has(r.opportunity_id) || (!!lead && orphanLeads.has(lead)) : !!lead && knownLeads.has(lead)
  }
  const fromDoor = (r: { opportunity_id: string | null; lead_id: string | null }) => { const lead = leads.get(leadOf(r) ?? ''); return !!lead && resolveLeadChannel(lead) === 'canvass' }

  // Conversion rates join on the pipeline record, so every stage has to carry its
  // opportunity/lead ids through — see computeSetToSitRate / computeSitToSaleRate.
  const sets = setRowsCounted.map((row) => ({
    at: row.scheduled_for,
    opportunityId: row.opportunity_id,
    leadId: row.lead_id,
    fromDoor: fromDoor(row),
    setterId: row.canvasser_user_id ?? null,
    closerId: row.closer_user_id ?? null,
    ...(resultSaved(row) ? {} : { noResult: true, ...(row.outcome_not_recorded_at ? { closedOut: true } : {}) }),
  }))

  const sits = sitRows.map(sitOf)

  // Sales are agreements (counts, conversion, typical sale value); signed change orders are dollars only (`changeOrders`).
  const sales = contracts.filter((c) => !isChangeOrderSaleRow(c)).map(saleOf)
  const changeOrders = contracts.filter((c) => isChangeOrderSaleRow(c)).map(saleOf)

  if (opts.payments === false) return { doors, sets, sits, sales, changeOrders, payments: [] }
  const historyStartDate = historyStartIso.slice(0, 10)
  const historyEndDate = new Date(historyEndIso)
  historyEndDate.setUTCDate(historyEndDate.getUTCDate() - 1)
  const endDateStr = historyEndDate.toLocaleDateString('en-CA', { timeZone: GOALS_TIMEZONE })

  const paymentRows = await fetchJobPaymentRows<{ paid_at: string; amount_cents: number | null; funding_status: string | null }>(supabase, orgId, 'paid_at, amount_cents, funding_status', historyStartDate, endDateStr)
  const payments = paymentRows.filter((p) => p.funding_status !== 'pending').map((p) => ({
    paidAt: `${p.paid_at}T12:00:00.000Z`,
    amount: (p.amount_cents || 0) / 100,
  }))

  return { doors, sets, sits, sales, changeOrders, payments }
}

/**
 * Save ONE number of a month's goal: the sold target, from Reports -> Forecast. Only that column is written, so the month's door,
 * set, sit and sales targets and its notes stay as they are.
 */
export async function saveMonthlyRevenueGoal(supabase: SupabaseClient, orgId: string, userId: string, month: string, dollars: number): Promise<void> {
  const { monthStart } = getEasternMonthRange(month)
  const { data: before, error: readError } = await supabase.from('org_monthly_goals').select('revenue_target').eq('org_id', orgId).eq('month', monthStart).maybeSingle()
  if (readError) throw readError
  const { data: saved, error } = await supabase
    .from('org_monthly_goals')
    .upsert({ org_id: orgId, month: monthStart, revenue_target: dollars, updated_by: userId }, { onConflict: 'org_id,month' })
    .select('id')
    .single()
  if (error) throw error
  const old = before?.revenue_target ?? null
  if (old !== null && Number(old) === dollars) return
  const { error: auditError } = await supabase
    .from('org_monthly_goal_audit')
    .insert({ goal_id: saved.id, org_id: orgId, changed_by: userId, changes: { revenue_target: { old, new: dollars } } })
  if (auditError) console.error('goal saved, its history line was not', auditError.message)
}

/**
 * Every month's goal row for `months` ('YYYY-MM') in ONE query (no "last updated by" join: that is `fetchMonthlyGoal`, the
 * single-month editor path). Used by the forecast and Today's Financial performance. Throws on a read error.
 */
export async function fetchMonthlyGoalRows(supabase: SupabaseClient, orgId: string, months: readonly string[]) {
  if (months.length === 0) return []
  const { data, error } = await supabase
    .from('org_monthly_goals')
    .select('month, doors_target, sets_target, sits_target, sales_target, revenue_target')
    .eq('org_id', orgId)
    .in(
      'month',
      months.map((m) => `${m}-01`)
    )
  if (error) throw error
  return data ?? []
}

/**
 * Goals live on `org_monthly_goals` one row per calendar month, but a forecast range
 * can cover several months (a quarter) or part of one (a custom range). Sum each
 * overlapping month's target, prorated by the share of that month's days the range
 * actually covers, so the Goal column always describes the range on screen.
 */
async function fetchGoalsForRange(
  supabase: SupabaseClient,
  orgId: string,
  startDate: string,
  endDate: string
): Promise<{ goals: ForecastGoals; coverage: GoalCoverage }> {
  const months = listGoalMonthsInRange(startDate, endDate)
  const totals = { doors: 0, sets: 0, sits: 0, sales: 0, revenueSigned: 0 }
  const monthsMissingGoal: string[] = []
  let prorated = false
  let anyTarget = false

  const [goalRows, saved] = await Promise.all([fetchMonthlyGoalRows(supabase, orgId, months), loadSavedGoals(supabase, orgId)])
  // The sold goal of a whole calendar quarter is the one Reports -> Forecast shows; a month with none of its own uses the older number.
  const standing = goalDollars(saved.month)
  const quarter = periodSpan('quarter', startDate)
  const quarterGoal = quarter.start === startDate && quarter.end === endDate
    ? goalFor('quarter', months, new Map(goalRows.flatMap((g) => { const v = goalDollars(g.revenue_target); return v === null ? [] : [[String(g.month).slice(0, 7), v] as const] })), saved)?.dollars ?? null
    : null

  const goalByMonth = new Map<string, (typeof goalRows)[number]>()
  for (const row of goalRows || []) goalByMonth.set(String(row.month).slice(0, 7), row)

  for (const month of months) {
    const goal = goalByMonth.get(month)
    if (!goal) monthsMissingGoal.push(month)
    if (!goal && standing === null) continue

    const monthStartDate = `${month}-01`
    const monthEndDate = getEasternMonthEndDate(month)
    const daysInMonth = countInclusiveDays(monthStartDate, monthEndDate)
    const overlapStart = monthStartDate > startDate ? monthStartDate : startDate
    const overlapEnd = monthEndDate < endDate ? monthEndDate : endDate
    const overlapDays = countInclusiveDays(overlapStart, overlapEnd)
    if (overlapDays <= 0 || daysInMonth <= 0) continue

    const factor = overlapDays / daysInMonth
    if (factor < 1) prorated = true

    for (const [key, target] of [
      ['doors', goal?.doors_target],
      ['sets', goal?.sets_target],
      ['sits', goal?.sits_target],
      ['sales', goal?.sales_target],
      ['revenueSigned', goalDollars(goal?.revenue_target ?? null) ?? standing],
    ] as const) {
      if (target == null) continue
      anyTarget = true
      totals[key] += Number(target) * factor
    }
  }

  if (quarterGoal !== null) { totals.revenueSigned = quarterGoal; anyTarget = true }
  const goals: ForecastGoals = anyTarget
    ? {
        doors: totals.doors || null,
        sets: totals.sets || null,
        sits: totals.sits || null,
        sales: totals.sales || null,
        revenueSigned: totals.revenueSigned || null,
      }
    : {}

  return {
    goals,
    coverage: { months, monthsMissingGoal, prorated, olderSoldGoal: goals.revenueSigned != null && (standing !== null || quarterGoal !== null) },
  }
}

export async function buildForecastPayload(
  supabase: SupabaseClient,
  orgId: string,
  params: {
    start: string
    end: string
    compareStart?: string | null
    compareEnd?: string | null
  }
): Promise<{
  forecast: ForecastResult
  compare?: ForecastResult
  deltas?: Record<string, number | null>
}> {
  const { startIso, endIso } = getEasternDateRange(params.start, params.end)
  const asOf = new Date()
  const sitOutcomeIdSet = await loadSitOutcomeSet(supabase, orgId)
  const hasCompare = Boolean(params.compareStart && params.compareEnd)

  const historyStart = new Date(asOf.getTime() - 365 * 86_400_000).toISOString()

  const zone = await loadOrgTimeZone(supabase, orgId)
  // Only the history fetch needs `sitOutcomeIdSet`; the rest are independent.
  const [history, knownFutureRes, primaryGoals, compareGoals, soldRows] = await Promise.all([
    buildForecastHistory(supabase, orgId, historyStart, endIso, sitOutcomeIdSet),
    fetchSupabaseAllPages<{ scheduled_for: string; appointment_type: string | null; status: string | null }>((from, to) =>
      supabase
        .from('scheduled_appointments')
        .select('scheduled_for, appointment_type, status')
        .eq('org_id', orgId)
        .or(INSPECTION_SET_APPOINTMENT_TYPE_OR)
        .gte('scheduled_for', asOf.toISOString())
        .lt('scheduled_for', endIso)
        .order('id')
        .range(from, to)
    ),
    fetchGoalsForRange(supabase, orgId, params.start, params.end),
    hasCompare
      ? fetchGoalsForRange(supabase, orgId, params.compareStart!, params.compareEnd!)
      : Promise.resolve(null),
    loadSoldRows(supabase, orgId, zone, asOf),
  ])
  const sold = { rows: soldRows, start: params.start, end: params.end, today: ymdInZone(asOf, zone) }

  const knownFutureSets = knownFutureRes
    .filter(countsAsInspectionSet)
    .map((r) => r.scheduled_for)

  const rangeA = { start: new Date(startIso), end: new Date(endIso) }

  if (hasCompare && compareGoals) {
    const compareRange = getEasternDateRange(params.compareStart!, params.compareEnd!)
    const compared = computeQuarterCompare({
      rangeA,
      rangeB: { start: new Date(compareRange.startIso), end: new Date(compareRange.endIso) },
      asOf,
      history,
      knownFutureSets,
      primary: primaryGoals,
      compare: compareGoals,
      sold,
    })
    return { forecast: compared.primary, compare: compared.compare, deltas: compared.deltas }
  }

  const forecast = computeForecast({
    rangeStart: rangeA.start,
    rangeEnd: rangeA.end,
    asOf,
    history,
    knownFutureSets,
    goals: primaryGoals.goals,
    goalCoverage: primaryGoals.coverage,
    sold,
  })

  return { forecast }
}
