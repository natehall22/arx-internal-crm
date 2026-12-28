/**
 * Desire paths for production statuses — the status is recorded where the work
 * already happens, not in a dropdown someone has to remember.
 *
 * Evidence (prod, 2026-10-21): materials "not ordered" on 39 of 42 jobs, permit
 * "not needed" on 42 of 42, 111 past appointments still "scheduled", 31 of 35
 * signed proposals never marked accepted. Every one of those events already
 * happens in the app; the status just wasn't written there.
 *
 * | Status                | Written by (the real-world event)                                   |
 * |-----------------------|----------------------------------------------------------------------|
 * | materials ordered     | supplier order sheet downloaded to send, or one tap on the job      |
 * | trade (crew) done     | the 4th required walk-around photo arriving through the crew link   |
 * | proposal accepted     | the order-form contract being signed                                 |
 * | appointment outcome   | an outcome logged for the lead / a contract signed on the deal      |
 * | permit                | one tap on the job's Permit card                                     |
 *
 * The JOB is still never auto-completed: `complete` starts payroll (see
 * `deriveJobSchedule`). When every crew is done the job shows in "Needs you"
 * (lib/data-health.ts) with a one-tap link instead.
 *
 * Every writer here only moves a status FORWARD and is idempotent, so a repeat
 * event (second download, extra photo) is a no-op.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { WORK_DONE_PHOTO_TAG, missingRequiredPhotoTags } from '@/lib/final-photo-tags'
import { syncJobScheduleFromTrades } from '@/lib/job-trades-db'

/* ------------------------------------------------------------------------ *
 * Materials
 * ------------------------------------------------------------------------ */

export type MaterialsOrderedSource = 'one_tap' | 'board' | 'supplier_order'

/**
 * Pure: the update that records "materials ordered", or null when there is
 * nothing to do (already ordered/delivered, or the job is closed out/cancelled).
 *
 * A sold job also moves to "Material Ordering" — that board column is exactly
 * this event, and the separate "Start Material Ordering" click was the
 * dropdown-shaped step nobody did.
 */
export function materialsOrderedUpdate(
  job: { status: string; materials_status: string | null; materials_ordered_at: string | null },
  nowIso: string
): Record<string, unknown> | null {
  if (job.status === 'cancelled') return null
  if (job.materials_status && job.materials_status !== 'not_ordered') return null
  const update: Record<string, unknown> = {
    materials_status: 'ordered',
    materials_ordered_at: job.materials_ordered_at ?? nowIso,
  }
  if (job.status === 'sold') update.status = 'materials'
  return update
}

/** Pure: undo a mistaken "ordered" tap. Only reverses what {@link materialsOrderedUpdate} did. */
export function materialsUnorderedUpdate(job: {
  status: string
  materials_status: string | null
}): Record<string, unknown> | null {
  if (job.materials_status !== 'ordered') return null
  const update: Record<string, unknown> = { materials_status: 'not_ordered', materials_ordered_at: null }
  if (job.status === 'materials') update.status = 'sold'
  return update
}

export async function markMaterialsOrdered(
  admin: SupabaseClient,
  args: { orgId: string; jobId: string; source: MaterialsOrderedSource }
): Promise<{ changed: boolean; error?: string }> {
  const { data: job, error } = await admin
    .from('production_jobs')
    .select('id, status, materials_status, materials_ordered_at')
    .eq('id', args.jobId)
    .eq('org_id', args.orgId)
    .maybeSingle()
  if (error) return { changed: false, error: error.message }
  if (!job) return { changed: false, error: 'Job not found' }

  const update = materialsOrderedUpdate(job, new Date().toISOString())
  if (!update) return { changed: false }

  // Guarded on the old value so two quick events can't both "win" and flip the job status twice.
  const { error: updateError } = await admin
    .from('production_jobs')
    .update(update)
    .eq('id', args.jobId)
    .eq('org_id', args.orgId)
    .eq('materials_status', 'not_ordered')
  if (updateError) {
    console.error('[markMaterialsOrdered]', args.source, args.jobId, updateError)
    return { changed: false, error: updateError.message }
  }
  return { changed: true }
}

export async function unmarkMaterialsOrdered(
  admin: SupabaseClient,
  args: { orgId: string; jobId: string }
): Promise<{ changed: boolean; error?: string }> {
  const { data: job, error } = await admin
    .from('production_jobs')
    .select('id, status, materials_status')
    .eq('id', args.jobId)
    .eq('org_id', args.orgId)
    .maybeSingle()
  if (error) return { changed: false, error: error.message }
  if (!job) return { changed: false, error: 'Job not found' }
  const update = materialsUnorderedUpdate(job)
  if (!update) return { changed: false }
  const { error: updateError } = await admin
    .from('production_jobs')
    .update(update)
    .eq('id', args.jobId)
    .eq('org_id', args.orgId)
    .eq('materials_status', 'ordered')
  if (updateError) return { changed: false, error: updateError.message }
  return { changed: true }
}

