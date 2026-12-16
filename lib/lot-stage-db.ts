/** Database side of the lot stage (server only; the rule is lib/lot-stage.ts). ONE reader for the Development board and the lot job page. Company-scoped through orgDb. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { jobIsCancelled, type BoardCrew } from '@/lib/development-board'
import { jobCollections } from '@/lib/job-collection-db'
import { loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { NO_FACTS, type LotFacts, type LotJobFact } from '@/lib/lot-stage'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const CHUNK = 100

async function inChunks<T>(ids: string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await read(ids.slice(i, i + CHUNK))
    if (error) throw error
    out.push(...((data ?? []) as T[]))
  }
  return out
}

type JobRow = { id: string; property_id: string | null; status: string | null; cancelled_at: string | null; scheduled_date: string | null; started_at: string | null; completed_at: string | null; created_at: string | null }

/** `today` = the company's calendar day (YYYY-MM-DD): a booked visit counts as mowing from today on. `withMoney` also reads the invoiced dollars. */
export async function loadLotFacts(admin: SupabaseClient, orgId: string, propertyIds: string[], today: string, opts: { withMoney?: boolean } = {}): Promise<Map<string, LotFacts>> {
  const out = new Map<string, LotFacts>()
  if (propertyIds.length === 0) return out
  const db = orgDb(admin, orgId)

  // Any job on the lot counts (a job with no crew rows yet too): read by property_id, not through the crews.
  const jobRows = await inChunks<JobRow>(propertyIds, (ids) => db.from('production_jobs').select('id, property_id, status, cancelled_at, scheduled_date, started_at, completed_at, created_at').in('property_id', ids))
  const cancelled = new Set(jobRows.filter((j) => jobIsCancelled(j)).map((j) => j.id))
  const liveJobs = jobRows.filter((j) => !cancelled.has(j.id))

  const crewRows = await inChunks<BoardCrew>(propertyIds, (ids) =>
    db.from('work_orders').select('id, job_id, property_id, trade, status, scheduled_date, completed_at, assigned_sub_id, install_days, created_at').in('property_id', ids).eq('work_order_type', 'install').not('trade', 'is', null).neq('status', 'cancelled')
  )
  // A crew row whose job was read through the crew (not through the lot) still has to be checked for cancellation.
  const known = new Set(jobRows.map((j) => j.id))
  const extraIds = Array.from(new Set(crewRows.map((c) => c.job_id).filter((j): j is string => !!j && !known.has(j))))
  const extra = await inChunks<JobRow>(extraIds, (ids) => db.from('production_jobs').select('id, property_id, status, cancelled_at, scheduled_date, started_at, completed_at, created_at').in('id', ids))
  for (const j of extra) if (jobIsCancelled(j)) cancelled.add(j.id)
  const crews = crewRows.filter((c) => !c.job_id || !cancelled.has(c.job_id))

  const jobIds = liveJobs.map((j) => j.id)
  // Issued invoices through the one invoice-facts reader (drafts and void are not billed).
  const invoiceFacts = await loadJobInvoiceFacts(admin, jobIds)
  const collections = await jobCollections(admin, orgId, jobIds)

  // Mowing until sold: a RECURRING plan on the lot (active, or only paused for the winter; a plan past its end_date is ended even before the
  // nightly job flips its status). One-off visits are plans with `one_off` and never count. No list of work-type names.
  type PlanRow = { id: string; property_id: string; status: string; end_date: string | null; one_off?: boolean | null }
  const planCols = (one: boolean) => `id, property_id, status, end_date${one ? ', one_off' : ''}`
  const readPlans = async (one: boolean) => readOptional<PlanRow>(propertyIds, (ids) => db.from('service_plans').select(planCols(one)).in('property_id', ids).in('status', ['active', 'paused']))
  let plans: PlanRow[]
  try {
    plans = await readPlans(true)
  } catch (e) {
    if (!isMissingColumn(e as { code?: string; message?: string }, 'one_off')) throw e
    plans = await readPlans(false) // before the one-off migration every plan is recurring
  }
  const recurring = plans.filter((p) => p.one_off !== true && (!p.end_date || p.end_date >= today))
  const mowing = new Set(recurring.map((p) => p.property_id))
  // Today's visits of those plans (the route), by crew: one small read per 100 plans, for today only.
  const visitsToday = new Map<string, Array<{ id: string; assigned_sub_id: string | null }>>()
  const planProperty = new Map(recurring.map((p) => [p.id, p.property_id]))
  const visits = await readOptional<{ id: string; service_plan_id: string; assigned_sub_id: string | null }>(Array.from(planProperty.keys()), (ids) =>
    db.from('work_orders').select('id, service_plan_id, assigned_sub_id').in('service_plan_id', ids).eq('work_order_type', 'service_visit').eq('status', 'scheduled').eq('scheduled_date', today)
  )
  for (const v of visits) {
    const prop = planProperty.get(v.service_plan_id)
    if (prop) visitsToday.set(prop, [...(visitsToday.get(prop) ?? []), { id: v.id, assigned_sub_id: v.assigned_sub_id }])
  }

  for (const id of propertyIds) out.set(id, { ...NO_FACTS, jobs: [], crews: [], mowing: mowing.has(id), mowingToday: visitsToday.get(id) ?? [] })
  for (const j of liveJobs) {
    if (!j.property_id) continue
    const inv = invoiceFacts.get(j.id)
    const fact: LotJobFact = {
      id: j.id,
      status: j.status,
      scheduled_date: j.scheduled_date,
      started_at: j.started_at,
      completed_at: j.completed_at,
      created_at: j.created_at,
      invoiced: (inv?.issuedTotalCents ?? 0) > 0,
      paid: collections.get(j.id)?.paidInFull === true,
      invoicedCents: opts.withMoney ? inv?.issuedTotalCents ?? 0 : null,
    }
    out.get(j.property_id)?.jobs.push(fact)
  }
  for (const c of crews) if (c.property_id) out.get(c.property_id)?.crews.push(c)
  return out
}

/** A table that may not exist yet (service plans before their migration) reads as empty, never as an error. */
async function readOptional<T>(ids: string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  try {
    return await inChunks<T>(ids, read)
  } catch (e) {
    if (isMissingTable(e as { code?: string; message?: string })) return []
    throw e
  }
}
