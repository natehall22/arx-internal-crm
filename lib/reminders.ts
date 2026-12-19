/**
 * Assignable reminders — the ONE module: the writer (create / done / reopen), the readers (one list function for Today, the
 * record pages and the office view) and the two bells (when assigned, and on the morning it is due).
 *
 * Rules (keep them here, nowhere else):
 *  - `due_on` is a calendar day on the COMPANY's clock (`orgs.timezone`); "today" always comes from `orgTodayYmd`.
 *  - The assignee is any ACTIVE person of the same company. A reminder carries only what its writer typed plus ids — never a
 *    customer's name, phone or address — so a person who cannot open the record still sees only that text, and the link opens
 *    the record through its own access rules.
 *  - A person sees reminders assigned to them or made by them; owner / admin / operations (`canSeeAllReminders`) see everyone's.
 *  - A PRIVATE reminder (`is_private`, migration 202612190050) is seen only by its maker, its assignee and `visible_user_ids`;
 *    `canSeeAllReminders` does NOT override it. ONE rule: `canReadReminder`, applied by every reader in this file. Only the maker
 *    changes privacy / viewers. Before the migration the columns are missing: every reader falls back to "not private".
 *    Its bell and push say only that a private reminder is due, never the text (lock screens).
 *  - Nothing is deleted: done sets `done_at` (and can be undone).
 *  - Each bell rings once: the notification is inserted FIRST (a unique index on reminder id + type makes a second insert a no-op),
 *    then `assigned_notified_at` / `due_notified_at` is set. A failed insert leaves the claim empty, so the next run retries.
 *  - The person who makes a reminder must be able to open the record it is about (`viewerMaySee`); ids must be real UUIDs.
 *  - TIMES (migration 202612190060): a reminder ("task" in the UI) may carry an optional start (`due_time`, wall clock on `due_on`
 *    in the company zone) and length. No time = unscheduled: Today, bells, lists and the record panel behave exactly as before.
 *    A timed open task is written to the ASSIGNEE's connected Google / Outlook calendar (lib/reminder-calendar.ts) and kept in
 *    step on done / reopen / privacy changes. Before the migration every reader falls back without the columns (= untimed).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgTodayYmd } from '@/lib/project-tools/org-today'
import type { ThreadViewer } from '@/lib/threads/visibility'
import { isYmd, reminderCanBecomeVisit } from '@/lib/service-plans'
import { isOwnerProfile } from '@/lib/super-admin'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { wallClockExists } from '@/lib/checkup-booking'
import { normalizeDueTime, parseDueTime, parseDuration, taskTimeLabel } from '@/lib/reminder-time'

export const REMINDER_BODY_MAX = 500
export const REMINDER_VIEWERS_MAX = 50
const LIST_LIMIT = 200

export type ReminderRow = {
  id: string
  body: string
  dueOn: string
  assigneeId: string
  assigneeName: string | null
  createdById: string | null
  createdByName: string | null
  doneAt: string | null
  jobId: string | null
  customerId: string | null
  partnerId: string | null
  propertyId: string | null
  /** Private: only the maker, the assignee and `visibleUserIds` see it. */
  isPrivate: boolean
  visibleUserIds: string[]
  visibleNames: string[]
  /** Optional start, 'HH:MM' wall clock on `dueOn` in the company zone; null = any time that day (unscheduled). */
  dueTime: string | null
  durationMinutes: number | null
}

