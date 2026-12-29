import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, customerInScope, filterWorkOrdersToScope, recordScopeOf, seesEveryRecord, workOrderInScope, type CategoryScope } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { firstForeignRef, orgDb } from '@/lib/supabase/org-db'
import { papersRefusal } from '@/lib/trade-papers-db'

/**
 * Service work orders (go-backs, repairs, warranty, punch list, inspections, service calls): the ONE place they are created,
 * have their status changed, get a comment, and are listed for a job. Job crews (trades) and service-plan visits are NOT
 * written here (`trade IS NULL` and `service_plan_id IS NULL` on every status change), they have their own tools.
 *
 * Moved off the browser 2026-12-23: the screens wrote these tables with the browser Supabase client, which never holds the
 * (httpOnly) session, so every call went as anon and failed. Every function takes the service client and the company id;
 * the routes are the gate (`workOrderActor`).
 */

export const WORK_ORDER_CREATE_TYPES = ['go_back', 'repair', 'warranty', 'punch_list', 'inspection', 'service_call'] as const
export const WORK_ORDER_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
/** Statuses a person may set by hand (`skipped` belongs to service-plan visits). */
export const WORK_ORDER_STATUSES = ['pending', 'assigned', 'scheduled', 'in_progress', 'completed', 'cancelled', 'on_hold'] as const

const COMMENT_MAX = 5000
const TEXT_MAX = 5000
const SHORT_MAX = 200

type Profile = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }

/** `scope`: a closer (own records only) reaches and makes only work orders of their own work. */
export type WorkOrderActor = { userId: string; orgId: string; scope?: CategoryScope }

/**
 * Who may use service work orders: the job board (the same grant the old row-level write rule asked for,
 * `can_view_job_board`; field roles never have it, the deny runs first in `resolveEffectivePermissionNames`), and not a person
 * limited to some work categories (the work order pages are not split by category and refuse them too).
 * Answers null when refused.
 */
export async function workOrderActor(admin: SupabaseClient, authUserId: string, profile: Profile): Promise<WorkOrderActor | null> {
  if (!profile?.org_id) return null
  if (categoryScopeOf(profile as never).limited) return null
  const { canJobBoard } = await resolveOpsAccess(admin, authUserId, profile)
  if (!canJobBoard) return null
  return { userId: profile.id, orgId: profile.org_id, scope: recordScopeOf(profile) }
}

type Refusal = { ok: false; status: number; error: string }
type Ok<T> = { ok: true } & T

function clip(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}

function idOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export type CreateWorkOrderInput = Record<string, unknown>

