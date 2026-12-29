/**
 * Which documents the company shows a customer in their portal — ONE writer. Nothing is shared by default. Customer-level
 * documents follow the Customer File's document rule (`editDocuments`); job documents need the job board or owner access
 * (the same people who open the job's Files). Photos have no switch: a customer sees only their own visits' photos
 * (lib/customer-visit-photos.ts). JOB photos are hidden too until staff mark one ("Show to customer", `setPhotoShared`) or switch on a
 * job's crew walk-around set ("Show crew photos to customer", `setJobCrewPhotosShared`) — same people as job documents.
 * A supplier cost file (lib/files/cost-files.ts) can't be shared at all.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { isCostFile } from '@/lib/files/cost-files'
import { maySeeCostFiles, maySeeCustomerCostFiles } from '@/lib/cost-file-access'
import { orgDb } from '@/lib/supabase/org-db'
import { seesCompanyJobBoard, type ThreadViewer } from '@/lib/threads/visibility'

const COST_FILE_NEVER_SHARED = 'A supplier receipt or bill is never shown to a customer.'

export type ShareResult = { ok: true; shared: boolean } | { ok: false; status: 400 | 403 | 404 | 409; error: string }

export async function setSharedWithCustomer(admin: SupabaseClient, viewer: ThreadViewer, profile: Parameters<typeof maySeeCostFiles>[1], id: string, shared: boolean): Promise<ShareResult> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, status: 404, error: 'Not found' }
  const db = orgDb(admin, viewer.orgId)
  const { data } = await db.from('documents').select('id, customer_id, job_id, category, storage_path').eq('id', id).is('deleted_at', null).maybeSingle()
  const row = data as { id: string; customer_id: string | null; job_id: string | null; category: string | null; storage_path: string | null } | null
  if (!row) return { ok: false, status: 404, error: 'Not found' }
  // Someone who may not see job costs is not told a supplier cost file is there.
  if (isCostFile(row) && !(await (row.job_id ? maySeeCostFiles : maySeeCustomerCostFiles)(admin, profile))) return { ok: false, status: 404, error: 'Not found' }
  if (row.customer_id && !row.job_id) {
    const access = await resolveCustomerAccess(admin, viewer, row.customer_id)
    if (!access?.editDocuments) return { ok: false, status: 404, error: 'Not found' }
  } else if (!seesCompanyJobBoard(viewer)) {
    return { ok: false, status: 404, error: 'Not found' }
  }
  // Never shown to a customer, whoever asks (Nathan, 2026-12-29). Turning an old yes off still works.
  if (shared && isCostFile(row)) return { ok: false, status: 409, error: COST_FILE_NEVER_SHARED }
  const { error } = await db.from('documents').update({ shared_with_customer: shared }).eq('id', id)
  if (error) return { ok: false, status: 409, error: 'Sharing turns on once the customer portal update is applied.' }
  return { ok: true, shared }
}

const UUID = /^[0-9a-f-]{36}$/i

/** Show (or stop showing) ONE job photo to the customer. */
export async function setPhotoShared(admin: SupabaseClient, viewer: ThreadViewer, photoId: string, shared: boolean): Promise<ShareResult> {
  if (typeof photoId !== 'string' || !UUID.test(photoId) || !seesCompanyJobBoard(viewer)) return { ok: false, status: 404, error: 'Not found' }
  const db = orgDb(admin, viewer.orgId)
  const { data } = await db.from('photos').select('id, job_id, storage_path').eq('id', photoId).is('deleted_at', null).maybeSingle()
  if (!(data as { job_id?: string | null } | null)?.job_id) return { ok: false, status: 404, error: 'Not found' }
  if (shared && isCostFile(data as { storage_path?: string | null })) return { ok: false, status: 409, error: COST_FILE_NEVER_SHARED }
  const { error } = await db.from('photos').update({ shared_with_customer: shared }).eq('id', photoId)
  if (error) return { ok: false, status: 409, error: 'Sharing turns on once the customer portal update is applied.' }
  return { ok: true, shared }
}

/** One tap per job: the crew's four walk-around photos on this job are (or are not) shown to the customer. */
export async function setJobCrewPhotosShared(admin: SupabaseClient, viewer: ThreadViewer, jobId: string, shared: boolean): Promise<ShareResult> {
  if (typeof jobId !== 'string' || !UUID.test(jobId) || !seesCompanyJobBoard(viewer)) return { ok: false, status: 404, error: 'Not found' }
  const db = orgDb(admin, viewer.orgId)
  const { data } = await db.from('production_jobs').select('id').eq('id', jobId).maybeSingle()
  if (!data) return { ok: false, status: 404, error: 'Not found' }
  const { error } = await db.from('production_jobs').update({ portal_show_crew_photos: shared }).eq('id', jobId)
  if (error) return { ok: false, status: 409, error: 'Sharing turns on once the customer portal update is applied.' }
  return { ok: true, shared }
}

/** Is this job's crew photo set shown to the customer? (false before the migration) */
export async function crewPhotosShared(admin: SupabaseClient, orgId: string, jobId: string): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('portal_show_crew_photos').eq('id', jobId).maybeSingle()
  return !error && (data as { portal_show_crew_photos?: boolean } | null)?.portal_show_crew_photos === true
}
