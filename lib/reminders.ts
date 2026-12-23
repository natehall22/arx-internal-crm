/**
 * Assignable reminders — the ONE module: the writer (create / done / reopen), the readers (one list function for Today, the
 * record pages and the office view) and the two bells (when assigned, and on the morning it is due).
 *
 * Rules (keep them here, nowhere else):
 *  - `due_on` is a calendar day on the COMPANY's clock (`orgs.timezone`); "today" always comes from `orgTodayYmd`.
 *  - The assignee is any ACTIVE person of the same company. A reminder carries only what its writer typed plus ids — never a
 *    customer's name, phone or address — so a person who cannot open the record still sees only that text, and the link opens
 *    the record through its own access rules.
 *    ONE owner-approved exception (2026-12-21): a canvass pin follow-up (lib/pin-follow-up.ts, `lead_id`) reads
 *    "Follow up: <address> — <note>" so the rep's own calendar shows where to go.
 *  - A person sees reminders assigned to them or made by them; owner / admin / operations (`canSeeAllReminders`) see everyone's.
 *  - A PRIVATE reminder (`is_private`, migration 202612190050) is seen only by its maker, its assignee and `visible_user_ids`;
 *    `canSeeAllReminders` does NOT override it. ONE rule: `canReadReminder`, applied by every reader in this file. Only the maker
 *    changes privacy / viewers, and only an admin or owner may turn privacy ON (`canMakeReminderPrivate`, owner 2026-12-19);
 *    anyone who made a private one may still turn it off. Before the migration the columns are missing: every reader falls back to "not private".
 *    Its bell and push say only that a private reminder is due, never the text (lock screens).
 *  - Nothing is deleted: done sets `done_at` (and can be undone). ONE exception: `cancelReminder`, the sheet's Undo, removes a task its
 *    maker saved moments ago and nobody has touched (audited in `ai_audit_log`, which outlives the row), with its bell.
 *  - Each bell rings once: the notification is inserted FIRST (a unique index on reminder id + type makes a second insert a no-op),
 *    then `assigned_notified_at` / `due_notified_at` is set. A failed insert leaves the claim empty, so the next run retries.
 *  - The person who makes a reminder must be able to open the record it is about (`viewerMaySee`); ids must be real UUIDs. A task
 *    may name no record at all (quick add on Today, 2026-12-19): it opens Today.
 *  - EDIT (`updateReminder`, the ONE editor): text, day, time / length, assignee. The maker, the assignee, or an admin / owner who
 *    can read it. Audited (`reminder_changes`), keeps the calendar in step, and a new assignee gets the assigned bell.
 *  - TIMES (migration 202612190060): a reminder ("task" in the UI) may carry an optional start (`due_time`, wall clock on `due_on`
 *    in the company zone) and length. No time = unscheduled: Today, bells, lists and the record panel behave exactly as before.
 *    A timed open task is written to the ASSIGNEE's connected Google / Outlook calendar (lib/reminder-calendar.ts) and kept in
 *    step on done / reopen / privacy changes. Before the migration every reader falls back without the columns (= untimed).
 */
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { seesCompanyJobBoard, type ThreadViewer } from '@/lib/threads/visibility'
import { isYmd, reminderCanBecomeVisit } from '@/lib/service-plans'
import { isOwnerProfile } from '@/lib/super-admin'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { diffFields } from '@/lib/change-log'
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
  /** The canvass pin (`leads` row) a pin follow-up is about (migration 202612210110); null before it or for any other task. */
  leadId: string | null
}

