/**
 * Permits on a job (server): the ONE reader and writer of job_permits / job_permit_inspections. Rules: lib/job-permits.ts.
 *
 * A permit is written only by two database functions (save_job_permit, tap_job_permit), which hold the job's lock and, in the same
 * transaction, keep production_jobs.permit_required / permit_status / permit_number right (sync_job_permit_fields): the board, catch-up,
 * crew sheet, job packet, trade partner page and reports go on reading those. Callers have checked who may do it (lib/job-permits-route.ts).
 * Before migration 202612290200 the list answers "not ready" and the three buttons write the old fields as they always did.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isCostFile } from '@/lib/files/cost-files'
import { recordJobChanges } from '@/lib/job-changes'
import { addJobCostLine } from '@/lib/job-cost-ledger'
import { parsePermitInspection, parsePermitPatch, permitChanges, permitInspectionChanges, permitInspectionName, permitName, toJobPermit, type JobPermit, type PermitFile } from '@/lib/job-permits'
import { permitUpdate, type PermitAction } from '@/lib/job-status-events'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { isMissingFunctionNamed, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export type PermitCtx = { orgId: string; userId: string; jobId: string; canSeeMoney: boolean; /** Supplier cost files (lib/cost-file-access.ts). Absent = not shown, not attachable. */ seesCostFiles?: boolean }
export type PermitFail = { error: string; status: number }
type Row = Record<string, unknown>
type DbError = { code?: string; message?: string }

export const PERMITS_NOT_READY = 'The permit list needs a database update first. Ask your admin to apply it.'
const MONEY_REFUSED: PermitFail = { error: 'You can’t change fees on this job. Ask the office.', status: 403 }
const NOT_SAVED: PermitFail = { error: 'Could not save. Try again.', status: 500 }

/** What the database functions refuse, in words. Anything else is a real failure. */
const REFUSALS: Record<string, PermitFail> = {
  job_not_found: { error: 'Job not found', status: 404 },
  job_cancelled: { error: 'This job is cancelled, so its permits can’t be changed.', status: 409 },
  permit_not_found: { error: 'Permit not found', status: 404 },
  permit_removed: { error: 'This permit was removed. Put it back first.', status: 409 },
  permit_changed: { error: 'Somebody changed this permit while you had it open. Look again.', status: 409 },
  several_permits: { error: 'This job has several permits now. Open the one you mean and change it there.', status: 409 },
}

function refusal(error: DbError, where: string, jobId: string): PermitFail {
  const known = REFUSALS[String(error.message ?? '')]
  if (known) return known
  console.error(`[job permits] ${where}`, jobId, error)
  return NOT_SAVED
}

const PERMIT_COLUMNS = 'id, job_id, permit_type, permit_number, status, pulled_by, fee, applied_on, issued_on, expires_on, note, document_ids, cost_line_id, voided_at, created_at'
const INSPECTION_COLUMNS = 'id, permit_id, inspection_type, inspection_date, result, note, reinspection_fee, stage_id, reinspection_of, cost_line_id, removed_at, created_at'

