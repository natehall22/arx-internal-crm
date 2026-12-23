import type { SupabaseClient } from '@supabase/supabase-js'
import { loadBoardDoors } from '@/lib/door-counts'
import { fetchEffectiveSitOpportunitiesInPeriod } from '@/lib/dashboard-sit-metrics'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { EASTERN_TZ } from '@/lib/eastern-datetime'
import { getOrgMonthlyGoal } from '@/lib/goals-scorecard'
import { countOrgInspectionSetsInPeriod } from '@/lib/inspection-set-metrics'
import {
  isMondayEastern,
  resolveMorningUpdateActivityWindow,
  resolveMorningUpdateLastWeekWindow,
  resolveMorningUpdateSentDateLabel,
  resolveMorningUpdateToDateWindows,
  shareOfMonthGoalPct,
} from '@/lib/morning-update-windows'
import { saleKeyOf } from '@/lib/reporting/period-metrics'
import { isChangeOrderSaleRow } from '@/lib/reporting/sale-rows'

const TIMEZONE = EASTERN_TZ
const PAGE_SIZE = 1000

/** Inspection feedback / close outcomes that mean the deal is going through insurance. */
const INSURANCE_INSPECTION_OUTCOME_IDS = new Set(['insurance_follow_up', 'waiting_on_insurance'])

export type MorningUpdateGoalShare = {
  actual: number
  goal: number | null
  shareOfMonthPct: number | null
}

export type MorningUpdateLastWeekVsGoals = {
  rangeLabel: string
  monthGoalLabel: string
  proposalsShown: number | null
  doors: MorningUpdateGoalShare
  sets: MorningUpdateGoalShare
  sales: MorningUpdateGoalShare
  revenue: MorningUpdateGoalShare
}

export type MorningUpdateMetrics = {
  sentDateLabel: string
  activityPeriodKind: 'yesterday' | 'weekend'
  activityPeriodLabel: string
  /** Doors / sets / sales for the activity window (yesterday, or Sat–Sun on Monday). */
  doorsKnockedPeriod: number
  doorsKnockedMonthToDate: number
  inspectionsScheduledPeriod: number
  inspectionsScheduledMonthToDate: number
  doorsKnockedWeekToDate: number
  inspectionsScheduledWeekToDate: number
  proposalsShownPeriod: number | null
  proposalsShownWeekToDate: number | null
  proposalsShownMonthToDate: number | null
  salesPeriod: number
  salesWeekToDate: number
  salesMonthToDate: number
  revenuePeriod: number
  revenueWeekToDate: number
  revenueLastMonth: number
  revenueMonthToDate: number
  revenueYearToDate: number
  insuranceInspectionsLastMonth: number
  insuranceInspectionsPeriod: number
  insuranceInspectionsWeekToDate: number
  insuranceInspectionsMonthToDate: number
  /** Monday only: last week totals vs current month goals. Null Tue–Sat. */
  lastWeekVsGoals: MorningUpdateLastWeekVsGoals | null
}

/**
 * Doors in a window, company-wide: THE board-door rule (lib/door-counts.ts `loadBoardDoors`, KR-94, owner 2026-12-16)
 * — the same doors as the dashboard and the Sisu boards (a pin with coordinates, CSV imports out, a return visit within
 * the company's repeat window folded into the first). Service-role client (canvass_knocks has no member policies).
 */
