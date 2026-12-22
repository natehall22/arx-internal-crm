/**
 * Equipment — the ONE server module (service client): readers, the writers (create / edit / hand out / serviced / retire), the
 * service-due Task maker and the Today count. Every write is one function with its permission check and an `ai_audit_log` row
 * (tool `equipment.*`); the screens and any future AI tool call these same functions. Rules: lib/equipment.ts.
 *
 * Before migration 202612220070 the table is missing: readers answer `{ ready: false }`, writers 503 with a plain message, the
 * cron and the Today count do nothing. Nothing here reads money.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createHash } from 'crypto'

import {
  canManageStock,
  firstServiceDue,
  nextServiceDue,
  parseEquipmentInput,
  serviceIsDue,
  serviceTaskBody,
  type EquipmentInput,
  type Fail,
} from '@/lib/equipment'
import { isFieldRoleLike } from '@/lib/permissions'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isYmd } from '@/lib/service-plans'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { isUuid } from '@/lib/uuid'

export const STOCK_NOT_READY: Fail = { ok: false, status: 503, error: 'This needs a database update that has not been applied yet. Ask the office to apply it.' }
const NOT_FOUND: Fail = { ok: false, status: 404, error: 'Not found' }
const MANAGERS_ONLY: Fail = { ok: false, status: 403, error: 'Only owners and the office can change this.' }

export type StockActor = { id: string; orgId: string; manage: boolean }

type ActorProfile = { id: string; org_id: string; role?: string | null; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }

/**
 * Who is acting and whether they manage. The field-role deny runs first: a custom role NAMED Setter / Canvasser / Field Tech is a
 * field role whatever its role slug. A failed custom-role read counts as a field role (fails closed).
 */
export async function resolveStockActor(admin: SupabaseClient, profile: ActorProfile): Promise<StockActor> {
  let fieldRole = isFieldRoleLike({ role: profile.role ?? null })
  if (!fieldRole && profile.custom_role_id) {
    const { data, error } = await admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).eq('org_id', profile.org_id).maybeSingle()
    const cr = data as { name: string | null; display_name: string | null } | null
    fieldRole = error ? true : isFieldRoleLike({ role: profile.role ?? null, customRoleName: cr?.name ?? null, customRoleDisplayName: cr?.display_name ?? null })
  }
  return { id: profile.id, orgId: profile.org_id, manage: canManageStock(profile, fieldRole) }
}

export type EquipmentRow = {
  id: string
  name: string
  kind: string | null
  serial: string | null
  notes: string | null
  holderId: string | null
  holderName: string | null
  serviceEveryDays: number | null
  serviceDueOn: string | null
  lastServicedOn: string | null
  serviceAssigneeId: string | null
  serviceAssigneeName: string | null
  serviceDue: boolean
}

const COLUMNS = 'id, name, kind, serial, notes, holder_user_id, service_every_days, service_due_on, last_serviced_on, service_assignee_user_id, service_task_due_on, active'

type Raw = {
  id: string
  name: string
  kind: string | null
  serial: string | null
  notes: string | null
  holder_user_id: string | null
  service_every_days: number | null
  service_due_on: string | null
  last_serviced_on: string | null
  service_assignee_user_id: string | null
  service_task_due_on: string | null
  active: boolean
}