/* ------------------------------------------------------------------------ *
 * Purchase orders -> the materials record (non-roofing jobs, owner decision 2026-11-30)
 * ------------------------------------------------------------------------ */

const PO_SENT_STATUSES = new Set(['sent', 'acknowledged', 'partially_received', 'received', 'billed'])

/**
 * Pure: what a job's stored materials status should become from its purchase orders. A PO counts as ordered once it was sent
 * (or marked "I sent it myself"); received once every sent PO is fully received. Drafts and cancelled orders order nothing.
 * Returns null = leave the record alone (nothing sent yet, or already right). "partial" is never written.
 */
export function purchaseOrderMaterialsTarget(
  orders: ReadonlyArray<{ status: string | null; received_at: string | null }>,
  stored: string | null | undefined
): 'ordered' | 'received' | null {
  const sent = orders.filter((o) => o.status && PO_SENT_STATUSES.has(o.status))
  if (sent.length === 0) return null
  const current = stored || 'not_ordered'
  const allReceived = sent.every((o) => !!o.received_at)
  if (current === 'partial') return null
  if (allReceived) return current === 'received' ? null : 'received'
  return current === 'not_ordered' || current === 'received' ? 'ordered' : null
}

/**
 * Called by the one purchase-order status writer (`refreshPoStatus`). Only for a company that is not roofing (a roofing job's
 * general purchase orders - a sub, a dumpster - never counted as "materials ordered", and still do not). Records "ordered" through
 * `markMaterialsOrdered` (so a sold job moves to Material Ordering exactly as the one tap does) and "received" by a guarded
 * update. Never unmarks: a cancelled order leaves the record for a person to correct.
 */
export async function syncMaterialsFromPurchaseOrders(admin: SupabaseClient, orgId: string, jobId: string): Promise<{ changed: boolean }> {
  const { jobMaterialsNeedDeps } = await import('@/lib/job-materials-need')
  if ((await jobMaterialsNeedDeps.policy(admin, orgId).catch(() => 'always' as const)) !== 'per_job') return { changed: false }
  const [{ data: orders, error: oe }, { data: job, error: je }] = await Promise.all([
    admin.from('supplier_orders').select('status, received_at, vendor_id').eq('org_id', orgId).eq('job_id', jobId).eq('kind', 'general'),
    admin.from('production_jobs').select('status, materials_status').eq('id', jobId).eq('org_id', orgId).maybeSingle(),
  ])
  if (oe || je || !job || (job as { status: string }).status === 'cancelled') return { changed: false }
  const stored = (job as { materials_status: string | null }).materials_status
  // Only an order to a vendor that supplies (supplier / both): a sub's labor order is not materials ordered.
  const rows = (orders ?? []) as Array<{ status: string | null; received_at: string | null; vendor_id: string | null }>
  const { supplierPoVendorIds } = await import('@/lib/job-materials-need')
  const suppliers = await supplierPoVendorIds(admin, orgId, rows.map((r) => String(r.vendor_id ?? '')))
  const target = purchaseOrderMaterialsTarget(rows.filter((r) => !r.vendor_id || suppliers.has(String(r.vendor_id))), stored)
  if (!target) return { changed: false }
  if (stored === null || stored === 'not_ordered' || !stored) {
    const marked = await markMaterialsOrdered(admin, { orgId, jobId, source: 'supplier_order' })
    if (!marked.changed) return { changed: false }
    if (target !== 'received') return { changed: true }
  }
  const from = target === 'received' ? 'ordered' : 'received'
  const { data, error } = await admin.from('production_jobs').update({ materials_status: target }).eq('id', jobId).eq('org_id', orgId).eq('materials_status', from).select('id')
  if (error) {
    console.error('[materials from purchase orders]', jobId, error.message)
    return { changed: false }
  }
  return { changed: (data ?? []).length > 0 }
}

/* ------------------------------------------------------------------------ *
 * Permit
 * ------------------------------------------------------------------------ */

/** The three things anyone does with a permit here. Replaces a status nobody set. */
export const PERMIT_ACTIONS = ['not_needed', 'applied', 'approved'] as const
export type PermitAction = (typeof PERMIT_ACTIONS)[number]

export function isPermitAction(value: unknown): value is PermitAction {
  return typeof value === 'string' && (PERMIT_ACTIONS as readonly string[]).includes(value)
}

