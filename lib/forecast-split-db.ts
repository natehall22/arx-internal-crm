/**
 * What "Where it comes from" on Reports -> Forecast needs beyond the reads the page already made (server only): the customers of the
 * sales, and, for a company that is not a roofer, which jobs are on a builder's lot and the work added to them. One read of each.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isBuilderCustomer } from '@/lib/builder-customer'
import { effectiveCategory, readCategories } from '@/lib/categories'
import type { ForecastReads } from '@/lib/forecast-rows'
import { splitPeriod, usesTypes, type LotWork, type PeriodSplit, type SplitSale } from '@/lib/forecast-split'
import { soldRowsOf, type SignedRow } from '@/lib/goals-scorecard'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { lotLineTotalCents } from '@/lib/lot-work'
import type { PeriodKey } from '@/lib/revenue-goal'
import type { ServicePlan } from '@/lib/service-plans'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { ymdInZone } from '@/lib/timezone'

export type ForecastSplit = {
  periods: Record<PeriodKey, PeriodSplit>
  /** The company's own active types, for the words of an empty page. null = types are not used here. */
  typeNames: string[] | null
  /** Something is sold this year and no customer behind it has a type. */
  noTypes: boolean
}

export async function loadForecastSplit(admin: SupabaseClient, orgId: string, p: {
  reads: ForecastReads
  /** The page's own sales (the two years its likely finish reads), so the parts add up to its total. */
  signed: SignedRow[]
  settings: unknown
  zone: string
  today: string
  spans: Record<PeriodKey, { start: string; end: string }>
  /** A roofer's page stays as it was, unless it uses types. */
  roofing: boolean
  /** Builders are customers of the new-build type in a company with property tools (`isBuilderCustomer`). */
  projectTools: boolean
  plans: Promise<readonly ServicePlan[]>
}): Promise<ForecastSplit> {
  const db = orgDb(admin, orgId)
  const [deals, jobs, dealOfProject, allSales, plans] = await Promise.all([p.reads.deals, p.reads.jobs, p.reads.dealOfProject, p.reads.sales, p.plans])
  const customerOf = new Map(deals.map((d) => [d.id, d.customer_id]))
  const live = jobs.filter((j) => j.status !== CANCELLED_JOB_STATUS)
  const dealOf = (j: { project_id: string | null }) => (j.project_id ? dealOfProject.get(j.project_id) ?? null : null)
  const ids = <T>(list: (T | null | undefined)[]) => Array.from(new Set(list.filter((x): x is T => !!x)))
  const saleCustomers = p.signed.map((s) => (s.opportunity_id ? customerOf.get(s.opportunity_id) : null))
  const looksAtLots = !p.roofing && p.projectTools
  const onProperty = looksAtLots ? live.filter((j) => j.property_id && j.customer_id) : []
  const yearStart = p.spans.year.start

  type Line = { job_id: string; qty: number | string; unit_price_cents: number | null; line_date: string }
  const [customers, lotRows, lines] = await Promise.all([
    selectIn<{ id: string; category: string | null; import_source: string | null }>(ids([...saleCustomers, ...onProperty.map((j) => j.customer_id)]), (part) => db.from('customers').select('id, category, import_source').in('id', part)),
    !looksAtLots ? [] : selectIn<{ id: string; community: string | null }>(ids(onProperty.map((j) => j.property_id)), (part) => db.from('properties').select('id, community').in('id', part)),
    !looksAtLots ? [] : fetchSupabaseAllPages<Line>((a, b) => db.from('lot_work_lines').select('id, job_id, qty, unit_price_cents, line_date').is('removed_at', null).gte('line_date', yearStart).order('id').range(a, b)).catch((e) => { if (isMissingTable(e)) return [] as Line[]; throw e }),
  ])
  const customer = new Map(customers.map((c) => [c.id, c]))

  // ── The sales, each with its customer and type ──
  const jobType = new Map<string, string>()
  for (const j of live) { const deal = dealOf(j); if (deal && j.category && !jobType.has(deal)) jobType.set(deal, j.category) }
  const days = soldRowsOf(p.signed, p.zone)
  const sales = p.signed.map((s, i): SplitSale => {
    const customerId = (s.opportunity_id ? customerOf.get(s.opportunity_id) : null) ?? null
    return { ...days[i], customerId, category: effectiveCategory(s.opportunity_id ? jobType.get(s.opportunity_id) : null, customerId ? customer.get(customerId)?.category : null).slug }
  })

  // ── Since when each of them is a customer ──
  const day = (iso: string) => ymdInZone(new Date(iso), p.zone)
  const since = new Map<string, string>()
  const earlier = (id: string | null | undefined, on: string | null) => { if (id && on && on < (since.get(id) ?? '9999')) since.set(id, on) }
  if (!p.roofing) {
    allSales.forEach((s) => earlier(s.opportunity_id ? customerOf.get(s.opportunity_id) : null, day(s.customer_signed_at)))
    for (const j of live) earlier(j.customer_id, j.sale_date ?? (j.created_at ? day(j.created_at) : null))
    for (const x of plans) earlier(x.customer_id, x.start_date)
    for (const c of customers) if (c.import_source) since.set(c.id, '0000-01-01')
  }

  // ── Work on builders' lots that no signed sale covers ──
  const lots = new Set(lotRows.filter((r) => r.community?.trim()).map((r) => r.id))
  const signedDeals = new Set(allSales.map((s) => s.opportunity_id))
  const lotJobs = onProperty.filter((j) => lots.has(j.property_id!) && isBuilderCustomer({ category: customer.get(j.customer_id!)?.category, projectTools: p.projectTools }))
  const lotJobIds = new Set(lotJobs.map((j) => j.id))
  const worked = new Set(lines.map((l) => l.job_id))
  const work: LotWork[] = lines.filter((l) => lotJobIds.has(l.job_id) && l.unit_price_cents !== null).map((l) => ({ day: l.line_date.slice(0, 10), jobId: l.job_id, amount: lotLineTotalCents({ qty: Number(l.qty), unitPriceCents: l.unit_price_cents! }) / 100 }))
  const unpriced: { day: string }[] = []
  for (const j of lotJobs) {
    const deal = dealOf(j)
    if (deal && signedDeals.has(deal)) continue // its price is in Sold already
    const on = j.sale_date ?? (j.created_at ? day(j.created_at) : null)
    if (!on) continue
    if (Number(j.sale_amount) > 0) work.push({ day: on, jobId: j.id, amount: Number(j.sale_amount) })
    else if (!worked.has(j.id)) unpriced.push({ day: on })
  }

  const { list, saved } = readCategories(p.settings)
  const byType = usesTypes(sales, saved, p.roofing)
  const of = (k: PeriodKey) => splitPeriod({ sales, span: p.spans[k], today: p.today, categories: list, byType, oneTypeShown: !p.roofing, since: p.roofing ? null : since, lots: looksAtLots ? { work, unpriced } : null })
  const thisYear = sales.filter((s) => s.day >= yearStart)
  return {
    periods: { month: of('month'), quarter: of('quarter'), year: of('year') },
    typeNames: p.roofing && !byType ? null : list.filter((c) => c.active).map((c) => c.label),
    noTypes: !p.roofing && thisYear.length > 0 && thisYear.every((s) => !s.category),
  }
}
