/** Database side of the lot stage (server only; the rule is lib/lot-stage.ts). ONE reader for the Development board and the lot job page. Company-scoped through orgDb. */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { BoardCrew } from '@/lib/development-board'
import { jobCollections } from '@/lib/job-collection-db'
import { NO_FACTS, type LotFacts, type LotJobFact } from '@/lib/lot-stage'
import { isMissingTable } from '@/lib/supabase/errors'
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
  const cancelled = new Set(jobRows.filter((j) => !!j.cancelled_at || j.status === 'cancelled').map((j) => j.id))
  const liveJobs = jobRows.filter((j) => !cancelled.has(j.id))

  const crewRows = await inChunks<BoardCrew>(propertyIds, (ids) =>
    db.from('work_orders').select('id, job_id, property_id, trade, status, scheduled_date, completed_at, assigned_sub_id, created_at').in('property_id', ids).eq('work_order_type', 'install').not('trade', 'is', null).neq('status', 'cancelled')
  )
  // A crew row whose job was read through the crew (not through the lot) still has to be checked for cancellation.
  const known = new Set(jobRows.map((j) => j.id))
  const extraIds = Array.from(new Set(crewRows.map((c) => c.job_id).filter((j): j is string => !!j && !known.has(j))))
  const extra = await inChunks<JobRow>(extraIds, (ids) => db.from('production_jobs').select('id, property_id, status, cancelled_at, scheduled_date, started_at, completed_at, created_at').in('id', ids))
  for (const j of extra) if (j.cancelled_at || j.status === 'cancelled') cancelled.add(j.id)
  const crews = crewRows.filter((c) => !c.job_id || !cancelled.has(c.job_id))

  const jobIds = liveJobs.map((j) => j.id)
  const invoices = await inChunks<{ job_id: string; status: string; total_cents: number | null }>(jobIds, (ids) => db.from('job_invoices').select('job_id, status, total_cents').in('job_id', ids))
  const issued = new Map<string, { n: number; cents: number }>()
  for (const i of invoices) {
    if (i.status === 'draft' || i.status === 'void') continue
    const cur = issued.get(i.job_id) ?? { n: 0, cents: 0 }
    issued.set(i.job_id, { n: cur.n + 1, cents: cur.cents + (i.total_cents ?? 0) })
  }
  const collections = await jobCollections(admin, orgId, jobIds)

  // Mowing until sold: an active plan, or a booked service visit, at the lot. (Any recurring work type: no list of names.)
  const mowing = new Set<string>()
  const plans = await readOptional<{ property_id: string }>(propertyIds, (ids) => db.from('service_plans').select('property_id').in('property_id', ids).eq('status', 'active'))
  for (const p of plans) mowing.add(p.property_id)
  const visits = await readOptional<{ property_id: string }>(propertyIds, (ids) => db.from('work_orders').select('property_id').in('property_id', ids).eq('work_order_type', 'service_visit').eq('status', 'scheduled').gte('scheduled_date', today))
  for (const v of visits) if (v.property_id) mowing.add(v.property_id)

  for (const id of propertyIds) out.set(id, { ...NO_FACTS, jobs: [], crews: [], mowing: mowing.has(id) })
  for (const j of liveJobs) {
    if (!j.property_id) continue
    const inv = issued.get(j.id)
    const fact: LotJobFact = {
      id: j.id,
      status: j.status,
      scheduled_date: j.scheduled_date,
      started_at: j.started_at,
      completed_at: j.completed_at,
      created_at: j.created_at,
      invoiced: !!inv,
      paid: collections.get(j.id)?.paidInFull === true,
      invoicedCents: opts.withMoney ? inv?.cents ?? 0 : null,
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
