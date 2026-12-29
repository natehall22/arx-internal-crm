/**
 * Reads what the printed draw request shows (rules: lib/funding/draw-request.ts). The caller comes through `fundingAccess`.
 *
 * Photos, inspections, waivers and unsigned change orders are proof next to the money: one that cannot be read is said on the page and
 * never stops it. The money itself (plan, invoices, change orders) throws. A list whose database update has not run yet is simply empty.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isCostFile } from '@/lib/files/cost-files'
import { currentVersions } from '@/lib/files/replace-version'
import { currentContractTotal } from '@/lib/job-commission-base'
import type { PermitInspection } from '@/lib/job-permits'
import { loadJobPermits } from '@/lib/job-permits-db'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'

import { buildDrawRequest, drawPhotoHref, type DrawPhoto, type DrawRequest, type DrawWaiver } from './draw-request'
import { paidByOthersCents } from './invoice-payer'
import { loadFundingPlan, loadSignedChangeOrders, type FundingCtx } from './plan-db'

const PHOTOS_READ = 1000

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

  const invoiceIds = state.view.lines.flatMap((l) => (l.invoice ? [l.invoice.id] : []))
  const [changeOrders, paidByOthers, signed, inspections, waivers, photos, unsignedChangeOrders] = await Promise.all([
    loadSignedChangeOrders(admin, orgId, jobId, job.project_id),
    paidByOthersCents(admin, invoiceIds),
    currentContractTotal(admin, orgId, jobId),
    proof('inspections', () => readInspections(admin, orgId, jobId)),
    proof('waivers', () => readWaivers(admin, orgId, jobId, day)),
    proof('photos', () => readPhotos(admin, orgId, jobId, day)),
    proof('unsigned change orders', async () => {
      const q = db.from('job_change_orders').select('co_number').eq('status', 'pending_customer')
      return rowsOf<{ co_number: string }>(await (job.project_id ? q.or(`job_id.eq.${jobId},and(job_id.is.null,project_id.eq.${job.project_id})`) : q.eq('job_id', jobId)).order('created_at')).map((c) => c.co_number)
    }),
  ])
  return buildDrawRequest(state.view, lineId, {
    client: customer?.name ?? '', address: job.address_text ?? '', jobNumber: job.job_number, permitNumber: job.permit_number?.trim() || null,
    changeOrders, paidByOthers, signedCents: signed.ok ? Math.round(signed.total * 100) : null, inspections, waivers, photos, unsignedChangeOrders,
  })
}

/** The job's pictures, newest first, through the job's own photo route (it knows where the file is and who may open it). */
async function readPhotos(admin: SupabaseClient, orgId: string, jobId: string, day: (iso: string) => string): Promise<DrawPhoto[]> {
  const rows = rowsOf<{ id: string; storage_path: string | null; caption: string | null; created_at: string }>(
    // No saved file type = an older photo: shown, as the insurance package does.
    await orgDb(admin, orgId).from('photos').select('id, storage_path, caption, created_at').eq('job_id', jobId).is('deleted_at', null).or('mime_type.is.null,mime_type.like.image/%').order('created_at', { ascending: false }).limit(PHOTOS_READ),
  )
  // A supplier's receipt is never sent to the bank.
  return rows.filter((p) => p.storage_path && !isCostFile(p)).map((p) => ({ id: p.id, href: drawPhotoHref(jobId, p.id), caption: p.caption?.trim() || null, on: day(p.created_at) }))
}

/** The city's inspections from the permit list, without the permits taken off it. Before its database update there are none. */
async function readInspections(admin: SupabaseClient, orgId: string, jobId: string): Promise<Array<{ permit: string; list: PermitInspection[] }>> {
  const permits = ((await loadJobPermits(admin, { orgId, jobId, canSeeMoney: false })) ?? []).filter((p) => !p.removed)
  return permits.map((p) => ({ permit: [p.type, p.number].filter(Boolean).join(' '), list: p.inspections }))
}

const isLienWaiver = (name: string | null) => !!name && /lien/i.test(name) && /waiver/i.test(name)

/** Lien waivers on the job: signing forms, files named a lien waiver, and the file marked as the waiver on a vendor bill. */
async function readWaivers(admin: SupabaseClient, orgId: string, jobId: string, day: (iso: string) => string): Promise<DrawWaiver[]> {
  const db = orgDb(admin, orgId)
  const [formsRes, billsRes] = await Promise.all([
    db.from('signature_requests').select('id, title, status, completed_at').eq('job_id', jobId).ilike('title', '%lien%').in('status', ['pending', 'completed']).order('created_at'),
    db.from('purchase_order_bills').select('waiver_document_id').eq('job_id', jobId).eq('status', 'active').not('waiver_document_id', 'is', null),
  ])
  const forms = (isMissingTable(formsRes.error) ? [] : rowsOf<{ id: string; title: string; status: string; completed_at: string | null }>(formsRes)).filter((f) => isLienWaiver(f.title))
  const signers = forms.length === 0 ? [] : rowsOf<{ request_id: string; name: string; is_company: boolean }>(await db.from('signature_request_signers').select('request_id, name, is_company').in('request_id', forms.map((f) => f.id)).order('order_index'))
  const by = (id: string) => signers.filter((s) => s.request_id === id && !s.is_company).map((s) => s.name).join(', ') || null
  // The mark stays on the file it was put on; a file replaced since counts as its newest version.
  const marks = isMissingColumn(billsRes.error, 'waiver_document_id') || isMissingTable(billsRes.error) ? [] : rowsOf<{ waiver_document_id: string }>(billsRes).map((b) => b.waiver_document_id)
  const marked = Array.from(new Set(Array.from((await currentVersions(admin, orgId, marks)).values())))
  const docs = rowsOf<{ id: string; title: string | null; filename: string; created_at: string; category: string | null; storage_path: string }>(
    await db.from('documents').select('id, title, filename, created_at, category, storage_path').eq('job_id', jobId).eq('status', 'active').is('deleted_at', null)
      .or(['title.ilike.%waiver%', 'filename.ilike.%waiver%', ...(marked.length ? [`id.in.(${marked.join(',')})`] : [])].join(',')).order('created_at'),
  // A supplier's bill is not proof for the bank, unless somebody marked it as the waiver.
  ).filter((d) => marked.includes(d.id) || (!isCostFile(d) && (isLienWaiver(d.title) || isLienWaiver(d.filename))))
  return [
    ...forms.map((f): DrawWaiver => ({ id: f.id, title: f.title, by: by(f.id), on: f.completed_at ? day(f.completed_at) : null, state: f.status === 'completed' ? 'signed' : 'waiting' })),
    ...docs.map((d): DrawWaiver => ({ id: d.id, title: d.title?.trim() || d.filename, by: null, on: day(d.created_at), state: 'check' })),
  ]
}
