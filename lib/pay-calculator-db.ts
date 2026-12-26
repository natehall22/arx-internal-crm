import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { loadDerivedCommissionRateHistory, resolveDerivedCommissionRatesForSaleDate } from '@/lib/job-derived-commission-lines'
import type { PayCalcPlan, PayCalcSetup } from '@/lib/pay-calculator'
import { loadActiveCompPlanForUser } from '@/lib/payroll-export'
import { resolveHourlyRate } from '@/lib/payroll-hourly-rate'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { loadUserSaleSignedAts } from '@/lib/reporting/period-metrics'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { readTimeTrackingSettings } from '@/lib/time-tracking'
import { ymdInZone } from '@/lib/timezone'
import { loadOrgTimeZone } from '@/lib/org-time-zone'

const RECENT_DAYS = 90
/** Fewer sales than this say nothing about someone's pace. */
const ENOUGH_JOBS = 3
const DAYS_PER_MONTH = 365 / 12

/** Pace and average from one person's own sales, oldest first, over the last 180 days. Pure. */
export function recentFrom(sales: Array<{ day: string; price: number | null }>, today: string): PayCalcSetup['recent'] {
  const since = addDaysYmd(today, -RECENT_DAYS)
  const recent = sales.filter((s) => s.day > since && s.day <= today)
  if (recent.length < ENOUGH_JOBS) return null
  // Someone who only just started is measured from their first sale (at least a month), not over 90 days they were not here for.
  const isNew = !sales.some((s) => s.day <= since)
  const days = isNew ? Math.max(DAYS_PER_MONTH, daysBetweenYmd(recent.map((s) => s.day).sort()[0], today) + 1) : RECENT_DAYS
  const prices = recent.flatMap((s) => (s.price ? [s.price] : []))
  const avg = prices.length >= ENOUGH_JOBS ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length / 100) * 100 : null
  return { jobs: recent.length, perMonth: Math.max(1, Math.round(recent.length / (days / DAYS_PER_MONTH))), avgPrice: avg }
}

/**
 * Everything the pay calculator needs about ONE person: the caller passes the signed-in user, never an id from a request.
 * The plan, override and rates are payroll's own answers for a job sold today (assignment, else the role default; effective dates and
 * plan versions included). Setters and other field roles get no job price and no self-generated rate.
 */
export async function loadPayCalculator(admin: SupabaseClient, person: { id: string; org_id: string; role: string; custom_role_id?: string | null }): Promise<PayCalcSetup> {
  const { id: userId, org_id: orgId, role } = person
  const db = orgDb(admin, orgId)
  const [today, zone, fieldRole] = await Promise.all([orgTodayYmd(admin, orgId), loadOrgTimeZone(admin, orgId), resolveIsFieldRole(admin, person)])
  const side = fieldRole || isSetterLikeRole(role) || role === 'regional_setter_manager' ? 'setter' : 'closer'
  const assignment = await loadActiveCompPlanForUser(admin, userId, orgId, today)
  const row = assignment?.comp_plans as (PayCalcPlan & { hourly_rate?: number | null }) | null | undefined
  if (!assignment || !row) return { plan: null, overridePercentage: null, hourlyRate: null, overtimeAfterHours: 0, selfGenRatePercent: 0, side, recent: null }

  const from = addDaysYmd(today, -2 * RECENT_DAYS)
  const [rates, orgRes, sales] = await Promise.all([
    side === 'closer' ? loadDerivedCommissionRateHistory(admin, orgId).then((h) => resolveDerivedCommissionRatesForSaleDate(h, today)) : null,
    admin.from('orgs').select('time_tracking:settings->timeTracking').eq('id', orgId).maybeSingle(),
    side === 'closer'
      ? db
          .from('production_jobs')
          .select('sale_date, commission_comp_base')
          .eq('salesperson_id', userId)
          .neq('status', 'cancelled')
          .gte('sale_date', from)
          .lte('sale_date', today)
          .limit(1000)
          .then((r: { data: Array<{ sale_date: string; commission_comp_base: number | string | null }> | null; error: unknown }) => {
            if (r.error) throw r.error
            return (r.data ?? []).map((j) => ({ day: j.sale_date.slice(0, 10), price: Number(j.commission_comp_base) || null }))
          })
      : loadUserSaleSignedAts(admin, orgId, userId, { start: new Date(`${from}T00:00:00Z`), end: new Date() }).then((at) =>
          at.filter(Boolean).map((t) => ({ day: ymdInZone(new Date(t), zone), price: null }))
        ),
  ])
  if (orgRes.error) throw orgRes.error

  const num = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v))
  return {
    plan: {
      id: row.id,
      plan_type: row.plan_type || 'percentage',
      base_percentage: num(row.base_percentage),
      flat_amount: num(row.flat_amount),
      flat_rate: num(row.flat_rate),
      unit_rate: num(row.unit_rate),
      unit_type: row.unit_type ?? null,
      tiers: row.tiers ?? null,
      volume_bonuses: row.volume_bonuses ?? null,
      hybrid_components: row.hybrid_components ?? null,
      is_manager_plan: row.is_manager_plan === true,
    },
    overridePercentage: num(assignment.override_percentage),
    hourlyRate: resolveHourlyRate({ hourlyRateOverride: assignment.hourly_rate_override, compPlan: row }),
    overtimeAfterHours: readTimeTrackingSettings((orgRes.data as { time_tracking?: unknown } | null)?.time_tracking).overtimeAfterHours,
    selfGenRatePercent: rates?.selfGenRatePercent ?? 0,
    side,
    recent: recentFrom(sales as Array<{ day: string; price: number | null }>, today),
  }
}