/** Create a service work order. Every id it stores must be this company's. */
export async function createWorkOrder(admin: SupabaseClient, actor: WorkOrderActor, input: CreateWorkOrderInput): Promise<Ok<{ id: string }> | Refusal> {
  const title = clip(input.title, SHORT_MAX)
  if (!title) return { ok: false, status: 400, error: 'Please enter a title' }
  const type = String(input.work_order_type ?? 'go_back')
  if (!(WORK_ORDER_CREATE_TYPES as readonly string[]).includes(type)) return { ok: false, status: 400, error: 'Unknown work order type' }
  const priority = String(input.priority ?? 'normal')
  if (!(WORK_ORDER_PRIORITIES as readonly string[]).includes(priority)) return { ok: false, status: 400, error: 'Unknown priority' }

  const customerId = idOrNull(input.customer_id)
  const projectId = idOrNull(input.project_id)
  const jobId = idOrNull(input.job_id)
  const assigneeType = String(input.assignee_type ?? 'none')
  const assignedUserId = assigneeType === 'user' ? idOrNull(input.assigned_user_id) : null
  const assignedSubId = assigneeType === 'sub' ? idOrNull(input.assigned_sub_id) : null

  const bad = await firstForeignRef(admin, actor.orgId, {
    customer_id: ['customers', customerId],
    project_id: ['projects', projectId],
    job_id: ['production_jobs', jobId],
    assigned_user_id: ['users', assignedUserId],
    assigned_sub_id: ['sub_contractors', assignedSubId],
  })
  if (bad) return { ok: false, status: 400, error: `${bad} not found` }
  if (actor.scope && !seesEveryRecord(actor.scope) && (jobId || projectId || customerId)) {
    // Judged as the row it would become, without the assignee: naming someone never makes another rep's job reachable.
    const row = { id: 'new', job_id: jobId, project_id: projectId, customer_id: customerId, assigned_user_id: null }
    const kept = await filterWorkOrdersToScope(admin, actor.orgId, actor.scope, [row]).catch(() => [])
    if (kept.length === 0 || (customerId && !(await customerInScope(admin, actor.orgId, actor.scope, customerId).catch(() => false)))) return { ok: false, status: 400, error: 'Customer or job not found' }
  }

  const scheduled = clip(input.scheduled_date, 10)
  if (scheduled && !/^\d{4}-\d{2}-\d{2}$/.test(scheduled)) return { ok: false, status: 400, error: 'Scheduled date must be a date' }
  // An owner's setting may refuse a crew with out-of-date papers (off by default). No day yet = judged on today.
  const stopped = assignedSubId ? await papersRefusal(admin, actor.orgId, assignedSubId, async () => scheduled ?? (await orgTodayYmd(admin, actor.orgId))) : null
  if (stopped) return stopped
  const hoursRaw = input.estimated_hours
  const hours = hoursRaw === '' || hoursRaw === null || hoursRaw === undefined ? null : Number(hoursRaw)
  if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 10000)) return { ok: false, status: 400, error: 'Estimated hours must be a number' }

  const materials = Array.isArray(input.materials)
    ? (input.materials as unknown[])
        .slice(0, 100)
        .map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>) : {}))
        .filter((m) => clip(m.name, SHORT_MAX))
        .map((m) => ({ name: clip(m.name, SHORT_MAX), quantity: clip(m.quantity, 40) ?? '', unit: clip(m.unit, 40) ?? 'each' }))
    : []

  const row: Record<string, unknown> = {
    created_by: actor.userId,
    work_order_type: type,
    priority,
    title,
    description: clip(input.description, TEXT_MAX),
    scope_of_work: clip(input.scope_of_work, TEXT_MAX),
    customer_id: customerId,
    project_id: projectId,
    job_id: jobId,
    address: clip(input.address, SHORT_MAX),
    city: clip(input.city, SHORT_MAX),
    state: clip(input.state, 40),
    zip: clip(input.zip, 20),
    scheduled_date: scheduled,
    estimated_hours: hours,
    materials,
    status: assignedUserId || assignedSubId ? 'assigned' : 'pending',
    assigned_user_id: assignedUserId,
    assigned_sub_id: assignedSubId,
  }

  const { data, error } = await orgDb(admin, actor.orgId).from('work_orders').insert(row).select('id').single()
  if (error || !data) {
    console.error('[createWorkOrder]', error?.message)
    return { ok: false, status: 500, error: 'Could not create the work order' }
  }
  const id = String((data as { id: string }).id)
  // The audit line: who made it, as what status.
  const hist = await admin.from('work_order_status_history').insert({ work_order_id: id, old_status: null, new_status: row.status, changed_by: actor.userId, notes: 'Created' })
  if (hist.error) console.warn('[createWorkOrder] history line not written', hist.error.message)
  return { ok: true, id }
}

/** Load one service work order (never a crew trade or a visit) of this company, or null. */
async function loadServiceWorkOrder(admin: SupabaseClient, { orgId, scope }: WorkOrderActor, id: string) {
  const { data, error } = await orgDb(admin, orgId).from('work_orders').select('id, status').eq('id', id).is('trade', null).is('service_plan_id', null).maybeSingle()
  if (error) throw error
  if (!data || (scope && !(await workOrderInScope(admin, orgId, scope, id)))) return null
  return data as { id: string; status: string }
}

const HISTORY_SELECT = '*, changed_by_user:users(full_name)'

export async function loadWorkOrderHistory(admin: SupabaseClient, workOrderId: string) {
  const { data } = await admin.from('work_order_status_history').select(HISTORY_SELECT).eq('work_order_id', workOrderId).order('created_at', { ascending: false })
  return data ?? []
}

/**
 * Change a work order's status. ONE conditional update on the status the person saw (`expected`): if someone else changed it
 * in between, nothing is written and the answer is 409. The history line is written only for a change that happened.
 */