export type ReminderTarget = { jobId?: string | null; customerId?: string | null; partnerId?: string | null; propertyId?: string | null }
export type ReminderInput = ReminderTarget & { assigneeId: string; dueOn: string; body: string; isPrivate?: boolean; visibleUserIds?: string[]; dueTime?: string | null; durationMinutes?: number | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** True for a well-formed UUID; anything else is a 400, never a database error. */
export const isReminderId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

const COLUMNS = 'id, org_id, body, due_on, assignee_user_id, created_by, done_at, job_id, customer_id, partner_id, property_id'
/** Added by migration 202612190050; every read that selects them falls back without them (`withOptionalCols`). */
const PRIVACY_COLUMNS = 'is_private, visible_user_ids'
/** Added by migration 202612190060 (task times); same fallback. */
const TIME_COLUMNS = 'due_time, duration_minutes'

/** What the read rule needs from a row. A row read without the privacy columns is a normal reminder. */
export type ReminderGate = { org_id?: string | null; assignee_user_id: string; created_by: string | null; is_private?: boolean | null; visible_user_ids?: string[] | null }
export type ReminderReader = { id: string; orgId: string; seesAll: boolean }

/**
 * THE read rule. Another company's row: never. Private: the maker, the assignee and the listed people only — owner / office
 * included in that "only". Normal: the assignee, the maker, or owner / admin / operations (`seesAll`).
 */
export function canReadReminder(r: ReminderGate, viewer: ReminderReader): boolean {
  if (!viewer.id || !viewer.orgId) return false
  if (r.org_id !== undefined && r.org_id !== viewer.orgId) return false
  const mine = r.assignee_user_id === viewer.id || (!!r.created_by && r.created_by === viewer.id)
  if (r.is_private === true) return mine || (Array.isArray(r.visible_user_ids) && r.visible_user_ids.includes(viewer.id))
  return mine || viewer.seesAll
}

type DbError = { code?: string; message?: string } | null | undefined
const privacyMissing = (e: DbError) => isMissingColumn(e, 'is_private') || isMissingColumn(e, 'visible_user_ids')
export const timesMissing = (e: DbError) => isMissingColumn(e, 'due_time') || isMissingColumn(e, 'duration_minutes')

// The column list is a runtime string, so the builder cannot type the rows: callers cast `data`.
type Res = { data: any; error: { code?: string; message?: string } | null }
/** Which optional column groups a read includes. */
export type OptionalCols = { privacy: boolean; time: boolean }
/** `base` plus the optional groups that are on. */
export const withCols = (base: string, o: OptionalCols) => [base, o.privacy ? PRIVACY_COLUMNS : '', o.time ? TIME_COLUMNS : ''].filter(Boolean).join(', ')
/**
 * Run a reminders read with the optional columns (privacy, times); when a migration is not applied yet, run it again without
 * the group the database says is missing (= not private / untimed). Each group is dropped at most once.
 */
export async function withOptionalCols(run: (o: OptionalCols) => PromiseLike<Res>): Promise<Res> {
  const o: OptionalCols = { privacy: true, time: true }
  for (;;) {
    const res = await run({ ...o })
    if (res.error && o.privacy && privacyMissing(res.error)) o.privacy = false
    else if (res.error && o.time && timesMissing(res.error)) o.time = false
    else return res
  }
}

/** One reminder of this company with what the read rule needs (plus `extra` columns), or null. */
async function loadReminderGate<T extends object>(admin: SupabaseClient, orgId: string, id: string, extra: string): Promise<(ReminderGate & T) | null> {
  const db = orgDb(admin, orgId)
  const base = `org_id, assignee_user_id, created_by${extra ? `, ${extra}` : ''}`
  const { data, error } = await withOptionalCols((o) => db.from('reminders').select(withCols(base, { ...o, time: false })).eq('id', id).maybeSingle())
  // A failed read answers like a missing row (fails closed, same as before this check existed).
  if (error) console.error('[reminders] read failed', { id, message: error.message })
  return error ? null : ((data as (ReminderGate & T) | null) ?? null)
}

/** Owner, admin and operations see everyone's reminders; everyone else sees their own (assigned to them or made by them). */
export function canSeeAllReminders(profile: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined): boolean {
  if (!profile) return false
  if (isOwnerProfile(profile)) return true
  return profile.active !== false && ['admin', 'operations'].includes(String(profile.role ?? '').toLowerCase())
}

/** Where a reminder opens: the record it is about (the page applies its own access rules). */
export function reminderHref(r: Pick<ReminderRow, 'jobId' | 'customerId' | 'partnerId'>): string | null {
  if (r.jobId) return `/ops/jobs/${r.jobId}`
  if (r.customerId) return `/customers/${r.customerId}`
  if (r.partnerId) return `/referral-partners/${r.partnerId}`
  return null
}

type Fail = { ok: false; status: number; error: string }

/**
 * Checked BEFORE a visit is made from a reminder: it is this company's, the person may finish it (assignee, maker or office —
 * anything else is "Not found"), it is about a customer / property and not a job or partner, that customer is the one the visit is
 * for, and when the reminder names a property the visit is at that property. A DONE reminder is refused (a stale page or a second
 * person must not make a second visit) unless the request's `oneOffKey` already belongs to a visit of this customer: then it is a
 * retry and gets that same visit back. `alreadyDone` tells the caller not to touch the reminder again.
 */
export async function checkReminderForVisit(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; seesAll: boolean },
  reminderId: unknown,
  visit: { customerId: string; propertyId?: unknown; oneOffKey?: unknown }
): Promise<{ ok: true; alreadyDone: boolean } | Fail> {
  if (!isReminderId(reminderId)) return { ok: false, status: 400, error: 'Not a valid reminder' }
  const db = orgDb(admin, orgId)
  const r = await loadReminderGate<{ job_id: string | null; partner_id: string | null; customer_id: string | null; property_id: string | null; done_at: string | null }>(admin, orgId, reminderId, 'job_id, partner_id, customer_id, property_id, done_at')
  if (!r || !canReadReminder(r, { id: actor.id, orgId, seesAll: actor.seesAll })) return { ok: false, status: 404, error: 'Not found' }
  if (!reminderCanBecomeVisit({ jobId: r.job_id, partnerId: r.partner_id, customerId: r.customer_id, propertyId: r.property_id }, true)) {
    return { ok: false, status: 400, error: 'That reminder can’t become a visit' }
  }
  let owner = r.customer_id
  if (!owner && r.property_id) {
    const { data: p } = await db.from('properties').select('customer_id').eq('id', r.property_id).maybeSingle()
    owner = (p as { customer_id: string | null } | null)?.customer_id ?? null
  }
  if (owner !== visit.customerId) return { ok: false, status: 400, error: 'That reminder is about someone else' }
  if (r.property_id && visit.propertyId !== r.property_id) return { ok: false, status: 400, error: 'That reminder is about another property' }
  if (r.done_at) {
    const key = typeof visit.oneOffKey === 'string' && visit.oneOffKey ? visit.oneOffKey : null
    let retry = false
    if (key) {
      const { data: plan } = await db.from('service_plans').select('id, customer_id').eq('one_off_key', key).maybeSingle()
      retry = (plan as { customer_id: string } | null)?.customer_id === visit.customerId
    }
    if (!retry) return { ok: false, status: 409, error: 'That reminder is already done' }
    return { ok: true, alreadyDone: true }
  }
  return { ok: true, alreadyDone: false }
}