/** The job's permits, oldest first. null = the database update is not in yet. A failed read throws: never "no permits". */
export async function loadJobPermits(admin: SupabaseClient, ctx: Pick<PermitCtx, 'orgId' | 'jobId' | 'canSeeMoney' | 'seesCostFiles'>): Promise<JobPermit[] | null> {
  const db = orgDb(admin, ctx.orgId)
  const [rowsRes, inspectionsRes, jobRes] = await Promise.all([
    db.from('job_permits').select(PERMIT_COLUMNS).eq('job_id', ctx.jobId).order('created_at', { ascending: true }).order('id'),
    db.from('job_permit_inspections').select(INSPECTION_COLUMNS).eq('job_id', ctx.jobId).is('removed_at', null).order('id'),
    db.from('production_jobs').select('permit_required, permit_status, permit_number').eq('id', ctx.jobId).maybeSingle(),
  ])
  if (isMissingTable(rowsRes.error)) return null
  const failed = rowsRes.error ?? inspectionsRes.error ?? jobRes.error
  if (failed) throw failed
  const rows = (rowsRes.data ?? []) as Row[]
  const job = jobRes.data as { permit_required: boolean | null; permit_status: string | null; permit_number: string | null } | null
  if (rows.length === 0) {
    // The job's one old permit, until somebody changes it. The words are the ones the old card used for the same fields.
    if (!job?.permit_required) return []
    const status = job.permit_status === 'approved' || job.permit_status === 'denied' ? job.permit_status : 'pending'
    return [{ id: null, type: 'Building', number: job.permit_number || null, status, pulledBy: null, fee: null, appliedOn: null, issuedOn: null, expiresOn: null, note: null, removed: false, files: [], inCosts: false, costAmount: null, inspections: [] }]
  }
  const documentIds = Array.from(new Set(rows.flatMap((r) => (Array.isArray(r.document_ids) ? r.document_ids.map(String) : []))))
  const costIds = [...rows, ...((inspectionsRes.data ?? []) as Row[])].flatMap((r) => (typeof r.cost_line_id === 'string' ? [r.cost_line_id] : []))
  const [documents, costs] = await Promise.all([
    selectIn<{ id: string; title: string | null; filename: string | null; status: string | null; category: string | null; storage_path: string | null }>(documentIds, (chunk) => db.from('documents').select('id, title, filename, status, category, storage_path').eq('job_id', ctx.jobId).is('deleted_at', null).in('id', chunk)),
    selectIn<{ id: string; amount: number | string }>(costIds, (chunk) => db.from('job_cost_lines').select('id, amount').eq('status', 'active').is('deleted_at', null).in('id', chunk)),
  ])
  const files = new Map<string, PermitFile>(documents.filter((d) => ctx.seesCostFiles || !isCostFile(d)).map((d) => [d.id, { id: d.id, name: d.title || d.filename || 'File', replaced: d.status === 'superseded' }]))
  const costOf = new Map(costs.map((c) => [c.id, Number(c.amount)]))
  return rows.map((r) => toJobPermit(r, (inspectionsRes.data ?? []) as Row[], files, ctx.canSeeMoney, costOf))
}

/* ---- the three buttons ----------------------------------------------------------------------------------------------------------- */

export type OldPermitFields = { id: string; permit_required: boolean; permit_status: string; permit_number: string | null }

/** We applied / Permit approved / No permit needed, on a job with at most one permit. */
export async function tapJobPermit(admin: SupabaseClient, ctx: Pick<PermitCtx, 'orgId' | 'userId' | 'jobId'>, action: PermitAction, permitNumber?: string): Promise<{ permit: OldPermitFields } | PermitFail> {
  const { data, error } = await admin.rpc('tap_job_permit', { p_org: ctx.orgId, p_job: ctx.jobId, p_action: action, p_number: permitNumber ?? null, p_user: ctx.userId })
  if (isMissingFunctionNamed(error, 'tap_job_permit')) {
    // Before the migration: the old fields, exactly as before the list existed.
    const { data: job, error: oldError } = await orgDb(admin, ctx.orgId)
      .from('production_jobs')
      .update(permitUpdate(action, permitNumber))
      .eq('id', ctx.jobId)
      .neq('status', 'cancelled')
      .select('id, permit_required, permit_status, permit_number')
      .maybeSingle()
    if (oldError) return refusal(oldError, 'old fields', ctx.jobId)
    return job ? { permit: job as OldPermitFields } : REFUSALS.job_not_found
  }
  if (error) return refusal(error, 'tap', ctx.jobId)
  const saved = data as { job: OldPermitFields; before: Row | null; permit: Row | null }
  if (saved.permit) await recordJobChanges(admin, ctx.orgId, ctx.jobId, ctx.userId, 'job_edit', permitChanges(saved.before, saved.permit))
  return { permit: saved.job }
}

/* ---- one permit ------------------------------------------------------------------------------------------------------------------- */

export type SavePermitInput = {
  /** null = a new permit, or (with `old`) the job's one old permit. */
  permitId: string | null
  old?: boolean
  /** One per opened form: the same form sent twice makes one permit. */
  requestKey?: string | null
  body: Row
}