export async function countDoors(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<number> {
  return (await loadBoardDoors(supabase, orgId, { start: startIso, end: endIso })).length
}

async function countInspectionSets(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<number> {
  return countOrgInspectionSetsInPeriod(supabase, { orgId, startIso, endIso })
}

async function countInsuranceInspectionsInPeriod(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<number> {
  const rows = await fetchEffectiveSitOpportunitiesInPeriod(supabase, {
    orgId,
    startIso,
    endIso,
    sitOutcomeIdSet: INSURANCE_INSPECTION_OUTCOME_IDS,
  })
  return rows.length
}

type SignedContractRow = {
  id: string
  opportunity_id: string | null
  project_cost: number | string | null
  /** `rpt_sales.agreement_type` ('soft_wash' = a door soft wash sale, 'change_order' = a signed change order: dollars only). Optional for rows built by hand. */
  agreement_type?: string | null
}

/** Sales in a window from `rpt_sales`, the ONE definition (signed agreements + door soft wash sales + signed change orders as dollars). */
export async function fetchSignedContractsInPeriod(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<SignedContractRow[]> {
  const rows: SignedContractRow[] = []
  let offset = 0

  while (true) {
    const { data, error } = await supabase
      .from('rpt_sales')
      .select('id:contract_id, opportunity_id, agreement_type, project_cost:amount')
      .eq('org_id', orgId)
      .gte('signed_at', startIso)
      .lt('signed_at', endIso)
      .order('signed_at', { ascending: true })
      .order('contract_id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)

    if (error) throw error
    const page = (data || []) as SignedContractRow[]
    rows.push(...page)
    if (page.length < PAGE_SIZE) break
    offset += PAGE_SIZE
  }

  return rows
}

export function summarizeSignedContracts(rows: SignedContractRow[]): { salesCount: number; revenue: number } {
  const seen = new Set<string>()
  let revenue = 0

  for (const row of rows) {
    // Sold dollars include signed change orders (their signed delta, on the day signed); a change order is never a sale.
    revenue += Number(row.project_cost || 0)
    if (isChangeOrderSaleRow(row)) continue
    // Each sale once (a split deal's two agreements = one sale; a soft wash = its own sale): the boards' key.
    const key = saleKeyOf({ contract_id: row.id, opportunity_id: row.opportunity_id, agreement_type: row.agreement_type }) ?? row.id
    seen.add(key)
  }

  return { salesCount: seen.size, revenue }
}

type GeneratedProposalRow = {
  id: string
  opportunity_id: string | null
}

export function countUniqueGeneratedProposalOpportunities(rows: GeneratedProposalRow[]): number {
  return new Set(rows.map((proposal) => proposal.opportunity_id || proposal.id)).size
}

export async function countGeneratedProposalOpportunitiesInPeriod(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string
): Promise<number> {
  const uniqueOpportunities = new Set<string>()
  let offset = 0

  while (true) {
    const { data, error } = await supabase
      .from('proposals')
      .select('id, opportunity_id')
      .eq('org_id', orgId)
      .not('pdf_generated_at', 'is', null)
      .gte('pdf_generated_at', startIso)
      .lt('pdf_generated_at', endIso)
      .order('pdf_generated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)

    if (error) throw error
    const page = (data || []) as GeneratedProposalRow[]
    for (const proposal of page) uniqueOpportunities.add(proposal.opportunity_id || proposal.id)
    if (page.length < PAGE_SIZE) break
    offset += PAGE_SIZE
  }

  return uniqueOpportunities.size
}

async function safelyCountGeneratedProposalOpportunities(
  supabase: SupabaseClient,
  orgId: string,
  startIso: string,
  endIso: string,
  label: string
): Promise<number | null> {
  try {
    return await countGeneratedProposalOpportunitiesInPeriod(supabase, orgId, startIso, endIso)
  } catch (error) {
    console.error(`fetchMorningUpdateMetrics: ${label} proposal count failed`, error)
    return null
  }
}

function goalShare(actual: number, goal: number | null | undefined): MorningUpdateGoalShare {
  const normalized = goal == null ? null : Number(goal)
  return {
    actual,
    goal: normalized,
    shareOfMonthPct: shareOfMonthGoalPct(actual, normalized),
  }
}

export async function fetchMorningUpdateMetrics(
  supabase: SupabaseClient,
  orgId: string,
  now: Date = new Date()
): Promise<MorningUpdateMetrics> {
  const activity = resolveMorningUpdateActivityWindow(now)
  const monday = isMondayEastern(now)
  const lastWeek = monday ? resolveMorningUpdateLastWeekWindow(now) : null
  const { weekToDate, monthToDate } = resolveMorningUpdateToDateWindows(now)

  const lastMonth = getDateRangeForTimeFrame('last_month', TIMEZONE)
  const yearToDate = getDateRangeForTimeFrame('year', TIMEZONE)

  const activityStart = activity.start.toISOString()
  const activityEnd = activity.end.toISOString()

  const [
    doorsKnockedPeriod,
    doorsKnockedMonthToDate,
    doorsKnockedWeekToDate,
    inspectionsScheduledPeriod,
    inspectionsScheduledMonthToDate,
    inspectionsScheduledWeekToDate,
    periodContracts,
    weekContracts,
    monthContracts,
    lastMonthContracts,
    yearContracts,
    insuranceInspectionsLastMonth,
    insuranceInspectionsPeriod,
    insuranceInspectionsWeekToDate,
    insuranceInspectionsMonthToDate,
    proposalsShownPeriod,
    proposalsShownWeekToDate,
    proposalsShownMonthToDate,
    lastWeekDoors,
    lastWeekSets,
    lastWeekContracts,
    lastWeekProposalsShown,
    monthGoal,
  ] = await Promise.all([
    countDoors(supabase, orgId, activityStart, activityEnd),
    countDoors(supabase, orgId, monthToDate.start.toISOString(), monthToDate.end.toISOString()),
    countDoors(supabase, orgId, weekToDate.start.toISOString(), weekToDate.end.toISOString()),
    countInspectionSets(supabase, orgId, activityStart, activityEnd),
    countInspectionSets(
      supabase,
      orgId,
      monthToDate.start.toISOString(),
      monthToDate.end.toISOString()
    ),
    countInspectionSets(
      supabase,
      orgId,
      weekToDate.start.toISOString(),
      weekToDate.end.toISOString()
    ),
    fetchSignedContractsInPeriod(supabase, orgId, activityStart, activityEnd),
    fetchSignedContractsInPeriod(
      supabase,
      orgId,
      weekToDate.start.toISOString(),
      weekToDate.end.toISOString()
    ),
    fetchSignedContractsInPeriod(
      supabase,
      orgId,
      monthToDate.start.toISOString(),
      monthToDate.end.toISOString()
    ),
    fetchSignedContractsInPeriod(
      supabase,
      orgId,
      lastMonth.start.toISOString(),
      lastMonth.end.toISOString()
    ),
    fetchSignedContractsInPeriod(
      supabase,
      orgId,
      yearToDate.start.toISOString(),
      yearToDate.end.toISOString()
    ),
    countInsuranceInspectionsInPeriod(
      supabase,
      orgId,
      lastMonth.start.toISOString(),
      lastMonth.end.toISOString()
    ),
    countInsuranceInspectionsInPeriod(supabase, orgId, activityStart, activityEnd),
    countInsuranceInspectionsInPeriod(
      supabase,
      orgId,
      weekToDate.start.toISOString(),
      weekToDate.end.toISOString()
    ),
    countInsuranceInspectionsInPeriod(
      supabase,
      orgId,
      monthToDate.start.toISOString(),
      monthToDate.end.toISOString()
    ),
    safelyCountGeneratedProposalOpportunities(
      supabase,
      orgId,
      activityStart,
      activityEnd,
      'activity-period'
    ),
    safelyCountGeneratedProposalOpportunities(
      supabase,
      orgId,
      weekToDate.start.toISOString(),
      weekToDate.end.toISOString(),
      'week-to-date'
    ),
    safelyCountGeneratedProposalOpportunities(
      supabase,
      orgId,
      monthToDate.start.toISOString(),
      monthToDate.end.toISOString(),
      'month-to-date'
    ),
    lastWeek
      ? countDoors(supabase, orgId, lastWeek.start.toISOString(), lastWeek.end.toISOString())
      : Promise.resolve(0),
    lastWeek
      ? countInspectionSets(supabase, orgId, lastWeek.start.toISOString(), lastWeek.end.toISOString())
      : Promise.resolve(0),
    lastWeek
      ? fetchSignedContractsInPeriod(
          supabase,
          orgId,
          lastWeek.start.toISOString(),
          lastWeek.end.toISOString()
        )
      : Promise.resolve([] as SignedContractRow[]),
    lastWeek
      ? safelyCountGeneratedProposalOpportunities(
          supabase,
          orgId,
          lastWeek.start.toISOString(),
          lastWeek.end.toISOString(),
          'last-week'
        )
      : Promise.resolve(null),
    monday
      ? getOrgMonthlyGoal(
          supabase,
          orgId,
          now.toLocaleDateString('en-CA', { timeZone: TIMEZONE }).slice(0, 7)
        // The core morning email must still send if the goals lookup fails — degrade to
        // "no goal" rather than let an unrelated goals-feature error kill the whole send.
        ).catch(() => null)
      : Promise.resolve(null),
  ])

  const periodSales = summarizeSignedContracts(periodContracts)
  const weekSales = summarizeSignedContracts(weekContracts)
  const monthSales = summarizeSignedContracts(monthContracts)
  const lastMonthRevenue = summarizeSignedContracts(lastMonthContracts).revenue
  const yearRevenue = summarizeSignedContracts(yearContracts).revenue
  const lastWeekSales = summarizeSignedContracts(lastWeekContracts)

  let lastWeekVsGoals: MorningUpdateLastWeekVsGoals | null = null
  if (monday && lastWeek) {
    lastWeekVsGoals = {
      rangeLabel: lastWeek.rangeLabel,
      monthGoalLabel: lastWeek.monthGoalLabel,
      proposalsShown: lastWeekProposalsShown,
      doors: goalShare(lastWeekDoors, monthGoal?.doors_target),
      sets: goalShare(lastWeekSets, monthGoal?.sets_target),
      sales: goalShare(lastWeekSales.salesCount, monthGoal?.sales_target),
      revenue: goalShare(
        lastWeekSales.revenue,
        monthGoal?.revenue_target != null ? Number(monthGoal.revenue_target) : null
      ),
    }
  }

  return {
    sentDateLabel: resolveMorningUpdateSentDateLabel(now),
    activityPeriodKind: activity.kind,
    activityPeriodLabel: activity.periodLabel,
    doorsKnockedPeriod,
    doorsKnockedMonthToDate,
    inspectionsScheduledPeriod,
    inspectionsScheduledMonthToDate,
    doorsKnockedWeekToDate,
    inspectionsScheduledWeekToDate,
    proposalsShownPeriod,
    proposalsShownWeekToDate,
    proposalsShownMonthToDate,
    salesPeriod: periodSales.salesCount,
    salesWeekToDate: weekSales.salesCount,
    salesMonthToDate: monthSales.salesCount,
    revenuePeriod: periodSales.revenue,
    revenueWeekToDate: weekSales.revenue,
    revenueLastMonth: lastMonthRevenue,
    revenueMonthToDate: monthSales.revenue,
    revenueYearToDate: yearRevenue,
    insuranceInspectionsLastMonth,
    insuranceInspectionsPeriod,
    insuranceInspectionsWeekToDate,
    insuranceInspectionsMonthToDate,
    lastWeekVsGoals,
  }
}