export function parseReminderInput(raw: unknown, today: string): { ok: true; input: ReminderInput } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const body = typeof b.body === 'string' ? b.body.trim() : ''
  if (!body) return { ok: false, status: 400, error: 'Say what to be reminded about' }
  if (body.length > REMINDER_BODY_MAX) return { ok: false, status: 400, error: `Keep it under ${REMINDER_BODY_MAX} characters` }
  const dueOn = b.dueOn
  if (!isYmd(dueOn)) return { ok: false, status: 400, error: 'Pick a day' }
  if (dueOn < today) return { ok: false, status: 400, error: 'Pick today or a day after' }
  const assigneeId = typeof b.assigneeId === 'string' ? b.assigneeId : ''
  if (!isReminderId(assigneeId)) return { ok: false, status: 400, error: 'Pick who to remind' }
  const id = (k: string): string | null | 'bad' => (b[k] === undefined || b[k] === null || b[k] === '' ? null : isReminderId(b[k]) ? (b[k] as string) : 'bad')
  const target = { jobId: id('jobId'), customerId: id('customerId'), partnerId: id('partnerId'), propertyId: id('propertyId') }
  if (Object.values(target).includes('bad')) return { ok: false, status: 400, error: 'That record is not valid' }
  if (!target.jobId && !target.customerId && !target.partnerId && !target.propertyId) return { ok: false, status: 400, error: 'A reminder needs a job, customer or partner' }
  const privacy = parsePrivacy(b)
  if (!privacy.ok) return privacy
  // Optional time + length. No time = unscheduled (any time that day); a length needs a time.
  const dueTime = parseDueTime(b.dueTime)
  if (dueTime === 'bad') return { ok: false, status: 400, error: 'Pick a time like 2:00 PM' }
  const durationMinutes = parseDuration(b.durationMinutes)
  if (durationMinutes === 'bad') return { ok: false, status: 400, error: 'Pick a length between 5 minutes and 24 hours' }
  if (durationMinutes !== null && dueTime === null) return { ok: false, status: 400, error: 'Pick a time first, or leave the length empty' }
  return { ok: true, input: { assigneeId, dueOn, body, ...(target as ReminderTarget), isPrivate: privacy.isPrivate, visibleUserIds: privacy.visibleUserIds, dueTime, durationMinutes } }
}

