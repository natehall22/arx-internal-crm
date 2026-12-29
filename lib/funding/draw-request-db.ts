/**
 * Reads what the printed draw request shows (rules: lib/funding/draw-request.ts). The caller comes through `fundingAccess`.
 *
 * Photos, inspections, waivers and unsigned change orders are proof next to the money: one that cannot be read is said on the page and
 * never stops it. The money itself (plan, invoices, change orders) throws. A list whose database update has not run yet is simply empty.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { filesObjectHref } from '@/lib/files/files-object'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'

import { buildDrawRequest, type DrawInspection, type DrawPhoto, type DrawRequest, type DrawWaiver } from './draw-request'
import { loadFundingPlan, loadSignedChangeOrders, type FundingCtx } from './plan-db'

const PHOTOS_READ = 60

async function proof<T>(what: string, read: () => Promise<T[]>): Promise<T[] | null> {
  try {
    return await read()
  } catch (e) {
    console.error('[draw request]', what, (e as Error).message)
    return null
  }
}

type Res = { data: unknown; error: { message: string; code?: string } | null }
const rowsOf = <T>(r: Res): T[] => {
  if (r.error) throw new Error(r.error.message)
  return (r.data ?? []) as T[]
}

/** null = no such line, or not one a bank or investor is asked for. */
export async function loadDrawRequest(ctx: Pick<FundingCtx, 'admin' | 'orgId' | 'jobId'>, lineId: string): Promise<DrawRequest | null> {
  const { admin, orgId, jobId } = ctx
  const db = orgDb(admin, orgId)
  const [state, jobRes, tz] = await Promise.all([
    loadFundingPlan(ctx),
    db.from('production_jobs').select('job_number, address_text, project_id, permit_number, customer:customers(name)').eq('id', jobId).maybeSingle(),
    loadOrgTimeZone(admin, orgId),
  ])
  if (jobRes.error) throw new Error(`draw request: ${jobRes.error.message}`)
  const job = jobRes.data as { job_number: string | null; address_text: string | null; project_id: string | null; permit_number: string | null; customer: { name: string | null } | Array<{ name: string | null }> | null } | null
  if (!state.ready || !state.view || !job) return null
  const customer = Array.isArray(job.customer) ? job.customer[0] : job.customer
  const day = (iso: string) => ymdInZone(new Date(iso), tz)

  const [changeOrders, inspections, waivers, photos, unsignedChangeOrders] = await Promise.all([
    loadSignedChangeOrders(admin, orgId, jobId, job.project_id),
    proof('inspections', () => readInspections(admin, orgId, jobId)),
    proof('waivers', () => readWaivers(admin, orgId, jobId, day)),
    proof('photos', async () => rowsOf<{ id: string; storage_path: string; caption: string | null; created_at: string }>(
      await db.from('photos').select('id, storage_path, caption, created_at').eq('job_id', jobId).is('deleted_at', null).like('mime_type', 'image/%').order('created_at', { ascending: false }).limit(PHOTOS_READ),
    ).flatMap((p): DrawPhoto[] => { const href = filesObjectHref(p.storage_path); return href ? [{ id: p.id, href, caption: p.caption?.trim() || null, on: day(p.created_at) }] : [] })),
    proof('unsigned change orders', async () => {
      const q = db.from('job_change_orders').select('co_number').eq('status', 'pending_customer')
      return rowsOf<{ co_number: string }>(await (job.project_id ? q.or(`job_id.eq.${jobId},and(job_id.is.null,project_id.eq.${job.project_id})`) : q.eq('job_id', jobId)).order('created_at')).map((c) => c.co_number)
    }),
  ])
  return buildDrawRequest(state.view, lineId, {
    client: customer?.name ?? '', address: job.address_text ?? '', jobNumber: job.job_number, permitNumber: job.permit_number?.trim() || null,
    changeOrders, inspections, waivers, photos, unsignedChangeOrders,
  })
}

/** The city's inspections from the permit list (migration 202612290200). Before it runs there are none. */
async function readInspections(admin: SupabaseClient, orgId: string, jobId: string): Promise<DrawInspection[]> {
  const db = orgDb(admin, orgId)
  const res = await db.from('job_permit_inspections').select('id, permit_id, inspection_type, inspection_date, result').eq('job_id', jobId).is('removed_at', null).order('inspection_date').order('created_at')
  if (isMissingTable(res.error)) return []
  const rows = rowsOf<{ id: string; permit_id: string; inspection_type: string; inspection_date: string; result: DrawInspection['result'] }>(res)
  if (rows.length === 0) return []
  const permits = rowsOf<{ id: string; permit_type: string; permit_number: string | null; voided_at: string | null }>(await db.from('job_permits').select('id, permit_type, permit_number, voided_at').eq('job_id', jobId))
  const of = new Map(permits.filter((p) => !p.voided_at).map((p) => [p.id, [p.permit_type, p.permit_number].filter(Boolean).join(' ')]))
  return rows.filter((r) => of.has(r.permit_id)).map((r) => ({ id: r.id, name: r.inspection_type, permit: of.get(r.permit_id) ?? null, on: r.inspection_date, result: r.result }))
}

/** Lien waivers on the job: forms sent to sign, files named a waiver, and the file marked as the waiver on a vendor bill. */
async function readWaivers(admin: SupabaseClient, orgId: string, jobId: string, day: (iso: string) => string): Promise<DrawWaiver[]> {
  const db = orgDb(admin, orgId)
  const [forms, bills] = await Promise.all([
    db.from('signature_requests').select('id, title, status, completed_at').eq('job_id', jobId).ilike('title', '%waiver%').in('status', ['pending', 'completed']).order('created_at'),
    db.from('purchase_order_bills').select('waiver_document_id').eq('job_id', jobId).eq('status', 'active').not('waiver_document_id', 'is', null),
  ])
  const signedForms = isMissingTable(forms.error) ? [] : rowsOf<{ id: string; title: string; status: string; completed_at: string | null }>(forms)
  const marked = isMissingColumn(bills.error, 'waiver_document_id') || isMissingTable(bills.error) ? [] : rowsOf<{ waiver_document_id: string }>(bills).map((b) => b.waiver_document_id)
  const docs = rowsOf<{ id: string; title: string | null; filename: string; created_at: string }>(
    await db.from('documents').select('id, title, filename, created_at').eq('job_id', jobId).eq('status', 'active').is('deleted_at', null)
      .or(['title.ilike.%waiver%', 'filename.ilike.%waiver%', ...(marked.length ? [`id.in.(${marked.join(',')})`] : [])].join(',')).order('created_at'),
  )
  return [
    ...signedForms.map((f) => ({ id: f.id, title: f.title, on: f.completed_at ? day(f.completed_at) : null, signed: f.status === 'completed' })),
    // The signed copy of a form is also filed as a document of the same name: listed once.
    ...docs.filter((d) => !signedForms.some((f) => f.status === 'completed' && (d.title ?? d.filename).toLowerCase().includes(f.title.toLowerCase()))).map((d) => ({ id: d.id, title: d.title?.trim() || d.filename, on: day(d.created_at), signed: true })),
  ]
}