async function namesFor(admin: SupabaseClient, orgId: string, ids: Array<string | null>): Promise<Map<string, string | null>> {
  const uniq = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (uniq.length === 0) return new Map()
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', uniq)
  return new Map(((data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
}

function toRow(r: Raw, names: Map<string, string | null>, today: string): EquipmentRow {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    serial: r.serial,
    notes: r.notes,
    holderId: r.holder_user_id,
    holderName: r.holder_user_id ? names.get(r.holder_user_id) ?? 'Someone' : null,
    serviceEveryDays: r.service_every_days,
    serviceDueOn: r.service_due_on,
    lastServicedOn: r.last_serviced_on,
    serviceAssigneeId: r.service_assignee_user_id,
    serviceAssigneeName: r.service_assignee_user_id ? names.get(r.service_assignee_user_id) ?? null : null,
    serviceDue: serviceIsDue(r.service_due_on, today),
  }
}

/**
 * The list this person may see: managers every active piece; everyone else (field roles included) only what is assigned to them.
 * Field roles never see the service assignee (an internal office detail) — they get their own pieces' name, type, serial and notes.
 */
export async function listEquipment(admin: SupabaseClient, actor: StockActor, now = new Date()): Promise<{ ready: true; rows: EquipmentRow[]; today: string } | { ready: false }> {
  let q = orgDb(admin, actor.orgId).from('equipment').select(COLUMNS).eq('active', true).order('name', { ascending: true }).limit(500)
  if (!actor.manage) q = q.eq('holder_user_id', actor.id)
  const [{ data, error }, today] = await Promise.all([q, orgTodayYmd(admin, actor.orgId, now)])
  if (error) {
    if (isMissingTable(error)) return { ready: false }
    throw new Error(`equipment list: ${error.message}`)
  }
  const raws = (data ?? []) as Raw[]
  const names = await namesFor(admin, actor.orgId, raws.flatMap((r) => [r.holder_user_id, actor.manage ? r.service_assignee_user_id : null]))
  const rows = raws.map((r) => toRow(r, names, today))
  return { ready: true, today, rows: actor.manage ? rows : rows.map((r) => ({ ...r, serviceAssigneeId: null, serviceAssigneeName: null })) }
}

/** People who can hold equipment or get a service task: active members of this company. */
export async function listStockPeople(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; name: string }>> {
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').eq('active', true).order('full_name', { ascending: true }).limit(500)
  return ((data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => ({ id: u.id, name: u.full_name || 'Unnamed' }))
}

async function audit(admin: SupabaseClient, actor: StockActor, tool: string, ids: string[], detail: string) {
  const { writeAudit } = await import('@/lib/ai-connector/audit')
  // After the change is saved: a failed log line warns and the change stands (lessons: side effects after a commit warn and continue).
  await writeAudit(admin, { orgId: actor.orgId, userId: actor.id, clientId: null, tool, recordIds: ids, result: 'ok', detail }).catch((e) =>
    console.error('[equipment] audit row not written', { tool, error: e instanceof Error ? e.message : e })
  )
}

async function checkPerson(admin: SupabaseClient, orgId: string, id: string | null | undefined): Promise<boolean> {
  if (!id) return true
  const { activeMember } = await import('@/lib/reminders')
  return activeMember(admin, orgId, id)
}

async function loadOne(admin: SupabaseClient, orgId: string, id: string): Promise<{ row: Raw | null } | Fail> {
  if (!isUuid(id)) return NOT_FOUND
  const { data, error } = await orgDb(admin, orgId).from('equipment').select(COLUMNS).eq('id', id).maybeSingle()
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not read that equipment' }
  return { row: (data as Raw | null) ?? null }
}

/** Database columns for the fields sent. */
function columnsFor(v: EquipmentInput): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (v.name !== undefined) out.name = v.name
  if (v.kind !== undefined) out.kind = v.kind
  if (v.serial !== undefined) out.serial = v.serial
  if (v.notes !== undefined) out.notes = v.notes
  if (v.serviceEveryDays !== undefined) out.service_every_days = v.serviceEveryDays
  if (v.serviceDueOn !== undefined) out.service_due_on = v.serviceDueOn
  if (v.serviceAssigneeId !== undefined) out.service_assignee_user_id = v.serviceAssigneeId
  return out
}

export async function createEquipment(admin: SupabaseClient, actor: StockActor, raw: unknown, now = new Date()): Promise<{ ok: true; id: string } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const parsed = parseEquipmentInput(raw, { requireName: true })
  if (!parsed.ok) return parsed
  const v = parsed.value
  const holder = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).holderId : undefined
  if (holder !== undefined && holder !== null && holder !== '' && !isUuid(holder)) return { ok: false, status: 400, error: 'Pick someone from your company' }
  const holderId = typeof holder === 'string' && holder ? holder : null
  if (!(await checkPerson(admin, actor.orgId, holderId)) || !(await checkPerson(admin, actor.orgId, v.serviceAssigneeId))) return { ok: false, status: 400, error: 'Pick someone from your company' }
  const today = await orgTodayYmd(admin, actor.orgId, now)
  const due = firstServiceDue(today, v.serviceEveryDays, v.serviceDueOn)
  const row = {
    ...columnsFor(v),
    holder_user_id: holderId,
    service_due_on: due,
    // A schedule needs someone to tell: the person who set it up (owner / office) unless they picked someone.
    service_assignee_user_id: due ? v.serviceAssigneeId ?? actor.id : v.serviceAssigneeId ?? null,
    created_by: actor.id,
  }
  const { data, error } = await orgDb(admin, actor.orgId).from('equipment').insert(row).select('id').single()
  if (error || !data) {
    if (isMissingTable(error)) return STOCK_NOT_READY
    console.error('[equipment] create failed', error?.message)
    return { ok: false, status: 500, error: 'Could not save the equipment' }
  }
  const id = (data as { id: string }).id
  await audit(admin, actor, 'equipment.create', [id], 'Equipment added')
  return { ok: true, id }
}