/** `isPrivate` (boolean, default false) + `visibleUserIds` (UUIDs, max 50; ignored unless private). Pure shape check only. */
export function parsePrivacy(b: Record<string, unknown>): { ok: true; isPrivate: boolean; visibleUserIds: string[] } | Fail {
  if (b.isPrivate !== undefined && b.isPrivate !== null && typeof b.isPrivate !== 'boolean') return { ok: false, status: 400, error: 'Say private or not' }
  const isPrivate = b.isPrivate === true
  if (!isPrivate) return { ok: true, isPrivate: false, visibleUserIds: [] }
  const raw = b.visibleUserIds ?? []
  if (!Array.isArray(raw) || !raw.every(isReminderId)) return { ok: false, status: 400, error: 'Pick people from your company' }
  const ids = Array.from(new Set(raw as string[]))
  if (ids.length > REMINDER_VIEWERS_MAX) return { ok: false, status: 400, error: `Pick at most ${REMINDER_VIEWERS_MAX} people` }
  return { ok: true, isPrivate: true, visibleUserIds: ids }
}

/** The extra readers, checked: every id an ACTIVE person of THIS company (else 400); the maker and assignee are dropped (they always see it). */
async function cleanViewerIds(admin: SupabaseClient, orgId: string, ids: string[], makerId: string, assigneeId: string): Promise<{ ok: true; ids: string[] } | Fail> {
  const wanted = Array.from(new Set(ids)).filter((id) => id !== makerId && id !== assigneeId)
  if (wanted.length === 0) return { ok: true, ids: [] }
  const { data, error } = await orgDb(admin, orgId).from('users').select('id').in('id', wanted).eq('active', true)
  if (error) return { ok: false, status: 500, error: 'Could not check those people' }
  const found = new Set(((data ?? []) as Array<{ id: string }>).map((u) => u.id))
  if (wanted.some((id) => !found.has(id))) return { ok: false, status: 400, error: 'Pick people from your company' }
  return { ok: true, ids: wanted }
}

const NOT_READY: Fail = { ok: false, status: 409, error: 'Private reminders aren’t switched on yet. Ask your admin.' }
const TIMES_NOT_READY: Fail = { ok: false, status: 409, error: 'Task times aren’t switched on yet. Leave the time empty, or ask your admin.' }

/** Are task times available (migration 202612190060 applied)? The composer shows the time fields only then. */
export async function reminderTimesReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('reminders').select('id, due_time, duration_minutes').limit(1)
  return !error
}