export async function saveJobPermit(admin: SupabaseClient, ctx: PermitCtx, input: SavePermitInput): Promise<{ permitId: string } | PermitFail> {
  const { body } = input
  const isNew = !input.permitId && !input.old
  const parsed = parsePermitPatch(isNew && body.permit_type === undefined ? { ...body, permit_type: '' } : body)
  if (!parsed.ok) return { error: parsed.error, status: 400 }
  if ('fee' in parsed.value && !ctx.canSeeMoney) return MONEY_REFUSED
  const patch: Row = { ...parsed.value }
  if (!isNew && typeof body.removed === 'boolean') patch.voided = body.removed
  for (const key of ['add_document', 'remove_document'] as const) {
    if (isNew || typeof body[key] !== 'string') continue
    if (key === 'add_document') {
      const { data: doc, error } = await orgDb(admin, ctx.orgId).from('documents').select('id, category, storage_path').eq('id', body[key]).eq('job_id', ctx.jobId).is('deleted_at', null).maybeSingle()
      if (error) return refusal(error, 'file', ctx.jobId)
      if (!doc || (isCostFile(doc) && !ctx.seesCostFiles)) return { error: 'That file is not on this job', status: 404 }
    }
    patch[key] = body[key]
  }
  const { data, error } = await admin.rpc('save_job_permit', { p_org: ctx.orgId, p_job: ctx.jobId, p_permit: input.permitId, p_old: input.old === true, p_patch: patch, p_user: ctx.userId, p_key: isNew && input.requestKey ? `permit:${input.requestKey}` : null })
  if (isMissingFunctionNamed(error, 'save_job_permit')) return { error: PERMITS_NOT_READY, status: 409 }
  if (error) return refusal(error, 'save', ctx.jobId)
  const saved = data as { permit: Row; before: Row | null; created: boolean; kept_number?: string | null }
  if (saved.kept_number) await recordJobChanges(admin, ctx.orgId, ctx.jobId, ctx.userId, 'job_edit', [{ field: 'permit', label: 'Old permit number kept with the removed permits', old: null, new: `#${saved.kept_number}` }])
  await recordJobChanges(admin, ctx.orgId, ctx.jobId, ctx.userId, 'job_edit', permitChanges(saved.created ? null : saved.before, saved.permit))
  return { permitId: String(saved.permit.id) }
}

/* ---- one permit inspection --------------------------------------------------------------------------------------------------------- */

export type SaveInspectionInput = { permitId: string; inspectionId: string | null; requestKey?: string | null; body: Row }