export async function updateEquipment(admin: SupabaseClient, actor: StockActor, id: string, raw: unknown, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const parsed = parseEquipmentInput(raw, { requireName: false })
  if (!parsed.ok) return parsed
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const v = parsed.value
  if (!(await checkPerson(admin, actor.orgId, v.serviceAssigneeId))) return { ok: false, status: 400, error: 'Pick someone from your company' }
  const cols = columnsFor(v)
  // "Every N days" set with no date and none stored: the first service is N days from today.
  if (v.serviceEveryDays && v.serviceDueOn === undefined && !one.row.service_due_on) cols.service_due_on = firstServiceDue(await orgTodayYmd(admin, actor.orgId, now), v.serviceEveryDays, null)
  const willHaveDue = cols.service_due_on !== undefined ? cols.service_due_on : one.row.service_due_on
  // A schedule always has someone to tell: "Me" (empty) = the person saving it.
  if (willHaveDue && (cols.service_assignee_user_id === null || (cols.service_assignee_user_id === undefined && !one.row.service_assignee_user_id))) cols.service_assignee_user_id = actor.id
  if (Object.keys(cols).length === 0) return { ok: false, status: 400, error: 'Nothing to change' }
  const { error } = await orgDb(admin, actor.orgId).from('equipment').update({ ...cols, updated_at: now.toISOString() }).eq('id', id)
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'equipment.update', [id], `Changed: ${Object.keys(cols).join(', ')}`)
  return { ok: true }
}

/** Hand a piece to someone (an active person of this company) or back to the shop (null). */
export async function assignEquipment(admin: SupabaseClient, actor: StockActor, id: string, holderId: unknown, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  if (holderId !== null && !isUuid(holderId)) return { ok: false, status: 400, error: 'Pick someone from your company, or the shop' }
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  if (!(await checkPerson(admin, actor.orgId, holderId))) return { ok: false, status: 400, error: 'Pick someone from your company, or the shop' }
  const { error } = await orgDb(admin, actor.orgId).from('equipment').update({ holder_user_id: holderId, updated_at: now.toISOString() }).eq('id', id)
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'equipment.assign', holderId ? [id, holderId] : [id], holderId ? 'Handed to a person' : 'Back in the shop')
  return { ok: true }
}

/**
 * Service done on `servicedOn` (default today, never in the future). Every N days → the next due day moves on; a one-off date clears.
 * Conditional on the due day the person saw, so a double tap or two people tapping moves it once.
 */
export async function markEquipmentServiced(admin: SupabaseClient, actor: StockActor, id: string, servicedOn: unknown, now = new Date()): Promise<{ ok: true; nextDue: string | null } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const today = await orgTodayYmd(admin, actor.orgId, now)
  const day = servicedOn === undefined || servicedOn === null || servicedOn === '' ? today : servicedOn
  if (!isYmd(day)) return { ok: false, status: 400, error: 'Pick the day it was serviced' }
  if (day > today) return { ok: false, status: 400, error: 'Pick today or an earlier day' }
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const nextDue = nextServiceDue(day, one.row.service_every_days)
  let q = orgDb(admin, actor.orgId).from('equipment').update({ last_serviced_on: day, service_due_on: nextDue, updated_at: now.toISOString() }).eq('id', id)
  q = one.row.service_due_on ? q.eq('service_due_on', one.row.service_due_on) : q.is('service_due_on', null)
  const { data, error } = await q.select('id')
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not save the change' }
  if (!data || (data as unknown[]).length === 0) return { ok: false, status: 409, error: 'Someone changed this a moment ago. Look again.' }
  await audit(admin, actor, 'equipment.serviced', [id], `Serviced ${day}${nextDue ? `, next ${nextDue}` : ''}`)
  return { ok: true, nextDue }
}

/** Retire (never deleted): it leaves every list and stops making service tasks. */
export async function retireEquipment(admin: SupabaseClient, actor: StockActor, id: string, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const { error } = await orgDb(admin, actor.orgId).from('equipment').update({ active: false, updated_at: now.toISOString() }).eq('id', id)
  if (error) return { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'equipment.retire', [id], 'Retired')
  return { ok: true }
}

/** Equipment with service due today or overdue (Today's "Needs you"). null = could not be read (or not applied yet). */
export async function countEquipmentServiceDue(admin: SupabaseClient, orgId: string, today: string): Promise<number | null> {
  const { count, error } = await orgDb(admin, orgId).from('equipment').select('id', { count: 'exact', head: true }).eq('active', true).lte('service_due_on', today)
  return error ? null : count ?? 0
}

/** The Task id for one piece's one due day: the same inputs always give the same id, so a second insert can never make a second Task. */
export function serviceTaskId(orgId: string, equipmentId: string, dueOn: string): string {
  const h = createHash('sha256').update(`equipment-service:${orgId}:${equipmentId}:${dueOn}`).digest('hex')
  // Shaped as a v4-style UUID (version and variant bits set) so it is a valid uuid for the column.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`
}