async function namesFor(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string | null>> {
  const uniq = Array.from(new Set(ids.filter(Boolean)))
  if (uniq.length === 0) return new Map()
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', uniq)
  return new Map(((data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
}

function toRow(r: Record<string, unknown>, names: Map<string, string | null>): ReminderRow {
  return {
    id: String(r.id),
    body: String(r.body),
    dueOn: String(r.due_on),
    assigneeId: String(r.assignee_user_id),
    assigneeName: names.get(String(r.assignee_user_id)) ?? null,
    createdById: (r.created_by as string | null) ?? null,
    createdByName: r.created_by ? (names.get(String(r.created_by)) ?? null) : null,
    doneAt: (r.done_at as string | null) ?? null,
    jobId: (r.job_id as string | null) ?? null,
    customerId: (r.customer_id as string | null) ?? null,
    partnerId: (r.partner_id as string | null) ?? null,
    propertyId: (r.property_id as string | null) ?? null,
    isPrivate: r.is_private === true,
    visibleUserIds: r.is_private === true && Array.isArray(r.visible_user_ids) ? (r.visible_user_ids as string[]) : [],
    visibleNames: r.is_private === true && Array.isArray(r.visible_user_ids) ? (r.visible_user_ids as string[]).map((id) => names.get(id) ?? 'Someone') : [],
    dueTime: normalizeDueTime(r.due_time),
    durationMinutes: normalizeDueTime(r.due_time) && typeof r.duration_minutes === 'number' ? r.duration_minutes : null,
  }
}

/**
 * The ONE reader. `viewer` narrows to what that person may see; `all: true` (office — callers pass it only for `canSeeAllReminders`)
 * lifts it for normal reminders, never for private ones. The database pre-filters (so the limit counts visible rows) and
 * `canReadReminder` decides. Open first, by day; done last.
 */
export async function listReminders(
  admin: SupabaseClient,
  orgId: string,
  o: { viewerId: string; all?: boolean; assigneeId?: string; target?: ReminderTarget; includeDone?: boolean; dueOnOrBefore?: string; dueOnOrAfter?: string; limit?: number }
): Promise<ReminderRow[]> {
  // The id goes into a PostgREST filter string: it must be a plain UUID.
  if (!isReminderId(o.viewerId)) throw new Error('listReminders: viewerId is not a UUID')
  const v = o.viewerId
  const { data, error } = await withOptionalCols((cols) => {
    const withPrivacy = cols.privacy
    let q = orgDb(admin, orgId).from('reminders').select(withCols(COLUMNS, cols))
    if (!o.includeDone) q = q.is('done_at', null)
    if (o.assigneeId) q = q.eq('assignee_user_id', o.assigneeId)
    const mine = `assignee_user_id.eq.${v},created_by.eq.${v}`
    const listed = withPrivacy ? `,visible_user_ids.cs.{${v}}` : ''
    if (!o.all) q = q.or(`${mine}${listed}`)
    else if (withPrivacy) q = q.or(`is_private.is.null,is_private.eq.false,${mine}${listed}`)
    if (o.target?.jobId) q = q.eq('job_id', o.target.jobId)
    if (o.target?.customerId) q = q.eq('customer_id', o.target.customerId)
    if (o.target?.partnerId) q = q.eq('partner_id', o.target.partnerId)
    if (o.dueOnOrBefore) q = q.lte('due_on', o.dueOnOrBefore)
    if (o.dueOnOrAfter) q = q.gte('due_on', o.dueOnOrAfter)
    return q.order('due_on', { ascending: true }).order('created_at', { ascending: true }).limit(o.limit ?? LIST_LIMIT)
  })
  if (error) throw error
  const reader: ReminderReader = { id: v, orgId, seesAll: !!o.all }
  const rows = ((data ?? []) as Array<Record<string, unknown>>).filter((r) => canReadReminder(r as unknown as ReminderGate, reader))
  const names = await namesFor(admin, orgId, rows.flatMap((r) => [String(r.assignee_user_id), r.created_by ? String(r.created_by) : '', ...(r.is_private === true && Array.isArray(r.visible_user_ids) ? (r.visible_user_ids as string[]) : [])]))
  const out = rows.map((r) => toRow(r, names))
  // Open first (already by day), done after. Within a day the order the database gave is kept (unscheduled tasks unchanged).
  return out.sort((a, b) => Number(!!a.doneAt) - Number(!!b.doneAt))
}

/** Is this person an active member of the company? (The assignee list is the whole company.) */
async function activeMember(admin: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  const { data } = await orgDb(admin, orgId).from('users').select('id').eq('id', userId).eq('active', true).maybeSingle()
  return !!data
}

/** Every id the reminder names must be this company's row. */
async function targetsExist(admin: SupabaseClient, orgId: string, t: ReminderTarget): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const checks: Array<[string, string | null | undefined]> = [['production_jobs', t.jobId], ['customers', t.customerId], ['referral_partners', t.partnerId], ['properties', t.propertyId]]
  for (const [table, id] of checks) {
    if (!id) continue
    const { data } = await db.from(table).select('id').eq('id', id).maybeSingle()
    if (!data) return false
  }
  return true
}

/**
 * The person making a reminder must be able to open the record it names — the same rules as the record's own page, so a reminder
 * can never be used to probe or attach to a record they cannot see. Job = the job board (owner / admin / job-board people);
 * customer (and a property, through its customer) = `resolveCustomerAccess`; a referral partner is visible to everyone in the
 * company (phone / email are redacted by the partner pages themselves).
 */
export async function viewerMaySee(admin: SupabaseClient, viewer: ThreadViewer, t: ReminderTarget): Promise<boolean> {
  if (t.jobId && !(viewer.ownerLike || viewer.jobBoard)) return false
  const customerIds = new Set<string>()
  if (t.customerId) customerIds.add(t.customerId)
  if (t.propertyId) {
    const { data } = await orgDb(admin, viewer.orgId).from('properties').select('customer_id').eq('id', t.propertyId).maybeSingle()
    const cid = (data as { customer_id: string | null } | null)?.customer_id
    if (!cid) return false
    customerIds.add(cid)
  }
  // Loaded when needed: this module is imported by lib/today.ts, which must not drag the thread / route stack into every page and test.
  const { resolveCustomerAccess } = await import('@/lib/customer-file/customer-access')
  for (const cid of Array.from(customerIds)) {
    const access = await resolveCustomerAccess(admin, viewer, cid)
    if (!access?.read) return false
  }
  return true
}

/** A private reminder's bell / push never carries its text (push shows on a lock screen): only that one is due. */
export function bellText(r: { body: string; isPrivate?: boolean; dueTime?: string | null }, dueOn: string, today: string): string {
  const when = dueOn === today ? 'Due today' : dueOn < today ? `Overdue (was due ${dueOn})` : `Due ${dueOn}`
  // A timed task says its time ("Due today at 2:00 PM"); an unscheduled one reads exactly as before.
  const at = r.dueTime ? ` at ${taskTimeLabel(r.dueTime)}` : ''
  return `${when}${at}: ${r.isPrivate ? 'a private reminder. Open it to read.' : r.body}`.slice(0, 200)
}

/**
 * Ring one bell (+ push). The notification goes in FIRST: the unique index (reminder id + type) turns a second insert into a
 * no-op, and only then is the claim column set — so a failed insert is retried on the next run instead of being lost, and a
 * crash between the two cannot ring twice. A reminder that was due on an earlier day says "overdue", never "due today".
 */
async function ring(admin: SupabaseClient, orgId: string, r: { id: string; assigneeId: string; body: string; dueOn: string; jobId: string | null; customerId: string | null; partnerId: string | null; isPrivate: boolean; dueTime?: string | null }, kind: 'assigned' | 'due', actor: { id: string; name: string | null } | null, today: string): Promise<boolean> {
  const column = kind === 'assigned' ? 'assigned_notified_at' : 'due_notified_at'
  const link = reminderHref(r) ?? '/today'
  const title = kind === 'assigned' ? `${actor?.name ?? 'Someone'} set a reminder for you` : r.dueOn < today ? 'Reminder overdue' : 'Reminder due today'
  const db = orgDb(admin, orgId)
  const { error } = await db.from('notifications').insert({
    recipient_user_id: r.assigneeId,
    actor_user_id: actor?.id ?? null,
    type: kind === 'assigned' ? 'reminder_assigned' : 'reminder_due',
    title,
    body: bellText(r, r.dueOn, today),
    link_url: link,
    data: { reminder_id: r.id },
  })
  const alreadyRung = error?.code === '23505'
  if (error && !alreadyRung) {
    console.error('[reminders] bell failed', { reminderId: r.id, message: error.message })
    return false
  }
  const { error: claimError } = await db.from('reminders').update({ [column]: new Date().toISOString() }).eq('id', r.id).is(column, null)
  if (claimError) console.error('[reminders] bell claim failed', { reminderId: r.id, message: claimError.message })
  if (alreadyRung) return false
  // Loaded when needed: the push module pulls in a JWT library that lib/today.ts (which imports this file) must not drag into every page and test.
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  sendPushToUserBackground(r.assigneeId, title, bellText(r, r.dueOn, today), { type: `reminder_${kind}`, url: link })
  return true
}

/** The ONE creator. Returns the new reminder; the assignee gets a bell unless they set it for themselves. */
export async function createReminder(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; name: string | null; viewer: ThreadViewer },
  input: ReminderInput,
  now = new Date()
): Promise<{ ok: true; reminder: ReminderRow } | Fail> {
  const today = await orgTodayYmd(admin, orgId, now)
  const parsed = parseReminderInput(input, today)
  if (!parsed.ok) return parsed
  const i = parsed.input
  // A time the company's clock skips (2:30 AM on the spring-forward day) does not exist: refuse it rather than guess.
  if (i.dueTime && !wallClockExists(i.dueOn, i.dueTime, await loadOrgTimeZone(admin, orgId))) return { ok: false, status: 400, error: 'That time doesn’t exist that day (the clocks change). Pick another time.' }
  if (!(await activeMember(admin, orgId, i.assigneeId))) return { ok: false, status: 400, error: 'Pick someone from your company' }
  let viewers: string[] = []
  if (i.isPrivate) {
    const cleaned = await cleanViewerIds(admin, orgId, i.visibleUserIds ?? [], actor.id, i.assigneeId)
    if (!cleaned.ok) return cleaned
    viewers = cleaned.ids
  }
  if (!(await targetsExist(admin, orgId, i))) return { ok: false, status: 404, error: 'Not found' }
  // Same answer as a missing record, so existence is not leaked.
  if (!(await viewerMaySee(admin, actor.viewer, i))) return { ok: false, status: 404, error: 'Not found' }
  const { data, error } = await orgDb(admin, orgId)
    .from('reminders')
    .insert({
      created_by: actor.id,
      assignee_user_id: i.assigneeId,
      due_on: i.dueOn,
      body: i.body,
      job_id: i.jobId ?? null,
      customer_id: i.customerId ?? null,
      partner_id: i.partnerId ?? null,
      property_id: i.propertyId ?? null,
      // The privacy columns are written only for a private one, so a normal reminder saves before the migration too.
      ...(i.isPrivate ? { is_private: true, visible_user_ids: viewers.length ? viewers : null } : {}),
      // Same for the time columns: an unscheduled task writes exactly the row it always did.
      ...(i.dueTime ? { due_time: i.dueTime, duration_minutes: i.durationMinutes ?? null } : {}),
      // Setting one for yourself needs no bell.
      ...(i.assigneeId === actor.id ? { assigned_notified_at: now.toISOString() } : {}),
    })
    .select(COLUMNS)
    .single()
  if (error || !data) {
    if (privacyMissing(error)) return NOT_READY
    if (timesMissing(error)) return TIMES_NOT_READY
    console.error('[reminders] create failed', error?.message)
    return { ok: false, status: 500, error: 'Could not save the reminder' }
  }
  const names = await namesFor(admin, orgId, [i.assigneeId, actor.id, ...viewers])
  const reminder = toRow({ ...(data as Record<string, unknown>), ...(i.isPrivate ? { is_private: true, visible_user_ids: viewers } : {}), ...(i.dueTime ? { due_time: i.dueTime, duration_minutes: i.durationMinutes ?? null } : {}) }, names)
  if (i.assigneeId !== actor.id) await ring(admin, orgId, reminder, 'assigned', actor, today).catch((e) => console.error('[reminders] assign bell failed', e))
  if (reminder.dueTime) await syncCalendar(admin, orgId, reminder.id)
  return { ok: true, reminder }
}

/** How long a save waits for the calendar before answering anyway (the sync keeps going; the task is already saved). */
export const CALENDAR_SYNC_WAIT_MS = 4000

/**
 * Keep the assignee's calendar in step (lib/reminder-calendar.ts, which reuses the ONE calendar client). Runs AFTER the task's own
 * write is committed and never fails the save: a calendar problem is logged and the task stands. Waits at most
 * CALENDAR_SYNC_WAIT_MS, so a slow provider cannot hold the response until the person retries (a retry would make a second task).
 * Loaded when needed (the calendar stack must not ride into lib/today.ts).
 */
async function syncCalendar(admin: SupabaseClient, orgId: string, reminderId: string, waitMs = CALENDAR_SYNC_WAIT_MS): Promise<void> {
  const run = (async () => {
    const { syncReminderCalendar } = await import('@/lib/reminder-calendar')
    await syncReminderCalendar(admin, orgId, reminderId)
  })().catch((e) => console.error('[reminders] calendar sync failed', { reminderId, message: e instanceof Error ? e.message : String(e) }))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), waitMs) })
  const first = await Promise.race([run.then(() => 'done' as const), late])
  if (timer) clearTimeout(timer)
  if (first === 'late') console.warn('[reminders] calendar sync still running after the save answered', { reminderId })
}