export async function changeWorkOrderStatus(
  admin: SupabaseClient,
  actor: WorkOrderActor,
  id: string,
  next: unknown,
  expected: unknown
): Promise<Ok<{ status: string; history: unknown[] }> | Refusal> {
  const status = String(next ?? '')
  if (!(WORK_ORDER_STATUSES as readonly string[]).includes(status)) return { ok: false, status: 400, error: 'Unknown status' }
  const current = await loadServiceWorkOrder(admin, actor, id)
  if (!current) return { ok: false, status: 404, error: 'Work order not found' }
  const from = typeof expected === 'string' && expected ? expected : current.status
  if (from === status) return { ok: true, status, history: await loadWorkOrderHistory(admin, id) }

  const updates: Record<string, unknown> = { status }
  if (status === 'completed') {
    updates.completed_at = new Date().toISOString()
    updates.completed_by = actor.userId
  }
  const { data: changed, error } = await orgDb(admin, actor.orgId)
    .from('work_orders')
    .update(updates)
    .eq('id', id)
    .is('trade', null)
    .is('service_plan_id', null)
    .eq('status', from)
    .select('id')
  if (error) {
    console.error('[changeWorkOrderStatus]', error.message)
    return { ok: false, status: 500, error: 'Could not change this work order' }
  }
  if (!changed || (changed as unknown[]).length === 0) return { ok: false, status: 409, error: 'Someone else changed this work order. Refresh and try again.' }

  const hist = await admin.from('work_order_status_history').insert({ work_order_id: id, old_status: from, new_status: status, changed_by: actor.userId })
  if (hist.error) console.warn('[changeWorkOrderStatus] history line not written', hist.error.message)
  return { ok: true, status, history: await loadWorkOrderHistory(admin, id) }
}

/** Add a comment to a work order. */
export async function addWorkOrderComment(
  admin: SupabaseClient,
  actor: WorkOrderActor,
  id: string,
  comment: unknown,
  isInternal: unknown
): Promise<Ok<{ comment: unknown }> | Refusal> {
  const text = clip(comment, COMMENT_MAX)
  if (!text) return { ok: false, status: 400, error: 'Write a comment first' }
  const current = await loadServiceWorkOrder(admin, actor, id)
  if (!current) return { ok: false, status: 404, error: 'Work order not found' }
  const { data, error } = await orgDb(admin, actor.orgId)
    .from('work_order_comments')
    .insert({ work_order_id: id, user_id: actor.userId, comment: text, is_internal: isInternal === true })
    .select('*, user:users(full_name), sub:sub_contractors(company_name)')
    .single()
  if (error || !data) {
    console.error('[addWorkOrderComment]', error?.message)
    return { ok: false, status: 500, error: 'Could not save the comment' }
  }
  return { ok: true, comment: data }
}

/** A job's service work orders (crews/trades are on Schedule & Crews), newest first, with photos of the completed ones. */
export async function listJobWorkOrders(admin: SupabaseClient, orgId: string, jobId: string, projectId: string | null) {
  const db = orgDb(admin, orgId)
  let q = db
    .from('work_orders')
    .select(
      `id, work_order_number, title, work_order_type, status, priority, scheduled_date, created_at, sub_completion_notes, completed_at,
       assigned_user:users!work_orders_assigned_user_id_fkey(full_name),
       assigned_sub:sub_contractors!work_orders_assigned_sub_id_fkey(company_name),
       completed_by_sub:sub_contractors!work_orders_completed_by_sub_id_fkey(company_name)`
    )
    .is('trade', null)
    .order('created_at', { ascending: false })
  q = projectId ? q.or(`job_id.eq.${jobId},project_id.eq.${projectId}`) : q.eq('job_id', jobId)
  const { data, error } = await q
  if (error) throw error
  const rows = (data ?? []) as Array<Record<string, unknown> & { id: string; status: string }>
  const completedIds = rows.filter((w) => w.status === 'completed').map((w) => w.id)
  const photos = new Map<string, unknown[]>()
  if (completedIds.length > 0) {
    const { data: ph, error: phErr } = await db.from('work_order_photos').select('id, work_order_id, photo_type, storage_path').in('work_order_id', completedIds)
    if (phErr) throw phErr
    for (const p of (ph ?? []) as Array<{ work_order_id: string }>) {
      const list = photos.get(p.work_order_id) ?? []
      list.push(p)
      photos.set(p.work_order_id, list)
    }
  }
  return rows.map((w) => ({ ...w, photos: photos.get(w.id) ?? [] }))
}