/** Pure: column values for a permit tap. `permit_status` values match the CHECK constraint. */
export function permitUpdate(action: PermitAction, permitNumber?: string | null): Record<string, unknown> {
  const number = typeof permitNumber === 'string' ? permitNumber.trim().slice(0, 80) : undefined
  if (action === 'not_needed') {
    return { permit_required: false, permit_status: 'not_needed' }
  }
  const update: Record<string, unknown> = {
    permit_required: true,
    permit_status: action === 'approved' ? 'approved' : 'pending',
  }
  if (number !== undefined) update.permit_number = number || null
  return update
}

/* ------------------------------------------------------------------------ *
 * Crew photo link → trade done
 * ------------------------------------------------------------------------ */

const TRADE_FINAL_STATUSES = new Set(['completed', 'cancelled'])

/**
 * Pure: should this trade flip to done now? Only an open trade with a crew and
 * every required angle in. Where the company requires no photos, only when the
 * crew says so: its stop's Done, or the optional "work done" photo.
 */
export function tradeDoneFromCrewPhotos(
  trade: { status: string; assigned_sub_id: string | null },
  photoTags: Iterable<string | null | undefined>,
  rule: { required: boolean; crewSaidDone?: boolean } = { required: true }
): boolean {
  if (TRADE_FINAL_STATUSES.has(trade.status)) return false
  if (!trade.assigned_sub_id) return false
  if (rule.required) return missingRequiredPhotoTags(photoTags).length === 0
  return rule.crewSaidDone === true || Array.from(photoTags).includes(WORK_DONE_PHOTO_TAG)
}

/**
 * Called after each crew-link photo is recorded. The 4th required photo marks
 * that crew's trade done (credited to the sub) and lets the job-level schedule
 * re-derive (scheduled → in progress). Never completes the JOB.
 *
 * Ops can still reopen a trade; it will re-complete on the crew's next upload
 * only if all four angles are still there, which is the same rule ops applies.
 */
export async function completeTradeFromCrewPhotos(
  admin: SupabaseClient,
  ctx: { orgId: string; jobId: string; workOrderId: string; crewSaidDone?: boolean }
): Promise<{ completed: boolean; checklist?: string; retry?: boolean }> {
  const [{ data: trade }, { data: photos }] = await Promise.all([
    admin
      .from('work_orders')
      .select('id, status, assigned_sub_id, trade')
      .eq('id', ctx.workOrderId)
      .eq('org_id', ctx.orgId)
      .eq('job_id', ctx.jobId)
      .maybeSingle(),
    admin
      .from('photos')
      .select('photo_tag')
      .eq('org_id', ctx.orgId)
      .eq('job_id', ctx.jobId)
      .eq('work_order_id', ctx.workOrderId)
      .is('deleted_at', null),
  ])
  if (!trade) return { completed: false }
  const tags = ((photos || []) as { photo_tag: string | null }[]).map((p) => p.photo_tag)
  const { loadJobPhotoRule } = await import('@/lib/job-photos-db')
  const required = (await loadJobPhotoRule(admin, ctx.orgId, [ctx.jobId]))((trade as { trade?: string | null }).trade, ctx.jobId)
  if (!tradeDoneFromCrewPhotos(trade, tags, { required, crewSaidDone: ctx.crewSaidDone })) return { completed: false }
  // A crew never completes work while the job's checklist is open (lib/job-checklist.ts): the 4th photo and the stop Done both come here.
  // Loaded lazily (the checklist module stays out of every importer of this file). Unreadable = not completed (the phone retries).
  const { jobChecklistLock } = await import('@/lib/job-checklist-db')
  const lock = await jobChecklistLock(admin, ctx.orgId, ctx.jobId)
  if (lock === 'unknown') return { completed: false, checklist: 'Could not check the job’s checklist. Try again.', retry: true }
  if (lock) return { completed: false, checklist: lock }

  const { data: updated, error } = await admin
    .from('work_orders')
    .update({
      status: 'completed',
      completed_at: new Date().toISOString(),
      completed_by: null,
      completed_by_sub_id: trade.assigned_sub_id,
    })
    .eq('id', trade.id)
    .eq('org_id', ctx.orgId)
    .not('status', 'in', '(completed,cancelled)')
    .select('id')
  if (error) {
    console.error('[completeTradeFromCrewPhotos]', ctx.workOrderId, error)
    return { completed: false }
  }
  if (!updated || updated.length === 0) return { completed: false }

  await syncJobScheduleFromTrades(admin, ctx.orgId, ctx.jobId)
  return { completed: true }
}

/* ------------------------------------------------------------------------ *
 * Appointments
 * ------------------------------------------------------------------------ */

/** Appointment rows that still need an outcome. */
export const OPEN_APPOINTMENT_STATUS = 'scheduled'