/** Mark done / reopen. The assignee, the one who made it, or the office. */
export async function setReminderDone(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; seesAll: boolean },
  reminderId: string,
  done: boolean
): Promise<{ ok: true } | Fail> {
  const db = orgDb(admin, orgId)
  if (!isReminderId(reminderId)) return { ok: false, status: 400, error: 'Not a valid reminder' }
  const row = await loadReminderGate(admin, orgId, reminderId, '')
  // Not yours (or private and you are not on it) = the same answer as not found.
  if (!row || !canReadReminder(row, { id: actor.id, orgId, seesAll: actor.seesAll })) return { ok: false, status: 404, error: 'Not found' }
  const { error } = await db
    .from('reminders')
    .update({ done_at: done ? new Date().toISOString() : null, done_by: done ? actor.id : null, updated_at: new Date().toISOString() })
    .eq('id', reminderId)
  if (error) return { ok: false, status: 500, error: 'Could not save' }
  // Done removes the calendar event, reopen puts it back (timed tasks only; untimed ones never had one).
  await syncCalendar(admin, orgId, reminderId)
  return { ok: true }
}

/**
 * Change who sees a reminder: private on / off and the extra readers. Only the person who made it (a reader who did not make it
 * gets 403; anyone else 404). A normal reminder keeps no list. Before the migration: plain 409.
 */