export type ReminderTarget = { jobId?: string | null; customerId?: string | null; partnerId?: string | null; propertyId?: string | null; leadId?: string | null }
export type ReminderInput = ReminderTarget & { assigneeId: string; dueOn: string; body: string; isPrivate?: boolean; visibleUserIds?: string[]; dueTime?: string | null; durationMinutes?: number | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** True for a well-formed UUID; anything else is a 400, never a database error. */
export const isReminderId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

const COLUMNS = 'id, org_id, body, due_on, assignee_user_id, created_by, done_at, job_id, customer_id, partner_id, property_id'
/** Added by migration 202612190050; every read that selects them falls back without them (`withOptionalCols`). */
const PRIVACY_COLUMNS = 'is_private, visible_user_ids'
/** Added by migration 202612190060 (task times); same fallback. */
const TIME_COLUMNS = 'due_time, duration_minutes'
/** Added by migration 202612210110 (pin follow-ups); same fallback (= linked to no pin). */
const LEAD_COLUMNS = 'lead_id'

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
export const leadMissing = (e: DbError) => isMissingColumn(e, 'lead_id')
/**
 * `reminders.lead_id` seen missing once in this server process: later reads skip it without a second round trip (same per-process
 * cache as `category_limit` in lib/category-scope.ts). A new process re-checks, so it turns on soon after the migration.
 */
let leadColumnMissing = false
export const leadColumnKnownMissing = () => leadColumnMissing
export const noteLeadColumnMissing = () => { leadColumnMissing = true }
/** Test hook. */
export function resetReminderColumnCacheForTests() { leadColumnMissing = false }

// The column list is a runtime string, so the builder cannot type the rows: callers cast `data`.
type Res = { data: any; error: { code?: string; message?: string } | null }
/** Which optional column groups a read includes. */
export type OptionalCols = { privacy: boolean; time: boolean; lead?: boolean }
/** `base` plus the optional groups that are on. */
export const withCols = (base: string, o: OptionalCols) => [base, o.privacy ? PRIVACY_COLUMNS : '', o.time ? TIME_COLUMNS : '', o.lead ? LEAD_COLUMNS : ''].filter(Boolean).join(', ')
/**
 * Run a reminders read with the optional columns (privacy, times); when a migration is not applied yet, run it again without
 * the group the database says is missing (= not private / untimed). Each group is dropped at most once.
 */
export async function withOptionalCols(run: (o: OptionalCols) => PromiseLike<Res>): Promise<Res> {
  const o: OptionalCols = { privacy: true, time: true, lead: !leadColumnMissing }
  for (;;) {
    const res = await run({ ...o })
    if (res.error && o.privacy && privacyMissing(res.error)) o.privacy = false
    else if (res.error && o.time && timesMissing(res.error)) o.time = false
    else if (res.error && o.lead && leadMissing(res.error)) {
      o.lead = false
      leadColumnMissing = true
    }
    else return res
  }
}

/** One reminder of this company with what the read rule needs (plus `extra` columns), or null. */
async function loadReminderGate<T extends object>(admin: SupabaseClient, orgId: string, id: string, extra: string): Promise<(ReminderGate & T) | null> {
  const db = orgDb(admin, orgId)
  const base = `org_id, assignee_user_id, created_by${extra ? `, ${extra}` : ''}`
  const { data, error } = await withOptionalCols((o) => db.from('reminders').select(withCols(base, { ...o, time: false, lead: false })).eq('id', id).maybeSingle())
  // A failed read answers like a missing row (fails closed, same as before this check existed).
  if (error) console.error('[reminders] read failed', { id, message: error.message })
  return error ? null : ((data as (ReminderGate & T) | null) ?? null)
}

/**
 * Only admins and owners may make a task private (owner decision 2026-12-19). Owner = `isOwnerProfile` (super admin or the owner
 * role); admin = the admin role. Operations, managers and everyone else: no Private toggle, and the server refuses (403).
 */
export function canMakeReminderPrivate(profile: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined): boolean {
  if (!profile || profile.active === false) return false
  return isOwnerProfile(profile) || isOrgSuperuserRoleSlug(profile.role)
}

/** Owner, admin and operations see everyone's reminders; everyone else sees their own (assigned to them or made by them). */
export function canSeeAllReminders(profile: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined): boolean {
  if (!profile) return false
  if (isOwnerProfile(profile)) return true
  return profile.active !== false && ['admin', 'operations'].includes(String(profile.role ?? '').toLowerCase())
}

/** Where a reminder opens: the record it is about (the page applies its own access rules). A pin follow-up opens the pin on the canvass map. */
export function reminderHref(r: Pick<ReminderRow, 'jobId' | 'customerId' | 'partnerId'> & { leadId?: string | null }): string | null {
  if (r.leadId) return `/canvass?lead=${r.leadId}`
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
  // `leadId` is NOT read here: only the pin follow-up tool (lib/pin-follow-up.ts) links a task to a pin (createReminder `extra`).
  const target = { jobId: id('jobId'), customerId: id('customerId'), partnerId: id('partnerId'), propertyId: id('propertyId') }
  if (Object.values(target).includes('bad')) return { ok: false, status: 400, error: 'That record is not valid' }
  // No record is fine (a plain task from Today): it opens Today.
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

const ONLY_ADMINS_PRIVATE: Fail = { ok: false, status: 403, error: 'Only an admin or owner can make a task private' }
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
    leadId: (r.lead_id as string | null) ?? null,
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
    // A pin's follow-ups: before migration 202612210110 no task is linked to a pin, so the answer is none.
    if (o.target?.leadId) q = cols.lead ? q.eq('lead_id', o.target.leadId) : q.eq('id', '00000000-0000-0000-0000-000000000000')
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

/** Is this person an active member of the company? (The assignee list is the whole company; also equipment holders.) */
export async function activeMember(admin: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  const { data } = await orgDb(admin, orgId).from('users').select('id').eq('id', userId).eq('active', true).maybeSingle()
  return !!data
}

/** Every id the reminder names must be this company's row. */
async function targetsExist(admin: SupabaseClient, orgId: string, t: ReminderTarget): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const checks: Array<[string, string | null | undefined]> = [['production_jobs', t.jobId], ['customers', t.customerId], ['referral_partners', t.partnerId], ['properties', t.propertyId], ['leads', t.leadId]]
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
  if (t.jobId && !seesCompanyJobBoard(viewer)) return false
  // A canvass pin: the map's own rule for one pin (company, category limit, pin visibility / work areas).
  if (t.leadId) {
    const { canvassPinVisibleTo } = await import('@/lib/canvass-pin-access')
    if (!(await canvassPinVisibleTo(admin, viewer.orgId, viewer.userId, t.leadId))) return false
  }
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
async function ring(admin: SupabaseClient, orgId: string, r: { id: string; assigneeId: string; body: string; dueOn: string; jobId: string | null; customerId: string | null; partnerId: string | null; isPrivate: boolean; dueTime?: string | null }, kind: 'assigned' | 'due' | 'reassigned', actor: { id: string; name: string | null } | null, today: string): Promise<boolean> {
  const link = reminderHref(r) ?? '/today'
  const title = kind === 'due' ? (r.dueOn < today ? 'Reminder overdue' : 'Reminder due today') : `${actor?.name ?? 'Someone'} set a reminder for you`
  const db = orgDb(admin, orgId)
  // A task handed to someone new: its own type (the once-index covers only the first assignee's bell). The edit that sets the new
  // assignee is a conditional update, so a double tap or a second tab rings once; the claim column is written by that edit.
  if (kind === 'reassigned') {
    const { error } = await db.from('notifications').insert({ recipient_user_id: r.assigneeId, actor_user_id: actor?.id ?? null, type: 'reminder_reassigned', title, body: bellText(r, r.dueOn, today), link_url: link, data: { reminder_id: r.id } })
    if (error) {
      console.error('[reminders] bell failed', { reminderId: r.id, message: error.message })
      return false
    }
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    sendPushToUserBackground(r.assigneeId, title, bellText(r, r.dueOn, today), { type: 'reminder_assigned', url: link })
    return true
  }
  const column = kind === 'assigned' ? 'assigned_notified_at' : 'due_notified_at'
  const { error } = await db.from('notifications').insert({
    recipient_user_id: r.assigneeId,
    actor_user_id: actor?.id ?? null,
    type: kind === 'assigned' ? 'reminder_assigned' : 'reminder_due',
    title,
    body: bellText(r, r.dueOn, today),
    link_url: link,
    // `due_on`: which day this bell was for (a task moved later rings again on its new day).
    data: kind === 'due' ? { reminder_id: r.id, due_on: r.dueOn } : { reminder_id: r.id },
  })
  const alreadyRung = error?.code === '23505'
  if (error && !alreadyRung) {
    console.error('[reminders] bell failed', { reminderId: r.id, message: error.message })
    return false
  }
  const { error: claimError } = await db.from('reminders').update({ [column]: new Date().toISOString() }).eq('id', r.id).is(column, null)
  if (claimError) console.error('[reminders] bell claim failed', { reminderId: r.id, message: claimError.message })
  if (alreadyRung) return false
  await pushBell(r.assigneeId, title, bellText(r, r.dueOn, today), `reminder_${kind}`, link)
  return true
}

async function pushBell(userId: string, title: string, body: string, type: string, url: string): Promise<void> {
  // Loaded when needed: the push module pulls in a JWT library that lib/today.ts (which imports this file) must not drag into every page and test.
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  sendPushToUserBackground(userId, title, body, { type, url })
}

/**
 * `due_notified_at` = this value means "its due bell rang for an EARLIER day and the task was moved later: ring again on the new
 * day". Set only by `updateReminder`; the morning job picks it up beside NULL. Kept on the task row so the bell never has to read
 * `notifications` (recipient-only reads, notifications-recipient-only.test.ts) and so it rings once (the claim below).
 */
export const DUE_RING_AGAIN = '1970-01-01T00:00:00Z'
const isRingAgain = (v: unknown) => typeof v === 'string' && Date.parse(v) === 0

/**
 * The new day's bell for a task that was moved later. The once-index (reminder id + type) would swallow a second 'reminder_due',
 * so it is its own type, claimed FIRST (conditional update from the marker) so a second run or a second worker rings nothing;
 * a failed insert puts the marker back for the next run.
 */
async function ringDueAgain(admin: SupabaseClient, orgId: string, r: { id: string; assigneeId: string; body: string; dueOn: string; jobId: string | null; customerId: string | null; partnerId: string | null; isPrivate: boolean; dueTime?: string | null }, today: string): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const stamp = new Date().toISOString()
  const { data: claimed } = await db.from('reminders').update({ due_notified_at: stamp }).eq('id', r.id).eq('due_notified_at', DUE_RING_AGAIN).select('id')
  if (!claimed || (claimed as unknown[]).length === 0) return false
  const title = r.dueOn < today ? 'Reminder overdue' : 'Reminder due today'
  const link = reminderHref(r) ?? '/today'
  const { error } = await db.from('notifications').insert({ recipient_user_id: r.assigneeId, actor_user_id: null, type: 'reminder_due_again', title, body: bellText(r, r.dueOn, today), link_url: link, data: { reminder_id: r.id, due_on: r.dueOn } })
  if (error) {
    console.error('[reminders] bell failed', { reminderId: r.id, message: error.message })
    await db.from('reminders').update({ due_notified_at: DUE_RING_AGAIN }).eq('id', r.id).eq('due_notified_at', stamp)
    return false
  }
  await pushBell(r.assigneeId, title, bellText(r, r.dueOn, today), 'reminder_due', link)
  return true
}

/** Tool name of the pin follow-up audit row. Written BEFORE its task (lib/pin-follow-up.ts) with record ids [task id, pin id]. */
export const PIN_FOLLOW_UP_AUDIT_TOOL = 'canvass.pin_follow_up'

/**
 * The pin a task is a follow-up for, or null. `lead_id` when the link exists; otherwise the follow-up's audit row, which is
 * written before the task itself, so every pin follow-up has one (including those made before migration 202612210110, or
 * whose pin was since deleted: then the pin check refuses). A failed read is 'error' (callers refuse: fails closed).
 */
async function pinOfFollowUp(admin: SupabaseClient, orgId: string, reminderId: string, leadId: string | null): Promise<string | null | 'error'> {
  if (leadId) return leadId
  const { data, error } = await orgDb(admin, orgId).from('ai_audit_log').select('record_ids').eq('tool', PIN_FOLLOW_UP_AUDIT_TOOL).contains('record_ids', [reminderId]).limit(1)
  if (error) return 'error'
  const ids = ((data ?? []) as Array<{ record_ids: string[] | null }>)[0]?.record_ids ?? null
  if (!ids) return null
  // Record ids are [task id, pin id]; a marker without a pin id still counts as a pin follow-up (refused by the pin check).
  return ids.find((x) => x !== reminderId) ?? '00000000-0000-0000-0000-000000000000'
}

const CREATE_LABELS: Record<string, string> = { created_at: 'Created', assignee_user_id: 'For', due_on: 'Day', job_id: 'Job', customer_id: 'Customer' }

/**
 * The row id for a task a person composed once: their company, themselves and the sheet's own key, hashed. So a repeat of the same
 * save lands on the same row, and nobody can choose (or squat on) another row's id.
 */
export function taskKeyId(orgId: string, actorId: string, key: string): string {
  const h = createHash('sha256').update(`task:${orgId}:${actorId}:${key}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

type ReminderActor = { id: string; name: string | null; viewer: ThreadViewer; mayPrivate?: boolean }

/**
 * Every refusal `createReminder` can give before it writes, with nothing written. Also asked on its own when something else must
 * not happen unless the task can be saved (a note sent together with its task, lib/note-task.ts).
 */
export async function checkReminder(
  admin: SupabaseClient,
  orgId: string,
  actor: ReminderActor,
  input: ReminderInput,
  now = new Date(),
  leadId?: string
): Promise<{ ok: true; today: string; input: ReminderInput; viewers: string[] } | Fail> {
  const today = await orgTodayYmd(admin, orgId, now)
  const parsed = parseReminderInput(input, today)
  if (!parsed.ok) return parsed
  const i: ReminderInput = { ...parsed.input, leadId: leadId && isReminderId(leadId) ? leadId : null }
  if (i.isPrivate && actor.mayPrivate !== true) return ONLY_ADMINS_PRIVATE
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
  return { ok: true, today, input: i, viewers }
}

/** The ONE creator. Returns the new reminder; the assignee gets a bell unless they set it for themselves. */
export async function createReminder(
  admin: SupabaseClient,
  orgId: string,
  actor: ReminderActor,
  input: ReminderInput,
  now = new Date(),
  // Trusted extras from server code only (never passed through from a request body): a pre-made id, and the canvass pin a follow-up
  // is about. `replay`: that id names one composed task (`taskKeyId`), so finding it already saved answers with it.
  extra: { id?: string; leadId?: string; replay?: boolean } = {}
): Promise<{ ok: true; reminder: ReminderRow } | Fail> {
  if (extra.id !== undefined && !isReminderId(extra.id)) return { ok: false, status: 400, error: 'Not a valid reminder' }
  const checked = await checkReminder(admin, orgId, actor, input, now, extra.leadId)
  if (!checked.ok) return checked
  const { today, input: i, viewers } = checked
  const row: Record<string, unknown> = {
    ...(extra.id ? { id: extra.id } : {}),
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
    // The pin link is written only for a pin follow-up (migration 202612210110).
    ...(i.leadId && !leadColumnMissing ? { lead_id: i.leadId } : {}),
  }
  const insert = () => orgDb(admin, orgId).from('reminders').insert(row).select(COLUMNS).single()
  let { data, error } = await insert()
  // Before migration 202612210110 a pin follow-up still saves as a plain task (its text names the house); only the link is lost.
  if (error && row.lead_id && leadMissing(error)) {
    noteLeadColumnMissing()
    delete row.lead_id
    ;({ data, error } = await insert())
  }
  if (error?.code === '23505' && extra.replay && extra.id) {
    // A double tap or a retry: the first request saved it (and rang, synced and audited). Only the maker's own row comes back.
    const { data: had } = await withOptionalCols((o) => orgDb(admin, orgId).from('reminders').select(withCols(COLUMNS, o)).eq('id', extra.id!).eq('created_by', actor.id).maybeSingle())
    if (had) return { ok: true, reminder: toRow(had as Record<string, unknown>, await namesFor(admin, orgId, [i.assigneeId, actor.id])) }
  }
  if (error || !data) {
    if (privacyMissing(error)) return NOT_READY
    if (timesMissing(error)) return TIMES_NOT_READY
    console.error('[reminders] create failed', error?.message)
    return { ok: false, status: 500, error: 'Could not save the reminder' }
  }
  const names = await namesFor(admin, orgId, [i.assigneeId, actor.id, ...viewers])
  const reminder = toRow({ ...(data as Record<string, unknown>), ...(i.isPrivate ? { is_private: true, visible_user_ids: viewers } : {}), ...(i.dueTime ? { due_time: i.dueTime, duration_minutes: i.durationMinutes ?? null } : {}), lead_id: row.lead_id ?? null }, names)
  // Who made it, for whom, for when, on what. Never the text.
  await logReminderChange(admin, orgId, reminder.id, actor.id, diffFields({}, { created_at: now.toISOString(), assignee_user_id: i.assigneeId, due_on: i.dueOn, job_id: i.jobId ?? null, customer_id: i.customerId ?? null }, CREATE_LABELS))
  if (i.assigneeId !== actor.id) await ring(admin, orgId, reminder, 'assigned', actor, today).catch((e) => console.error('[reminders] assign bell failed', e))
  if (reminder.dueTime) await syncCalendar(admin, orgId, reminder.id)
  return { ok: true, reminder }
}

/**
 * Ring the "assigned" bell for a Task a server tool made for someone (a fleet problem): from a crew or a person named `fromName`.
 * The same once-only bell as an assigned Task (unique notification per reminder + type), so a resend never rings twice.
 */
export async function ringAssignedBell(admin: SupabaseClient, orgId: string, reminder: ReminderRow, fromName: string, now = new Date()): Promise<boolean> {
  return ring(admin, orgId, reminder, 'assigned', { id: null as unknown as string, name: fromName }, await orgTodayYmd(admin, orgId, now))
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

/** How long after saving the sheet's Undo may still remove a task (the toast shows for 10 seconds; the rest is slow signal). */
export const UNDO_WINDOW_MS = 60_000
export const CANCEL_AUDIT_TOOL = 'reminders.cancel'

/**
 * Undo of a just-saved task: it never happened. NOT "done" (that would count as completed work). Only its maker, only while it is
 * open, unedited and under `UNDO_WINDOW_MS` old. Audit row first (no audit, no removal), then: calendar event off, row removed,
 * the assignee's bell withdrawn, and the maker's "Waiting on you" item for `fromMessageId` (the note it came from) open again.
 * A push already on a lock screen cannot be taken back.
 */
export async function cancelReminder(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string },
  reminderId: string,
  o: { fromMessageId?: string | null } = {},
  now = new Date()
): Promise<{ ok: true } | Fail> {
  if (!isReminderId(reminderId)) return { ok: false, status: 400, error: 'Not a valid reminder' }
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('reminders').select('id, assignee_user_id, created_by, done_at, created_at, updated_at').eq('id', reminderId).maybeSingle()
  if (error) return { ok: false, status: 500, error: 'Could not undo' }
  const row = data as { assignee_user_id: string; created_by: string | null; done_at: string | null; created_at: string; updated_at: string } | null
  if (!row || row.created_by !== actor.id) return { ok: false, status: 404, error: 'Not found' }
  const tooLate: Fail = { ok: false, status: 409, error: 'Too late to undo. Open the task to change it.' }
  const age = now.getTime() - Date.parse(row.created_at)
  if (row.done_at || Date.parse(row.updated_at) !== Date.parse(row.created_at) || !(age <= UNDO_WINDOW_MS)) return tooLate
  try {
    const { writeAudit } = await import('@/lib/ai-connector/audit')
    await writeAudit(admin, { orgId, userId: actor.id, clientId: null, tool: CANCEL_AUDIT_TOOL, recordIds: [reminderId, row.assignee_user_id], result: 'ok', detail: 'Task removed with Undo' })
  } catch (e) {
    console.error('[reminders] cancel not audited, task kept', { reminderId, message: e instanceof Error ? e.message : String(e) })
    return { ok: false, status: 503, error: 'Could not undo. Try again.' }
  }
  // Claim it (conditional on still untouched): done for a moment, so the calendar sync takes the event off and no bell job picks it up.
  const stamp = now.toISOString()
  const { data: claimed, error: claimError } = await db.from('reminders').update({ done_at: stamp }).eq('id', reminderId).is('done_at', null).eq('updated_at', row.updated_at).select('id')
  if (claimError) return { ok: false, status: 500, error: 'Could not undo' }
  if (!claimed || (claimed as unknown[]).length === 0) return tooLate
  await syncCalendar(admin, orgId, reminderId)
  const { error: removeError } = await db.from('reminders').delete().eq('id', reminderId).eq('done_at', stamp)
  if (removeError) {
    console.error('[reminders] cancel failed', { reminderId, message: removeError.message })
    await db.from('reminders').update({ done_at: null }).eq('id', reminderId).eq('done_at', stamp)
    await syncCalendar(admin, orgId, reminderId)
    return { ok: false, status: 500, error: 'Could not undo' }
  }
  if (row.assignee_user_id !== actor.id) {
    const { error: bellError } = await db.from('notifications').delete().eq('recipient_user_id', row.assignee_user_id).contains('data', { reminder_id: reminderId })
    if (bellError) console.error('[reminders] bell not withdrawn', { reminderId, message: bellError.message })
  }
  if (isReminderId(o.fromMessageId)) {
    // Only MY item for that note, and only if it was cleared after this task was saved (a reply / Done sets `resolution`).
    const since = new Date(Date.parse(row.created_at) - 5000).toISOString()
    const { error: waitError } = await db.from('notifications').update({ resolved_at: null }).eq('recipient_user_id', actor.id).eq('activity_id', o.fromMessageId).is('resolution', null).gte('resolved_at', since)
    if (waitError) console.error('[reminders] waiting item not restored', { reminderId, message: waitError.message })
  }
  return { ok: true }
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
  actor: { id: string; seesAll: boolean; mayPrivate?: boolean },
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
  // Turning it (or keeping it) private is admin / owner only; making one public again is open to its maker.
  if (parsed.isPrivate && actor.mayPrivate !== true) return ONLY_ADMINS_PRIVATE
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

/** The fields a task edit may carry. Present = change it; `dueTime: null` (or '') removes the time (and the length). */
export const REMINDER_EDIT_KEYS = ['body', 'dueOn', 'dueTime', 'durationMinutes', 'assigneeId'] as const
export type ReminderEdit = { body?: string; dueOn?: string; dueTime?: string | null; durationMinutes?: number | null; assigneeId?: string }

/** True when a PATCH body asks for an edit (any of REMINDER_EDIT_KEYS present). */
export const isReminderEdit = (b: Record<string, unknown> | null | undefined): boolean => !!b && REMINDER_EDIT_KEYS.some((k) => b[k] !== undefined)

/**
 * Pure shape check of an edit against the task as it stands. A NEW day must be today or later (an overdue task may keep its day
 * while its text changes); a length needs a time, judged on the result (time kept / changed / removed).
 */
export function parseReminderEdit(raw: unknown, today: string, current: { dueOn: string; dueTime: string | null; durationMinutes: number | null }): { ok: true; edit: ReminderEdit; dueTime: string | null; durationMinutes: number | null } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const edit: ReminderEdit = {}
  if (b.body !== undefined) {
    const body = typeof b.body === 'string' ? b.body.trim() : ''
    if (!body) return { ok: false, status: 400, error: 'Say what needs doing' }
    if (body.length > REMINDER_BODY_MAX) return { ok: false, status: 400, error: `Keep it under ${REMINDER_BODY_MAX} characters` }
    edit.body = body
  }
  if (b.dueOn !== undefined) {
    if (!isYmd(b.dueOn)) return { ok: false, status: 400, error: 'Pick a day' }
    if (b.dueOn !== current.dueOn && b.dueOn < today) return { ok: false, status: 400, error: 'Pick today or a day after' }
    edit.dueOn = b.dueOn
  }
  if (b.assigneeId !== undefined) {
    if (!isReminderId(b.assigneeId)) return { ok: false, status: 400, error: 'Pick who it is for' }
    edit.assigneeId = b.assigneeId
  }
  let dueTime = current.dueTime
  let durationMinutes = current.durationMinutes
  if (b.dueTime !== undefined) {
    const t = parseDueTime(b.dueTime)
    if (t === 'bad') return { ok: false, status: 400, error: 'Pick a time like 2:00 PM' }
    edit.dueTime = t
    dueTime = t
    if (t === null) durationMinutes = null
  }
  if (b.durationMinutes !== undefined) {
    const d = parseDuration(b.durationMinutes)
    if (d === 'bad') return { ok: false, status: 400, error: 'Pick a length between 5 minutes and 24 hours' }
    edit.durationMinutes = d
    durationMinutes = d
  }
  if (durationMinutes !== null && dueTime === null) return { ok: false, status: 400, error: 'Pick a time first, or leave the length empty' }
  if (Object.keys(edit).length === 0) return { ok: false, status: 400, error: 'Nothing to change' }
  return { ok: true, edit, dueTime, durationMinutes }
}

const EDIT_LABELS: Record<string, string> = { body: 'Text', due_on: 'Day', due_time: 'Time', duration_minutes: 'Length', assignee_user_id: 'For' }

/**
 * Who changed what on a task: one `reminder_changes` row (migration 202612190080, same `changes` shape as every change log).
 * Before the migration the row cannot be written: the change is logged to the server log by field name (never the text) and the
 * save stands.
 */
async function logReminderChange(admin: SupabaseClient, orgId: string, reminderId: string, actorId: string, changes: ReturnType<typeof diffFields>): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('reminder_changes').insert({ reminder_id: reminderId, changed_by: actorId, changes })
  if (error) console.warn('[reminders] change not audited (table missing?)', { reminderId, actorId, fields: changes.map((c) => c.field), message: error.message })
}

/**
 * THE editor: change a task's text, day, time / length or who it is for. Who: the maker, the assignee, or an admin / owner
 * (`mayEditAll`) — always only if they can read it (`canReadReminder`, so a private task stays with its people; another company's
 * row is "Not found"). A done task must be reopened first. The write is conditional on the row still being open and still having
 * the assignee it was read with (a double tap / second tab cannot ring twice or overwrite a hand-off). Then: audit row, the
 * new assignee's bell (private = no text), and the calendar sync (moves / renames the event, deletes it when the time is removed,
 * and moves it from the old assignee's calendar to the new one's). Unscheduled tasks stay unscheduled unless a time is given.
 */
export async function updateReminder(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; name: string | null; seesAll: boolean; mayEditAll: boolean },
  reminderId: string,
  raw: unknown,
  now = new Date()
): Promise<{ ok: true; reminder: ReminderRow; changed: string[] } | Fail> {
  if (!isReminderId(reminderId)) return { ok: false, status: 400, error: 'Not a valid reminder' }
  const db = orgDb(admin, orgId)
  let timeCols = true
  const { data, error } = await withOptionalCols((o) => {
    timeCols = o.time
    return db.from('reminders').select(withCols(`${COLUMNS}, due_notified_at`, o)).eq('id', reminderId).maybeSingle()
  })
  if (error) console.error('[reminders] read failed', { id: reminderId, message: error.message })
  const row = (error ? null : data) as (Record<string, unknown> & ReminderGate) | null
  if (!row || !canReadReminder(row, { id: actor.id, orgId, seesAll: actor.seesAll })) return { ok: false, status: 404, error: 'Not found' }
  if (row.created_by !== actor.id && row.assignee_user_id !== actor.id && !actor.mayEditAll) return { ok: false, status: 403, error: 'Only the person who made it, the person it’s for, or an admin can change it' }
  if (row.done_at) return { ok: false, status: 409, error: 'It’s done. Reopen it first to change it.' }
  const current = { dueOn: String(row.due_on), dueTime: normalizeDueTime(row.due_time), durationMinutes: typeof row.duration_minutes === 'number' ? row.duration_minutes : null }
  const today = await orgTodayYmd(admin, orgId, now)
  const parsed = parseReminderEdit(raw, today, current)
  if (!parsed.ok) return parsed
  const e = parsed.edit
  if (!timeCols && (parsed.dueTime !== null || parsed.durationMinutes !== null)) return TIMES_NOT_READY
  const dueOn = e.dueOn ?? current.dueOn
  if (parsed.dueTime && !wallClockExists(dueOn, parsed.dueTime, await loadOrgTimeZone(admin, orgId))) return { ok: false, status: 400, error: 'That time doesn’t exist that day (the clocks change). Pick another time.' }
  const oldAssignee = row.assignee_user_id
  if (e.assigneeId && e.assigneeId !== oldAssignee && !(await activeMember(admin, orgId, e.assigneeId))) return { ok: false, status: 400, error: 'Pick someone from your company' }
  // A pin follow-up names the house's address (owner exception, 2026-12-21): it goes only to someone who can see that pin on the map.
  if (e.assigneeId && e.assigneeId !== oldAssignee) {
    const pin = await pinOfFollowUp(admin, orgId, reminderId, (row.lead_id as string | null | undefined) ?? null)
    if (pin === 'error') return { ok: false, status: 503, error: 'Could not check this task. Try again.' }
    if (pin) {
      const { canvassPinVisibleTo } = await import('@/lib/canvass-pin-access')
      if (!(await canvassPinVisibleTo(admin, orgId, e.assigneeId, pin))) return { ok: false, status: 403, error: 'That person can’t see this house on the map, so this follow-up can’t go to them.' }
    }
  }
  // A PRIVATE task is handed off only by its maker or an admin / owner, and only to someone already allowed to read it (the maker
  // or a listed person) — or an admin / owner adds the new person to the list in the same edit (`visibleUserIds`, additions only).
  // Otherwise a hand-off would quietly show private text to someone the maker never chose.
  let addViewers: string[] | null = null
  if (row.is_private === true && e.assigneeId && e.assigneeId !== oldAssignee) {
    if (row.created_by !== actor.id && !actor.mayEditAll) return { ok: false, status: 403, error: 'Only the person who made a private task, or an admin, can hand it to someone else' }
    const listed = Array.isArray(row.visible_user_ids) ? row.visible_user_ids : []
    const rawViewers = (raw as Record<string, unknown> | null)?.visibleUserIds
    if (rawViewers !== undefined && actor.mayEditAll) {
      if (!Array.isArray(rawViewers) || !rawViewers.every(isReminderId)) return { ok: false, status: 400, error: 'Pick people from your company' }
      const wanted = Array.from(new Set(rawViewers as string[]))
      if (listed.some((x) => !wanted.includes(x))) return { ok: false, status: 400, error: 'A hand-off can add people to a private task, not remove them' }
      const added = wanted.filter((x) => !listed.includes(x))
      const cleaned = await cleanViewerIds(admin, orgId, added, '', '')
      if (!cleaned.ok) return cleaned
      addViewers = cleaned.ids
    }
    const allowed = e.assigneeId === row.created_by || listed.includes(e.assigneeId) || (addViewers ?? []).includes(e.assigneeId)
    if (!allowed) return { ok: false, status: 403, error: 'This task is private. Hand it only to someone who can already see it (or an admin adds them first).' }
    if (listed.length + (addViewers?.length ?? 0) > REMINDER_VIEWERS_MAX) return { ok: false, status: 400, error: `Pick at most ${REMINDER_VIEWERS_MAX} people` }
  }

  const before: Record<string, unknown> = { body: row.body, due_on: current.dueOn, assignee_user_id: oldAssignee, ...(timeCols ? { due_time: current.dueTime, duration_minutes: current.durationMinutes } : {}) }
  const after: Record<string, unknown> = {
    ...(e.body !== undefined ? { body: e.body } : {}),
    ...(e.dueOn !== undefined ? { due_on: e.dueOn } : {}),
    ...(e.assigneeId !== undefined ? { assignee_user_id: e.assigneeId } : {}),
    ...(timeCols && (e.dueTime !== undefined || e.durationMinutes !== undefined) ? { due_time: parsed.dueTime, duration_minutes: parsed.durationMinutes } : {}),
  }
  const changes = diffFields(before, after, EDIT_LABELS)
  const reassigned = changes.some((c) => c.field === 'assignee_user_id')
  // The row as it stands after the edit (the editor may no longer read it once they handed it to someone else).
  const asRow = async (patch: Record<string, unknown>) => {
    const r = { ...row, ...patch }
    const ids = [String(r.assignee_user_id), r.created_by ? String(r.created_by) : '', ...(r.is_private === true && Array.isArray(r.visible_user_ids) ? (r.visible_user_ids as string[]) : [])]
    return toRow(r, await namesFor(admin, orgId, ids))
  }
  if (changes.length === 0) return { ok: true, reminder: await asRow({}), changed: [] }
  const update: Record<string, unknown> = Object.fromEntries(changes.map((c) => [c.field, c.new]))
  update.updated_at = now.toISOString()
  const newAssignee = reassigned ? String(update.assignee_user_id) : oldAssignee
  if (reassigned) {
    // Handed to yourself needs no bell; anyone else gets one below.
    update.assigned_notified_at = now.toISOString()
    // A private task's list: as it was plus any people an admin added; the new assignee and the maker are not repeated on it.
    // The old assignee is NOT added (the maker chose the list; they can add them back).
    if (row.is_private === true) {
      const list = Array.from(new Set([...(Array.isArray(row.visible_user_ids) ? row.visible_user_ids : []), ...(addViewers ?? [])])).filter((x) => x !== newAssignee && x !== row.created_by)
      update.visible_user_ids = list.length ? list : null
    }
  }
  // Moved to a later day after its due bell rang: it rings again on the new day (`DUE_RING_AGAIN`). Never rung = stays empty
  // (the normal first bell).
  if (changes.some((c) => c.field === 'due_on') && dueOn > current.dueOn && row.due_notified_at) update.due_notified_at = DUE_RING_AGAIN
  const { data: saved, error: saveError } = await db.from('reminders').update(update).eq('id', reminderId).is('done_at', null).eq('assignee_user_id', oldAssignee).select('id')
  if (saveError) {
    if (timesMissing(saveError)) return TIMES_NOT_READY
    console.error('[reminders] edit failed', { reminderId, message: saveError.message })
    return { ok: false, status: 500, error: 'Could not save' }
  }
  if (!saved || (saved as unknown[]).length === 0) return { ok: false, status: 409, error: 'Someone just changed or finished this task. Reload and try again.' }
  // After the commit: side effects warn and continue.
  await logReminderChange(admin, orgId, reminderId, actor.id, changes).catch((err) => console.error('[reminders] audit failed', err))
  const reminder = await asRow(update)
  if (reassigned && newAssignee !== actor.id) await ring(admin, orgId, reminder, 'reassigned', actor, today).catch((err) => console.error('[reminders] reassign bell failed', err))
  // Any change can touch the event (title, day, time, length, whose calendar); a task that never had a time and still has none
  // has no event and the sync returns at once.
  await syncCalendar(admin, orgId, reminderId)
  return { ok: true, reminder, changed: changes.map((c) => c.field) }
}

/** Morning job: ring "due today" once for every open reminder due on or before today (a missed day still rings once). */
export async function notifyDueReminders(admin: SupabaseClient, orgId: string, now = new Date()): Promise<number> {
  const today = await orgTodayYmd(admin, orgId, now)
  const db = orgDb(admin, orgId)
  // The privacy columns decide only the bell's wording (private = no text); a missing column = normal wording.
  const { data, error } = await withOptionalCols((o) => db
    .from('reminders')
    .select(withCols(`${COLUMNS}, due_notified_at`, o))
    .is('done_at', null)
    // Never rung, or moved to a later day after it rang (`DUE_RING_AGAIN`).
    .or(`due_notified_at.is.null,due_notified_at.eq.${DUE_RING_AGAIN}`)
    .lte('due_on', today)
    .limit(500))
  if (error) throw error
  const rows = (data ?? []) as Array<Record<string, unknown>>
  let rung = 0
  for (const r of rows) {
    const row = toRow(r, new Map())
    if (await (isRingAgain(r.due_notified_at) ? ringDueAgain(admin, orgId, row, today) : ring(admin, orgId, row, 'due', null, today))) rung += 1
  }
  return rung
}
