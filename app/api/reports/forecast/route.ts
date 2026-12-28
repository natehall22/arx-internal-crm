import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { categoryScopeOf, recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { canAccessReportsFromPermissionNames } from '@/lib/permissions'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { canSeeFinancials, hasFinancials } from '@/lib/financials-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { orgDb } from '@/lib/supabase/org-db'
import { addDaysYmd } from '@/lib/service-plans'
import {
  DEAL_STEPS,
  DEAL_STEP_LABEL,
  INSURANCE_ALL_KEY,
  INSURANCE_STAGE_PROBABILITY,
  FORECAST_PERIODS,
  dealRowKey,
  dealStepMoney,
  insuranceRowKey,
  insuranceStageLabel,
  insuranceStageMoney,
  loadForecastRows,
  type DealStep,
  type ForecastBucket,
  type ForecastPeriod,
  type ForecastRows,
} from '@/lib/forecast-rows'

export const dynamic = 'force-dynamic'

const STEP_PROBABILITY_PERCENT: Record<DealStep, number> = { signed: 95, contract_sent: 65, ran_pending: 35, scheduled: 20 }

function dealPipeline(rows: ForecastRows, bucket: ForecastBucket, avgDealValue: number) {
  return DEAL_STEPS.map((step) => {
    const key = dealRowKey(bucket, step)
    const m = dealStepMoney(step, rows.get(key) ?? { key, jobs: [], deals: [] }, avgDealValue)
    return {
      stage: DEAL_STEP_LABEL[step],
      rowKey: key,
      count: m.count,
      expectedRevenue: m.expectedRevenue,
      probability: STEP_PROBABILITY_PERCENT[step],
      ...(step === 'signed' ? { locked: true } : {}),
    }
  })
}

export async function GET(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    // Company-wide totals: not for a closer (own records only, whatever they were granted) or a person limited to some categories.
    if (!seesEveryRecord(recordScopeOf(profile))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const supabase = createServiceClient()
    const reportPermissions = await resolveEffectivePermissionNames(supabase, profile.id, profile)
    if (!canAccessReportsFromPermissionNames(reportPermissions)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // The forecast is revenue and pipeline dollars: reports:financials only.
    if (!hasFinancials(reportPermissions)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const raw = request.nextUrl.searchParams.get('period') || 'quarter'
    const period: ForecastPeriod = (FORECAST_PERIODS as readonly string[]).includes(raw) ? (raw as ForecastPeriod) : 'quarter'

    // Every row's members come from ONE place (lib/forecast-rows.ts); the list a row opens reads the same rows.
    const { rows, bounds, commercialOn, todayYmd } = await loadForecastRows(supabase, profile.org_id, period)
    const db = orgDb(supabase, profile.org_id)

    // ── Avg deal value from last 90 days of closed sales (company calendar days) ───────────────────────────────────
    // Read in pages: one read stops at 1,000 sales, and the count is printed beside the average.
    type Sale = { sale_amount: number | null }
    const recentSales = await fetchSupabaseAllPages<Sale>((from, to) =>
      db
        .from('production_jobs')
        .select('sale_amount')
        .neq('status', CANCELLED_JOB_STATUS)
        .not('sale_amount', 'is', null)
        .gte('sale_date', addDaysYmd(todayYmd, -90))
        .gt('sale_amount', 0)
        .order('id')
        .range(from, to)
    ).catch((e) => { console.error('forecast: recent sales failed', e); return [] as Sale[] })

    const salesWithAmount = recentSales.filter(j => j.sale_amount && j.sale_amount > 0)
    let avgDealValue = 0
    let avgDealBasis = '0 sales'

    if (salesWithAmount.length >= 5) {
      avgDealValue = salesWithAmount.reduce((s, j) => s + (j.sale_amount || 0), 0) / salesWithAmount.length
      avgDealBasis = `${salesWithAmount.length} sales (last 90 days)`
    } else {
      // Fall back to all-time
      const allSales = await fetchSupabaseAllPages<Sale>((from, to) =>
        db.from('production_jobs').select('sale_amount').not('sale_amount', 'is', null).gt('sale_amount', 0).order('id').range(from, to)
      ).catch((e) => { console.error('forecast: all-time sales failed', e); return [] as Sale[] })
      const allWithAmount = allSales.filter(j => j.sale_amount && j.sale_amount > 0)
      if (allWithAmount.length > 0) {
        avgDealValue = allWithAmount.reduce((s, j) => s + (j.sale_amount || 0), 0) / allWithAmount.length
        avgDealBasis = `${allWithAmount.length} sales (all time)`
      }
    }

    // ── Org revenue goal from settings ────────────────────────────────────────────────────────────────────────────
    const { data: org } = await supabase
      .from('orgs')
      .select('settings')
      .eq('id', profile.org_id)
      .single()

    const revenueGoals = org?.settings?.revenue_goals || {}
    const periodGoal: number | null = revenueGoals[period] ?? null

    // ── Retail, insurance, commercial ─────────────────────────────────────────────────────────────────────────────
    const retailPipeline = dealPipeline(rows, 'retail', avgDealValue)
    const retailTotal = retailPipeline.reduce((s, r) => s + r.expectedRevenue, 0)
    const lockedRetail = retailPipeline.filter((r) => r.locked).reduce((s, r) => s + r.expectedRevenue, 0)

    const commercialPipeline = commercialOn ? dealPipeline(rows, 'commercial', avgDealValue) : []
    const commercialTotal = commercialPipeline.reduce((s, r) => s + r.expectedRevenue, 0)
    const commercialLocked = commercialPipeline.filter((r) => r.locked).reduce((s, r) => s + r.expectedRevenue, 0)
    const commercialEmpty = commercialOn && commercialPipeline.every((r) => r.count === 0)

    // Stage progression order
    const insurancePipeline = Object.keys(INSURANCE_STAGE_PROBABILITY)
      .filter((s) => rows.has(insuranceRowKey(s)) && (rows.get(insuranceRowKey(s))!.deals.length + rows.get(insuranceRowKey(s))!.jobs.length) > 0)
      .map((s) => {
        const m = insuranceStageMoney(s, rows.get(insuranceRowKey(s))!, avgDealValue)
        return {
          stage: insuranceStageLabel(s),
          stageKey: s,
          rowKey: insuranceRowKey(s),
          count: m.count,
          expectedRevenue: m.expectedRevenue,
          lockedRevenue: m.lockedRevenue,
          probability: Math.round((INSURANCE_STAGE_PROBABILITY[s] || 0) * 100),
        }
      })

    const insuranceTotal = insurancePipeline.reduce((s, r) => s + r.expectedRevenue, 0)
    const insuranceLocked = insurancePipeline.reduce((s, r) => s + r.lockedRevenue, 0)

    const totalForecast = retailTotal + insuranceTotal + commercialTotal
    const totalLocked = lockedRetail + insuranceLocked + commercialLocked

    return NextResponse.json({
      period,
      periodLabel: bounds.label,
      periodGoal,
      totalForecast: Math.round(totalForecast),
      totalLocked: Math.round(totalLocked),
      retailTotal: Math.round(retailTotal),
      insuranceTotal: Math.round(insuranceTotal),
      commercialTotal: Math.round(commercialTotal),
      retailPipeline,
      insurancePipeline,
      insuranceRowKey: INSURANCE_ALL_KEY,
      commercialOn,
      commercialEmpty,
      commercialPipeline,
      avgDealValue: Math.round(avgDealValue),
      avgDealBasis,
    })
  } catch (error) {
    console.error('[reports/forecast]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH — save revenue goal to org settings
export async function PATCH(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    if (!['admin', 'owner', 'sales_manager', 'regional_manager'].includes(profile.role) || !(await canSeeFinancials(createServiceClient(), profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // The company revenue goal is a company-wide number, like the forecast it feeds: not for a person limited to some categories.
    if (categoryScopeOf(profile).limited) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json()
    const period = body?.period as string
    const goal = body?.goal

    if (!['month', 'quarter', 'year'].includes(period)) {
      return NextResponse.json({ error: 'Invalid period' }, { status: 400 })
    }
    const goalNum = Number(goal)
    if (!Number.isFinite(goalNum) || goalNum < 0) {
      return NextResponse.json({ error: 'Invalid goal' }, { status: 400 })
    }

    const supabase = createServiceClient()

    const { data: org } = await supabase
      .from('orgs')
      .select('settings')
      .eq('id', profile.org_id)
      .single()

    const currentSettings = org?.settings || {}
    const currentGoals = currentSettings.revenue_goals || {}

    const { error: updateError } = await supabase
      .from('orgs')
      .update({
        settings: {
          ...currentSettings,
          revenue_goals: { ...currentGoals, [period]: goalNum },
        },
      })
      .eq('id', profile.org_id)

    if (updateError) {
      console.error('[reports/forecast PATCH]', updateError)
      return NextResponse.json({ error: updateError.message }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('[reports/forecast PATCH]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