/** Who gets the Task: the piece's service person while active, else the company's first active owner / admin. */
async function serviceAssignee(admin: SupabaseClient, orgId: string, chosen: string | null): Promise<{ id: string; full_name: string | null; role: string } | null> {
  const db = orgDb(admin, orgId)
  if (chosen) {
    const { data } = await db.from('users').select('id, full_name, role').eq('id', chosen).eq('active', true).maybeSingle()
    if (data) return data as { id: string; full_name: string | null; role: string }
  }
  const { data } = await db.from('users').select('id, full_name, role').eq('active', true).in('role', ['owner', 'admin']).order('created_at', { ascending: true }).limit(1)
  return ((data ?? []) as Array<{ id: string; full_name: string | null; role: string }>)[0] ?? null
}

export type ServiceTaskSummary = { made: number; skipped: number }

/**
 * Service that has come due becomes ONE Task (the existing reminders system, `createReminder`) for the piece's service person.
 * Idempotent, run every morning (and safe to re-run): the piece is CLAIMED for that due day first (conditional update on
 * `service_task_due_on`), and the Task id is derived from (company, piece, due day), so a re-run, a second server or a lost race
 * never makes a second Task for the same due day. A failed Task releases the claim so the next run tries again.
 * The Task is due today when the service day has passed (Tasks cannot be set in the past).
 */
export async function ensureEquipmentServiceTasks(admin: SupabaseClient, orgId: string, now = new Date()): Promise<ServiceTaskSummary> {
  const summary: ServiceTaskSummary = { made: 0, skipped: 0 }
  const db = orgDb(admin, orgId)
  const today = await orgTodayYmd(admin, orgId, now)
  const { data, error } = await db.from('equipment').select('id, name, service_due_on, service_task_due_on, service_assignee_user_id').eq('active', true).lte('service_due_on', today).limit(500)
  if (error) {
    if (isMissingTable(error)) return summary
    throw new Error(`equipment service: ${error.message}`)
  }
  const { createReminder } = await import('@/lib/reminders')
  for (const p of (data ?? []) as Array<{ id: string; name: string; service_due_on: string; service_task_due_on: string | null; service_assignee_user_id: string | null }>) {
    if (p.service_task_due_on === p.service_due_on) continue
    const person = await serviceAssignee(admin, orgId, p.service_assignee_user_id)
    if (!person) {
      summary.skipped++
      continue
    }
    const taskId = serviceTaskId(orgId, p.id, p.service_due_on)
    // The claim: only one run gets the row back for this due day.
    let claim = db.from('equipment').update({ service_task_due_on: p.service_due_on }).eq('id', p.id).eq('service_due_on', p.service_due_on)
    claim = p.service_task_due_on ? claim.eq('service_task_due_on', p.service_task_due_on) : claim.is('service_task_due_on', null)
    const { data: claimed, error: claimErr } = await claim.select('id')
    if (claimErr || !claimed || (claimed as unknown[]).length === 0) {
      summary.skipped++
      continue
    }
    // Made already (a run that died after the insert, before its claim stuck): keep the claim, never a second Task.
    const { data: before } = await db.from('reminders').select('id').eq('id', taskId).maybeSingle()
    if (before) {
      await db.from('equipment').update({ service_task_id: taskId }).eq('id', p.id).eq('service_task_due_on', p.service_due_on)
      summary.skipped++
      continue
    }
    // The Task: no record attached (it opens Today), only the piece's name; set by and for the service person (no extra bell).
    const viewer = { userId: person.id, orgId, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false } as never
    const made = await createReminder(
      admin,
      orgId,
      { id: person.id, name: person.full_name, viewer, mayPrivate: false },
      { assigneeId: person.id, dueOn: p.service_due_on < today ? today : p.service_due_on, body: serviceTaskBody(p.name) },
      now,
      { id: taskId }
    )
    if (made.ok) {
      summary.made++
      await db.from('equipment').update({ service_task_id: taskId }).eq('id', p.id).eq('service_task_due_on', p.service_due_on)
      continue
    }
    // Already there (two runs racing past the check above): keep the claim.
    const { data: existing } = await db.from('reminders').select('id').eq('id', taskId).maybeSingle()
    if (existing) {
      await db.from('equipment').update({ service_task_id: taskId }).eq('id', p.id).eq('service_task_due_on', p.service_due_on)
      summary.skipped++
      continue
    }
    console.error('[equipment] service task not made', { orgId, equipmentId: p.id, error: made.error })
    // Release the claim so the next run tries again (only if it is still ours).
    let release = db.from('equipment').update({ service_task_due_on: p.service_task_due_on }).eq('id', p.id).eq('service_task_due_on', p.service_due_on)
    release = release.eq('service_due_on', p.service_due_on)
    await release
    summary.skipped++
  }
  return summary
}
