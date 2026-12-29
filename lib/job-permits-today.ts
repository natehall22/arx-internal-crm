/**
 * What Today says about permits (lib/data-health.ts puts it in the Needs you list): a failed permit inspection with no re-inspection date, and
 * a permit that expires within 30 days or already has. Days are the company's own. Rules: lib/job-permits.ts. Read-only; a failed read
 * THROWS (it must never look like "nothing to do"), except the table not being there yet, which is "no permits".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { addDaysToDateOnly } from '@/lib/date-only'
import { PERMIT_EXPIRING_DAYS, permitNeeds, toJobPermit, type PermitNeed, type PermitStage } from '@/lib/job-permits'
import { loadOrgFeatures } from '@/lib/org-features'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type Row = Record<string, unknown>

/** Job id → its schedule stages (lib/project-tools), each with the crew's booked day or the planned one. Throws on a failed read. */
export async function loadPermitStages(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Map<string, PermitStage[]>> {
  const db = orgDb(admin, orgId)
  const rows = await selectIn<{ id: string; job_id: string; stage_key: string; name: string; start_date: string; depends_on: string[] | null; done_at: string | null; work_order_id: string | null }>(jobIds, (chunk, from, to) =>
    db.from('job_stages').select('id, job_id, stage_key, name, start_date, depends_on, done_at, work_order_id').in('job_id', chunk).order('sort_order').order('id').range(from, to)
  )
  const orders = await selectIn<{ id: string; scheduled_date: string | null; status: string | null }>(Array.from(new Set(rows.flatMap((r) => r.work_order_id ?? []))), (chunk) => db.from('work_orders').select('id, scheduled_date, status').in('id', chunk))
  const booked = new Map(orders.flatMap((o) => (o.scheduled_date && o.status !== 'cancelled' ? [[o.id, o.scheduled_date] as const] : [])))
  const out = new Map<string, PermitStage[]>()
  for (const r of rows) out.set(r.job_id, [...(out.get(r.job_id) ?? []), { id: r.id, key: r.stage_key, name: r.name, date: booked.get(r.work_order_id ?? '') ?? r.start_date, dependsOn: r.depends_on ?? [], done: !!r.done_at }])
  return out
}

/** Job id → what its permits need. `one` = only this job (the job page's "Is it fixed?"); left out = the whole company, two small reads. */
export async function loadPermitNeeds(admin: SupabaseClient, orgId: string, jobs: ReadonlyArray<{ id: string; status: string }>, now: Date, one?: string): Promise<Map<string, PermitNeed[]>> {
  const out = new Map<string, PermitNeed[]>()
  if (jobs.length === 0) return out
  const db = orgDb(admin, orgId)
  try {
    // One day wider than any time zone needs; the company's own day decides below.
    const soon = addDaysToDateOnly(now.toISOString().slice(0, 10), PERMIT_EXPIRING_DAYS + 1)
    const [failed, expiring] = await Promise.all([
      fetchSupabaseAllPages<{ permit_id: string }>((from, to) => {
        const q = db.from('job_permit_inspections').select('id, permit_id').eq('result', 'failed').is('removed_at', null)
        return (one ? q.eq('job_id', one) : q).order('id').range(from, to)
      }),
      fetchSupabaseAllPages<{ id: string }>((from, to) => {
        const q = db.from('job_permits').select('id').is('voided_at', null).lte('expires_on', soon)
        return (one ? q.eq('job_id', one) : q).order('id').range(from, to)
      }),
    ])
    const ids = Array.from(new Set([...failed.map((f) => f.permit_id), ...expiring.map((p) => p.id)]))
    if (ids.length === 0) return out
    const [permits, inspections, today] = await Promise.all([
      selectIn<Row>(ids, (chunk) => db.from('job_permits').select('id, job_id, permit_type, permit_number, status, pulled_by, expires_on, voided_at').in('id', chunk)),
      selectIn<Row>(ids, (chunk, from, to) => db.from('job_permit_inspections').select('id, permit_id, inspection_type, inspection_date, result, stage_id, reinspection_of, removed_at, created_at').in('permit_id', chunk).order('id').range(from, to)),
      orgTodayYmd(admin, orgId, now),
    ])
    // The schedule is read only when a failed permit inspection points at a stage, and the company still uses project tools.
    const staged = new Set(inspections.filter((i) => i.result === 'failed' && i.stage_id && !i.removed_at).map((i) => i.permit_id))
    const stages = staged.size && (await loadOrgFeatures(admin, orgId)).projectTools
      ? await loadPermitStages(admin, orgId, Array.from(new Set(permits.filter((p) => staged.has(p.id)).map((p) => String(p.job_id)))))
      : new Map<string, PermitStage[]>()
    for (const job of jobs) {
      const own = permits.filter((p) => p.job_id === job.id).map((p) => toJobPermit(p, inspections, new Map(), false, null))
      const needs = own.length ? permitNeeds(own, today, job.status, stages.get(job.id)) : []
      if (needs.length) out.set(job.id, needs)
    }
    return out
  } catch (error) {
    if (isMissingTable(error as { code?: string })) return out
    throw error
  }
}