export async function savePermitInspection(admin: SupabaseClient, ctx: PermitCtx, input: SaveInspectionInput): Promise<{ inspectionId: string } | PermitFail> {
  const { body } = input
  const db = orgDb(admin, ctx.orgId)
  const isNew = !input.inspectionId
  const failedId = isNew && typeof body.reinspection_of === 'string' && body.reinspection_of ? body.reinspection_of : null
  // A re-inspection is the failed one looked at again: its kind and stage come from that row, and it has no result yet.
  const parsed = parsePermitInspection(failedId ? { inspection_type: 'x', inspection_date: body.inspection_date, ...('note' in body ? { note: body.note } : {}), ...('reinspection_fee' in body ? { reinspection_fee: body.reinspection_fee } : {}) } : body, isNew)
  if (!parsed.ok) return { error: parsed.error, status: 400 }
  if ('reinspection_fee' in parsed.value && !ctx.canSeeMoney) return MONEY_REFUSED

  const [permitRes, jobRes] = await Promise.all([
    db.from('job_permits').select('id, permit_type, voided_at').eq('id', input.permitId).eq('job_id', ctx.jobId).maybeSingle(),
    db.from('production_jobs').select('id, status').eq('id', ctx.jobId).maybeSingle(),
  ])
  if (isMissingTable(permitRes.error)) return { error: PERMITS_NOT_READY, status: 409 }
  if (permitRes.error || jobRes.error) return refusal(permitRes.error ?? jobRes.error, 'inspection permit', ctx.jobId)
  const permit = permitRes.data as { id: string; permit_type: string; voided_at: string | null } | null
  if (!jobRes.data) return REFUSALS.job_not_found
  if (jobRes.data.status === 'cancelled') return REFUSALS.job_cancelled
  if (!permit) return REFUSALS.permit_not_found
  if (permit.voided_at) return REFUSALS.permit_removed

  const values: Row = { ...parsed.value }
  if ('stage_id' in body && !failedId) {
    if (body.stage_id === null || body.stage_id === '') values.stage_id = null
    else {
      const { data: stage, error } = await db.from('job_stages').select('id').eq('id', body.stage_id).eq('job_id', ctx.jobId).maybeSingle()
      if (error) return refusal(error, 'stage', ctx.jobId)
      if (!stage) return { error: 'That stage is not on this job’s schedule', status: 404 }
      values.stage_id = (stage as { id: string }).id
    }
  }
  const now = new Date().toISOString()

  if (isNew) {
    if (failedId) {
      const { data: failed, error } = await db.from('job_permit_inspections').select('id, result, inspection_type, stage_id').eq('id', failedId).eq('permit_id', permit.id).is('removed_at', null).maybeSingle()
      if (error) return refusal(error, 're-inspection of', ctx.jobId)
      if (!failed || (failed as { result: string }).result !== 'failed') return { error: 'That permit inspection is not marked failed any more. Look again.', status: 409 }
      Object.assign(values, { inspection_type: (failed as Row).inspection_type, stage_id: (failed as Row).stage_id ?? null })
    }
    const key = input.requestKey ? `permit-inspection:${input.requestKey}` : null
    const { data, error } = await db.from('job_permit_inspections').insert({ result: 'scheduled', ...values, job_id: ctx.jobId, permit_id: permit.id, reinspection_of: failedId, request_key: key, created_by: ctx.userId, updated_by: ctx.userId }).select(INSPECTION_COLUMNS).single()
    if (error?.code === '23505') {
      // The same form sent twice, or two people setting the same re-inspection date: the first one stands.
      if (key) {
        const { data: mine } = await db.from('job_permit_inspections').select('id').eq('permit_id', permit.id).eq('request_key', key).maybeSingle()
        if (mine) return { inspectionId: (mine as { id: string }).id }
      }
      return { error: 'The re-inspection already has a date. Look again.', status: 409 }
    }
    if (error) return refusal(error, 'add inspection', ctx.jobId)
    await recordJobChanges(admin, ctx.orgId, ctx.jobId, ctx.userId, 'job_edit', permitInspectionChanges(permit.permit_type, null, data as Row))
    return { inspectionId: String((data as Row).id) }
  }

  const { data: before, error: readError } = await db.from('job_permit_inspections').select(INSPECTION_COLUMNS).eq('id', input.inspectionId).eq('permit_id', permit.id).is('removed_at', null).maybeSingle()
  if (readError) return refusal(readError, 'read inspection', ctx.jobId)
  if (!before) return { error: 'Permit inspection not found', status: 404 }
  // A failure stays in the record; what happens next is its re-inspection.
  if ((before as Row).result === 'failed' && 'result' in values && values.result !== 'failed') return { error: 'A failed permit inspection stays failed. Set a re-inspection date. If it was entered by mistake, remove it and add it again.', status: 409 }
  if (body.removed === true) Object.assign(values, { removed_at: now, removed_by: ctx.userId })
  // Only while the result is still the one read above: somebody else's "failed" a moment ago is never written over.
  const { data: after, error } = await db.from('job_permit_inspections').update({ ...values, updated_by: ctx.userId, updated_at: now }).eq('id', input.inspectionId).eq('permit_id', permit.id).eq('result', (before as Row).result).is('removed_at', null).select(INSPECTION_COLUMNS).maybeSingle()
  if (error) return refusal(error, 'save inspection', ctx.jobId)
  if (!after) return { error: 'Somebody changed this permit inspection while you had it open. Look again.', status: 409 }
  await recordJobChanges(admin, ctx.orgId, ctx.jobId, ctx.userId, 'job_edit', permitInspectionChanges(permit.permit_type, before as Row, after as Row))
  return { inspectionId: String((after as Row).id) }
}

/* ---- the fee as a job cost ---------------------------------------------------------------------------------------------------------- */

