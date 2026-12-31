/**
 * The rows Team Coaching counts from (server only): the trend route and one person's forecast card read them here, so a set, a sit or a
 * sale is counted by one rule on the page. `peopleIds` must be the company's own user ids, already allowed by lib/coaching-access.ts; null = every inspection of the company.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { CoachingAppt, CoachingData, CoachingPerson } from '@/lib/coaching-trend'
import { fetchEffectiveSitOpportunitiesInPeriod } from '@/lib/dashboard-sit-metrics'
import type { ForecastHistory, HistorySit } from '@/lib/goals-forecast'
import { newestChange } from '@/lib/coaching-changes'
import { withLanes } from '@/lib/coaching-access'
import { closeRateHint, matchedCloseRate, type CloseRate } from '@/lib/coaching-rate'
import { fetchSignedContracts, saleOf, sitOf, sitOutcomesOf } from '@/lib/goals-scorecard'
import { chunks } from '@/lib/id-chunks'
import { keepFor } from '@/lib/keep-for'
import { saleKeyOf } from '@/lib/reporting/period-metrics'
import { isChangeOrderSaleRow } from '@/lib/reporting/sale-rows'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

/**
 * Every sit and signed sale of a span, as the rates read them. A sit = the deal's newest answer wherever it was saved, the deal or an update
 * (`fetchEffectiveSitOpportunitiesInPeriod`, the same as `rpt_sits`): the ONE meaning of a sit on this page.
 */
export async function loadSitsAndSales(admin: SupabaseClient, orgId: string, sitOutcomes: Set<string>, fromIso: string, toIso: string): Promise<Pick<ForecastHistory, 'sits' | 'sales'>> {
  const [sits, sales] = await Promise.all([
    fetchEffectiveSitOpportunitiesInPeriod(admin, { orgId, startIso: fromIso, endIso: toIso, sitOutcomeIdSet: sitOutcomes }),
    fetchSignedContracts(admin, orgId, fromIso, toIso),
  ])
  return { sits: sits.map(sitOf), sales: sales.filter((c) => !isChangeOrderSaleRow(c)).map(saleOf) }
}

/**
 * The Dashboard's close rates (its own tile and the Team scoreboard): Team Coaching's rate for these people, null = the company. One read
 * for all of them. A read that fails gives no rate (a dash), never the Dashboard's end.
 */
export async function loadCloseRates(admin: SupabaseClient, orgId: string, now = new Date()): Promise<(people: readonly CoachingPerson[] | null) => CloseRate | null> {
  try {
    // The year's read is kept ten minutes, or until something is saved: the Dashboard is opened far more often than that.
    const read = await keepFor(`close-rates:${orgId}`, 10 * 60_000, async () => {
      const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
      if (error) throw error
      return { now, history: await loadSitsAndSales(admin, orgId, sitOutcomesOf(data?.settings), new Date(now.getTime() - 365 * 86_400_000).toISOString(), now.toISOString()) }
    }, await newestChange(admin, orgId))
    return (people) => matchedCloseRate(people, read.history, read.now)
  } catch (e) {
    console.error('Close rates could not be read:', e instanceof Error ? e.message : e)
    return () => null
  }
}

/** The Dashboard's own close rate tile: the company's for an owner or admin, else this person's, as a setter or a closer by the boards' rule. */
export async function dashboardCloseRate(admin: SupabaseClient, me: { id: string; org_id: string; role: string; custom_role_id?: string | null }, companyWide: boolean, rates: ReturnType<typeof loadCloseRates>): Promise<{ closeRate: number | null; /** null = no such tile: a setter does not close. */ closeRateHint: string | null }> {
  try {
    const [of, people] = await Promise.all([rates, companyWide ? null : withLanes(admin, me.org_id, [{ id: me.id, role: me.role, custom_role_id: me.custom_role_id }])])
    if (people?.[0].setter) return { closeRate: null, closeRateHint: null }
    const close = of(people)
    return { closeRate: close?.rate == null ? null : Math.round(close.rate * 100), closeRateHint: close ? closeRateHint(close, '') : 'Could not be read' }
  } catch (e) {
    // One small number never takes the Dashboard down.
    console.error('Close rate could not be worked out:', e instanceof Error ? e.message : e)
    return { closeRate: null, closeRateHint: 'Could not be read' }
  }
}

/** Everything in the range, past the database's 1,000-row stop, in a fixed order. A read that fails throws: never a 0. `sits` = already read, covering the range. */
export async function loadCoachingData(admin: SupabaseClient, orgId: string, peopleIds: readonly string[] | null, sits: Promise<HistorySit[]>, fromIso: string, toIso: string): Promise<CoachingData> {
  const db = orgDb(admin, orgId)
  const [apptParts, sitRows, saleRows] = await Promise.all([
    Promise.all((peopleIds ? chunks(Array.from(peopleIds)) : [null]).map((part) => {
      const ids = part?.join(',')
      return fetchSupabaseAllPages<CoachingAppt>((from, to) => {
        const all = db.from('scheduled_appointments').select('id, canvasser_user_id, closer_user_id, created_at, appointment_type, status')
        return (ids ? all.or(`canvasser_user_id.in.(${ids}),closer_user_id.in.(${ids})`) : all)
          .gte('created_at', fromIso)
          .lt('created_at', toIso)
          .order('created_at')
          .order('id')
          .range(from, to)
      })
    })),
    sits,
    fetchSupabaseAllPages<Record<string, unknown>>((from, to) =>
      db
        // `rpt_sales`, the ONE definition of a sale (signed agreements + door soft wash sales), credited as the boards credit it.
        .from('rpt_sales')
        .select('contract_id, opportunity_id, agreement_type, signed_at, closer_user_id, setter_user_id')
        .gte('signed_at', fromIso)
        .lt('signed_at', toIso)
        .order('signed_at', { ascending: false })
        .order('contract_id')
        .range(from, to)
    ),
  ])

  // An inspection set by one person for another can come back in two parts: once each.
  const appts = Array.from(new Map(apptParts.flat().map((a) => [a.id, a])).values())
  // Each sale once (a split deal's two agreements = one sale; a door soft wash = its own sale).
  const seen = new Set<string>()
  const sales: CoachingData['sales'] = []
  for (const r of saleRows) {
    const key = saleKeyOf(r)
    if (!key || seen.has(key)) continue
    seen.add(key)
    sales.push({ owner_user_id: (r.closer_user_id as string | null) ?? null, setter_user_id: (r.setter_user_id as string | null) ?? null, at: (r.signed_at as string | null) ?? null })
  }
  return {
    appts,
    sits: sitRows.map((x) => ({ setter_user_id: x.setterId ?? null, owner_user_id: x.closerId ?? null, at: x.at })),
    sales,
  }
}
