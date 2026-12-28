/**
 * Where a job stands and whose lot it is, worked out in code for the Jobs report (rpt_jobs has none of it). Server only.
 *  - `stage` = the Jobs board's own group (lib/ops-groups.ts jobGroup), so "Scheduled" counts the same jobs on both: a sold job that
 *    already has an install date is Scheduled; a paused job sits in the stage it goes back to.
 *  - `development` / `lot` = the job's property; `is_builder` = the customer is a builder account (lib/builder-accounts.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadBuilderAccountIds } from '@/lib/builder-accounts'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { CANCELLED_JOB_STATUS, JOB_STATUS_CONFIG } from '@/lib/job-status'
import { loadLotsByProperty } from '@/lib/lot-jobs-queue'
import { WORK_GROUPS, jobGroup } from '@/lib/ops-groups'
import { isMissingColumn } from '@/lib/supabase/errors'
import { selectIn } from '@/lib/supabase-fetch-all-pages'

type Row = Record<string, unknown>
type JobRow = { id: string; customer_id?: string | null; property_id?: string | null; started_at?: string | null }

export const JOB_PLACE_COLUMNS = ['stage', 'development', 'lot', 'is_builder'] as const
/** The view columns `stage` is made from. */
export const JOB_PLACE_SOURCE = ['status', 'sale_amount', 'scheduled_date', 'materials_status'] as const

const readJobs = (admin: SupabaseClient, orgId: string, ids: string[], columns: string) =>
  selectIn<JobRow>(ids, (chunk) => admin.from('production_jobs').select(columns).eq('org_id', orgId).in('id', chunk) as never)

export async function applyJobPlace(admin: SupabaseClient, orgId: string, rows: Row[], wanted: ReadonlySet<string>): Promise<void> {
  if (rows.length === 0) return
  if (wanted.has('stage')) {
    const ids = (f: (r: Row) => boolean) => rows.filter(f).map((r) => String(r.job_id))
    const paused = ids((r) => r.status === 'on_hold')
    // Finished with no price: hourly work still waits for payment, a builder's lot has nothing to collect.
    const unpriced = ids((r) => r.status === 'complete' && !(Number(r.sale_amount) > 0))
    const [started, facts] = await Promise.all([
      paused.length ? readJobs(admin, orgId, paused, 'id, started_at') : [],
      unpriced.length ? loadJobInvoiceFacts(admin, unpriced) : new Map(),
    ])
    const startedAt = new Map(started.map((j) => [j.id, j.started_at ?? null]))
    for (const r of rows) {
      const id = String(r.job_id)
      const group = jobGroup({
        status: r.status, scheduled_date: r.scheduled_date ?? null, started_at: startedAt.get(id) ?? null, materials_status: r.materials_status ?? null,
        sale_amount: Number(r.sale_amount) || null, tm_invoiced_cents: collectionInvoiceFields(facts.get(id)).timeAndMaterialsInvoicedCents ?? null,
      } as never, true)
      r.stage = group ? WORK_GROUPS.find((g) => g.key === group)!.label : JOB_STATUS_CONFIG[CANCELLED_JOB_STATUS].label
    }
  }
  if (!['development', 'lot', 'is_builder'].some((k) => wanted.has(k))) return
  const ids = rows.map((r) => String(r.job_id))
  const [jobs, builders] = await Promise.all([
    readJobs(admin, orgId, ids, 'id, customer_id, property_id').catch((e) => {
      if (isMissingColumn(e, 'property_id')) return readJobs(admin, orgId, ids, 'id, customer_id')
      throw e
    }),
    wanted.has('is_builder') ? loadBuilderAccountIds(admin, orgId) : new Set<string>(),
  ])
  const byId = new Map(jobs.map((j) => [j.id, j]))
  const lots = await loadLotsByProperty(admin, orgId, jobs.map((j) => j.property_id ?? '').filter(Boolean))
  if (!lots) throw new Error('Could not read the lots')
  for (const r of rows) {
    const job = byId.get(String(r.job_id))
    const lot = job?.property_id ? lots.get(job.property_id) : undefined
    r.development = lot?.community ?? null
    r.lot = lot?.lot ?? null
    r.is_builder = !!job?.customer_id && builders.has(job.customer_id)
  }
}