/**
 * Puts a permit's fee, or one re-inspection's fee, in the job's costs, only when a person asks, through the ONE cost writer. The caller has
 * passed the same gate as "Add a cost" (authorizeJobCost). Never twice: the row first claims the cost line's id, and the line is written with
 * that id, so a second tap, a second tab or a retry after a lost answer meets the same id. A cost line somebody deleted may be added again.
 */
export async function addPermitFeeToJobCosts(admin: SupabaseClient, ctx: PermitCtx, permitId: string, inspectionId: string | null = null): Promise<{ added: boolean } | PermitFail> {
  if (!ctx.canSeeMoney) return MONEY_REFUSED
  const db = orgDb(admin, ctx.orgId)
  const { data, error } = await db.from('job_permits').select('id, permit_type, permit_number, fee, cost_line_id, voided_at').eq('id', permitId).eq('job_id', ctx.jobId).maybeSingle()
  if (isMissingTable(error)) return { error: PERMITS_NOT_READY, status: 409 }
  if (error) return refusal(error, 'fee', ctx.jobId)
  const permit = data as { permit_type: string; permit_number: string | null; fee: number | string | null; cost_line_id: string | null; voided_at: string | null } | null
  if (!permit) return REFUSALS.permit_not_found
  if (permit.voided_at) return REFUSALS.permit_removed

  let from = { id: permitId, fee: permit.fee, claimed: permit.cost_line_id, what: `${permitName(permit.permit_type)} fee` }
  if (inspectionId) {
    const { data: row, error: rowError } = await db.from('job_permit_inspections').select('id, inspection_type, reinspection_fee, cost_line_id').eq('id', inspectionId).eq('permit_id', permitId).is('removed_at', null).maybeSingle()
    if (rowError) return refusal(rowError, 're-inspection fee', ctx.jobId)
    const inspection = row as { inspection_type: string; reinspection_fee: number | string | null; cost_line_id: string | null } | null
    if (!inspection) return { error: 'Permit inspection not found', status: 404 }
    from = { id: inspectionId, fee: inspection.reinspection_fee, claimed: inspection.cost_line_id, what: `${permitInspectionName(permit.permit_type, inspection.inspection_type)}: re-inspection fee` }
  }
  const fee = Number(from.fee ?? 0)
  if (!(fee > 0)) return { error: 'Type the fee first', status: 400 }

  let lineId = from.claimed
  if (lineId) {
    const { data: line, error: lineError } = await db.from('job_cost_lines').select('id, status, deleted_at').eq('id', lineId).maybeSingle()
    if (lineError) return refusal(lineError, 'fee line', ctx.jobId)
    const existing = line as { status: string | null; deleted_at: string | null } | null
    if (existing && !existing.deleted_at && existing.status === 'active') return { added: false }
    // Claimed but never written (the answer was lost): write it now with the same id. Written and deleted since: claim a new one.
    if (existing) lineId = null
  }
  if (!lineId) {
    const fresh = crypto.randomUUID()
    const claim = (inspectionId ? db.from('job_permit_inspections') : db.from('job_permits')).update({ cost_line_id: fresh }).eq('id', from.id).eq('job_id', ctx.jobId)
    const { data: claimed, error: claimError } = await (from.claimed ? claim.eq('cost_line_id', from.claimed) : claim.is('cost_line_id', null)).select('id')
    if (claimError) return refusal(claimError, 'fee line hold', ctx.jobId)
    // Somebody else is adding it this moment.
    if (!claimed || (claimed as unknown[]).length === 0) return { added: false }
    lineId = fresh
  }
  const written = await addJobCostLine(admin, { id: lineId, orgId: ctx.orgId, jobId: ctx.jobId, userId: ctx.userId, description: `${from.what}${permit.permit_number ? ` #${permit.permit_number}` : ''}`, amount: fee, costType: 'permit', vendorId: null, source: 'manual' })
  if (!written.ok) return written.duplicate ? { added: false } : refusal({ message: written.error }, 'fee cost line', ctx.jobId)
  await recordJobChanges(admin, ctx.orgId, ctx.jobId, ctx.userId, 'job_edit', [{ field: 'permit_fee_cost', label: `${from.what} added to job costs`, old: null, new: fee }])
  return { added: true }
}