/**
 * Logging an outcome against the LEAD (no appointment id — the lead page and
 * catch-up sessions do this) used to leave the lead's appointment "scheduled"
 * forever. Close out the lead's past open inspection appointments with the same
 * status the appointment-id path writes. Future appointments (a reschedule the
 * same request just booked) are left alone.
 */
export async function closeOutLeadAppointments(
  admin: SupabaseClient,
  args: {
    orgId: string
    leadId: string
    status: 'completed' | 'no_show'
    opportunityId?: string | null
    nowIso?: string
  }
): Promise<{ closed: number }> {
  const nowIso = args.nowIso ?? new Date().toISOString()
  const { data, error } = await admin
    .from('scheduled_appointments')
    .update({ status: args.status })
    .eq('org_id', args.orgId)
    .eq('lead_id', args.leadId)
    .eq('status', OPEN_APPOINTMENT_STATUS)
    .or('appointment_type.is.null,appointment_type.eq.inspection')
    .lte('scheduled_for', nowIso)
    .select('id, scheduled_for, opportunity_id')
  if (error) {
    console.error('[closeOutLeadAppointments]', args.leadId, error)
    return { closed: 0 }
  }
  const closed = (data || []) as { id: string; scheduled_for: string; opportunity_id: string | null }[]
  // Link only the most recent closed appointment (the one this outcome is about) to the deal,
  // and only if it has no deal yet — older abandoned visits keep their own history.
  const latest = [...closed].sort((a, b) => String(b.scheduled_for).localeCompare(String(a.scheduled_for)))[0]
  if (args.opportunityId && latest && !latest.opportunity_id) {
    await admin
      .from('scheduled_appointments')
      .update({ opportunity_id: args.opportunityId })
      .eq('id', latest.id)
      .eq('org_id', args.orgId)
  }
  return { closed: closed.length }
}

/* ------------------------------------------------------------------------ *
 * Contract signed → proposal accepted + appointments closed
 * ------------------------------------------------------------------------ */

/** Proposal statuses a signature moves to accepted. A declined proposal is left for a human. */
export const PROPOSAL_STATUSES_SIGNING_ACCEPTS = ['draft', 'sent', 'viewed'] as const

/**
 * The order-form contract is the real "accept" (W6): signing it marks the
 * proposal it was built from accepted, stamps the project so the proposal page
 * never offers "Create project" for a deal that already has one, and closes out
 * the deal's past appointments that were left "scheduled".
 *
 * Writes proposals directly, NOT via PATCH /api/proposals/[id] — that route's
 * accept side effect creates a project, which signing has already done.
 *
 * Best effort: a failure here is logged and never fails the signature.
 */
export async function applyContractSignedStatuses(
  admin: SupabaseClient,
  args: {
    orgId: string
    proposalId: string | null
    opportunityId: string | null
    projectId: string | null
    signedAtIso: string
  }
): Promise<{ proposalAccepted: boolean; appointmentsClosed: number }> {
  let proposalAccepted = false
  let appointmentsClosed = 0
  try {
    if (args.proposalId) {
      const update: Record<string, unknown> = { status: 'accepted', accepted_at: args.signedAtIso }
      const { data, error } = await admin
        .from('proposals')
        .update(update)
        .eq('id', args.proposalId)
        .eq('org_id', args.orgId)
        .in('status', [...PROPOSAL_STATUSES_SIGNING_ACCEPTS])
        .select('id')
      if (error) console.error('[applyContractSignedStatuses] proposal', args.proposalId, error)
      proposalAccepted = !error && (data || []).length > 0
      if (args.projectId) {
        await admin
          .from('proposals')
          .update({ project_id: args.projectId })
          .eq('id', args.proposalId)
          .eq('org_id', args.orgId)
          .is('project_id', null)
      }
    }
    if (args.opportunityId) {
      const { data, error } = await admin
        .from('scheduled_appointments')
        .update({ status: 'completed' })
        .eq('org_id', args.orgId)
        .eq('opportunity_id', args.opportunityId)
        .eq('status', OPEN_APPOINTMENT_STATUS)
        // Inspections only: `completed` on an adjuster meeting / insurance call pays the
        // inside-sales booker and is gated behind canCompleteAdjusterMeeting elsewhere.
        .or('appointment_type.is.null,appointment_type.eq.inspection')
        .lte('scheduled_for', args.signedAtIso)
        .select('id')
      if (error) console.error('[applyContractSignedStatuses] appointments', args.opportunityId, error)
      appointmentsClosed = (data || []).length
    }
  } catch (error) {
    console.error('[applyContractSignedStatuses]', error)
  }
  return { proposalAccepted, appointmentsClosed }
}