export async function setReminderPrivacy(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; seesAll: boolean },
  reminderId: string,
  raw: { isPrivate?: unknown; visibleUserIds?: unknown }
): Promise<{ ok: true; isPrivate: boolean; visibleUserIds: string[] } | Fail> {
  if (!isReminderId(reminderId)) return { ok: false, status: 400, error: 'Not a valid reminder' }
  if (typeof raw.isPrivate !== 'boolean') return { ok: false, status: 400, error: 'Say private or not' }
  const parsed = parsePrivacy(raw as Record<string, unknown>)
  if (!parsed.ok) return parsed
  const row = await loadReminderGate(admin, orgId, reminderId, '')
  if (!row || !canReadReminder(row, { id: actor.id, orgId, seesAll: actor.seesAll })) return { ok: false, status: 404, error: 'Not found' }
  if (row.created_by !== actor.id) return { ok: false, status: 403, error: 'Only the person who made it can change who sees it' }
  let ids: string[] = []
  if (parsed.isPrivate) {
    const cleaned = await cleanViewerIds(admin, orgId, parsed.visibleUserIds, actor.id, row.assignee_user_id)
    if (!cleaned.ok) return cleaned
    ids = cleaned.ids
  }
  const { error } = await orgDb(admin, orgId)
    .from('reminders')
    .update({ is_private: parsed.isPrivate ? true : null, visible_user_ids: parsed.isPrivate && ids.length ? ids : null, updated_at: new Date().toISOString() })
    .eq('id', reminderId)
  if (error) {
    if (privacyMissing(error)) return NOT_READY
    console.error('[reminders] privacy save failed', { reminderId, message: error.message })
    return { ok: false, status: 500, error: 'Could not save' }
  }
  // A calendar event's title follows: "Private task" with no text once private.
  await syncCalendar(admin, orgId, reminderId)
  return { ok: true, isPrivate: parsed.isPrivate, visibleUserIds: ids }
}

/** Morning job: ring "due today" once for every open reminder due on or before today (a missed day still rings once). */
export async function notifyDueReminders(admin: SupabaseClient, orgId: string, now = new Date()): Promise<number> {
  const today = await orgTodayYmd(admin, orgId, now)
  const db = orgDb(admin, orgId)
  // The privacy columns decide only the bell's wording (private = no text); a missing column = normal wording.
  const { data, error } = await withOptionalCols((o) => db
    .from('reminders')
    .select(withCols(COLUMNS, o))
    .is('done_at', null)
    .is('due_notified_at', null)
    .lte('due_on', today)
    .limit(500))
  if (error) throw error
  const rows = (data ?? []) as Array<Record<string, unknown>>
  let rung = 0
  for (const r of rows) {
    const row = toRow(r, new Map())
    if (await ring(admin, orgId, row, 'due', null, today)) rung += 1
  }
  return rung
}
