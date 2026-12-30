/**
 * "Paid as" (tables user_paid_as and user_w9, migration 202612300200): THE one reader and writer.
 *
 *  - Who sets it: the people who may change pay plans (`payrollAdminAllowed`), checked by the route that calls this. Who sees it: they do,
 *    and the person sees their own.
 *  - Lines are only added or taken off (`removed_at`), never edited, so the list is its own history: who said what, and when.
 *  - Two lines on one start day: the later one counts (a correction). Taking a start day off takes every line on it.
 *  - Before the migration every read answers `ready: false` and nothing shows; a write answers "not switched on yet".
 *  - NEVER a tax id: a W-9 is a yes or no.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { COMMISSION_ROLES } from '@/lib/comp-plan-defaults'
import { compPlanRoleLabel } from '@/lib/comp-plan-roles'
import { isPaidAs, PAID_AS_FROM_START, paidAsOn, totalsByPaidAs, type PaidAs, type PaidAsLine, type PaidAsTotal } from '@/lib/paid-as'
import { loadActiveCompPlanForUser } from '@/lib/payroll-export'
import { resolveHourlyRate } from '@/lib/payroll-hourly-rate'
import type { PayWeek } from '@/lib/payroll-pay-week'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { SUB_LOGIN_ROLE } from '@/lib/role-presets'
import { orgDb } from '@/lib/supabase/org-db'
import { withTimeout } from '@/lib/host-handoff'
import { isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { isCalendarDateString } from '@/lib/time-frames'
import { isUuid } from '@/lib/uuid'

export type PaidAsBook = { ready: boolean; /** One line per start day, newest start first. */ byUser: Map<string, PaidAsLine[]> }

type Row = { user_id: string; paid_as: string; starts_on: string; created_at: string }

/** Every live line of the company (or of one person). A failed read throws. */
export async function loadPaidAs(admin: SupabaseClient, orgId: string, userId?: string): Promise<PaidAsBook> {
  const byUser = new Map<string, PaidAsLine[]>()
  let rows: Row[]
  try {
    rows = await fetchSupabaseAllPages<Row>((from, to) => {
      const q = orgDb(admin, orgId).from('user_paid_as').select('user_id, paid_as, starts_on, created_at, id').is('removed_at', null)
      return (userId ? q.eq('user_id', userId) : q).order('id').range(from, to)
    })
  } catch (e) {
    if (isMissingTable(e as { code?: string })) return { ready: false, byUser }
    throw e
  }
  const day = (r: Row) => String(r.starts_on).slice(0, 10)
  rows.sort((a, b) => day(b).localeCompare(day(a)) || new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
  for (const r of rows) {
    if (!isPaidAs(r.paid_as)) continue
    const startsOn = day(r)
    const mine = byUser.get(r.user_id) ?? []
    // Newest answer first: an older line on the same start day was corrected by the one already kept.
    if (!mine.some((l) => l.startsOn === startsOn)) byUser.set(r.user_id, [...mine, { paidAs: r.paid_as, startsOn }])
  }
  return { ready: true, byUser }
}

/** The longest a pay screen or document waits for the labels. After that it goes out without them. */
export const LABEL_WAIT_MS = 3000

/** For screens and documents that must work without it: a failed read is logged and reads as "not known", never an error. */
export async function loadPaidAsOrNone(admin: SupabaseClient, orgId: string, userId?: string): Promise<PaidAsBook> {
  try {
    return await withTimeout(loadPaidAs(admin, orgId, userId), LABEL_WAIT_MS)
  } catch (e) {
    console.error('[paid as] not read', { orgId, error: e })
    return { ready: false, byUser: new Map() }
  }
}

export type WeekPaidAs = {
  ready: boolean
  /** Type of everyone on this week who has one. */
  types: Record<string, PaidAs>
  totals: PaidAsTotal[]
  /** People who earn here and have no answer at all, for the one quiet question. */
  ask: Array<{ id: string; name: string; roleLabel: string; salesRep: boolean }>
}
export const NO_WEEK_PAID_AS: WeekPaidAs = { ready: false, types: {}, totals: [], ask: [] }

/** `readWeekPaidAs` that never fails and never holds up the pay week: after `LABEL_WAIT_MS` the week shows without labels. */
export async function loadWeekPaidAs(admin: SupabaseClient, orgId: string, week: Pick<PayWeek, 'period' | 'people'>): Promise<WeekPaidAs> {
  try {
    return await withTimeout(readWeekPaidAs(admin, orgId, week), LABEL_WAIT_MS)
  } catch (e) {
    console.error('[paid as] week not read', { orgId, error: e })
    return NO_WEEK_PAID_AS
  }
}

/** The types for one pay week. Read beside the finished week and never by it: a week adds up and approves the same with or without this. */
async function readWeekPaidAs(admin: SupabaseClient, orgId: string, week: Pick<PayWeek, 'period' | 'people'>): Promise<WeekPaidAs> {
  const book = await loadPaidAs(admin, orgId)
  if (!book.ready) return NO_WEEK_PAID_AS
  const types: Record<string, PaidAs> = {}
  for (const p of week.people) {
    const t = paidAsOn(book.byUser.get(p.userId), week.period.weekEnding)
    if (t) types[p.userId] = t
  }
  const users = await fetchSupabaseAllPages<{ id: string; full_name: string | null; role: string | null; active: boolean | null }>((from, to) =>
    orgDb(admin, orgId).from('users').select('id, full_name, role, active').order('full_name').order('id').range(from, to))
  const onWeek = new Set(week.people.map((p) => p.userId))
  const ask = users
    .filter((u) => u.role !== SUB_LOGIN_ROLE && !book.byUser.has(u.id) && (onWeek.has(u.id) || (u.active !== false && COMMISSION_ROLES.has(String(u.role)))))
    .map((u) => ({ id: u.id, name: u.full_name || 'Unnamed', roleLabel: u.role ? compPlanRoleLabel(u.role) : '', salesRep: u.role === 'sales_rep' || u.role === 'closer' }))
  return { ready: true, types, totals: totalsByPaidAs(week.people.filter((p) => p.total > 0).map((p) => ({ paidAs: types[p.userId] ?? null, amount: p.total }))), ask }
}

/** W-9 on file per person. A person who is also a crew keeps ONE answer, the crew's (`sub_contractors.w9_on_file`). A failed read throws. */
export async function loadW9(admin: SupabaseClient, orgId: string, userId?: string): Promise<Map<string, { onFile: boolean; onCrew: boolean }>> {
  const db = orgDb(admin, orgId)
  const only = <Q extends { eq: (c: string, v: string) => Q }>(q: Q) => (userId ? q.eq('user_id', userId) : q)
  const [mine, crews] = await Promise.all([
    fetchSupabaseAllPages<{ user_id: string; w9_on_file: boolean }>((from, to) => only(db.from('user_w9').select('user_id, w9_on_file')).order('user_id').range(from, to)),
    fetchSupabaseAllPages<{ user_id: string; w9_on_file: boolean | null }>((from, to) => only(db.from('sub_contractors').select('id, user_id, w9_on_file').not('user_id', 'is', null)).order('id').range(from, to)),
  ])
  const out = new Map(mine.map((r) => [r.user_id, { onFile: r.w9_on_file === true, onCrew: false }]))
  for (const c of crews) out.set(c.user_id, { onFile: c.w9_on_file === true || (out.get(c.user_id)?.onCrew === true && out.get(c.user_id)!.onFile), onCrew: true })
  return out
}

export type PersonPaidAs = { ready: boolean; now: PaidAs | null; lines: PaidAsLine[]; w9: { onFile: boolean; onCrew: boolean }; /** Paid by the hour today. */ hourly: boolean; today: string }

/** One person's answers for the edit box. null = not a person of this company. */
export async function loadPersonPaidAs(admin: SupabaseClient, orgId: string, userId: string): Promise<PersonPaidAs | null> {
  if (!isUuid(userId)) return null
  const { data: person, error } = await orgDb(admin, orgId).from('users').select('id').eq('id', userId).maybeSingle()
  if (error) throw error
  if (!person) return null
  const [book, today] = await Promise.all([loadPaidAs(admin, orgId, userId), orgTodayYmd(admin, orgId)])
  if (!book.ready) return { ready: false, now: null, lines: [], w9: { onFile: false, onCrew: false }, hourly: false, today }
  const [w9, plan] = await Promise.all([
    loadW9(admin, orgId, userId),
    // Only for the one-line note: not known = no note.
    loadActiveCompPlanForUser(admin, userId, orgId, today).catch(() => null),
  ])
  const lines = book.byUser.get(userId) ?? []
  const comp = plan?.comp_plans as Parameters<typeof resolveHourlyRate>[0]['compPlan']
  const hourly = String(comp?.plan_type ?? '').toLowerCase() === 'hourly' || resolveHourlyRate({ hourlyRateOverride: (plan as { hourly_rate_override?: number | null } | null)?.hourly_rate_override, compPlan: comp }) != null
  return { ready: true, now: paidAsOn(lines, today), lines, w9: w9.get(userId) ?? { onFile: false, onCrew: false }, hourly, today }
}

export type PaidAsWrite = { ok: true; changed: number } | { ok: false; status: 400 | 404 | 409 | 500; error: string }
const fail = (status: 400 | 404 | 409 | 500, error: string): PaidAsWrite => ({ ok: false, status, error })
const NOT_READY = '“Paid as” is not switched on yet. It needs one database update that is waiting for the owner to approve.'
const NOT_SAVED = 'Could not save that. Nothing changed. Try again.'
const refused = (e: { code?: string }) => (isMissingTable(e) ? fail(409, NOT_READY) : (console.error('[paid as] not saved', e), fail(500, NOT_SAVED)))

/** Everyone named must be a person of this company who can be paid here (never another company's id, never a crew's own login). */
async function allMine(admin: SupabaseClient, orgId: string, ids: string[]): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId).from('users').select('id, role').in('id', ids)
  if (error) throw error
  return ((data ?? []) as Array<{ id: string; role: string | null }>).filter((u) => u.role !== SUB_LOGIN_ROLE).length === ids.length
}

/** Set one or many people to a type from a day (`startsOn` null = from the start). Someone who already has that type on that day is left alone, so a double tap adds nothing. */
export async function savePaidAs(admin: SupabaseClient, orgId: string, actorId: string, input: { userIds: unknown; paidAs: unknown; startsOn?: unknown; /** Leave alone anyone who has any answer by now (the "who isn't set" question). */ onlyNotSet?: unknown }): Promise<PaidAsWrite> {
  const ids = Array.isArray(input.userIds) ? Array.from(new Set(input.userIds)) : []
  if (!ids.length || ids.length > 200 || !ids.every((x): x is string => typeof x === 'string' && isUuid(x))) return fail(400, 'Choose who this is for.')
  if (!isPaidAs(input.paidAs)) return fail(400, 'Choose W-2, 1099 or owner.')
  const paidAs = input.paidAs
  const startsOn = input.startsOn == null || input.startsOn === '' ? PAID_AS_FROM_START : input.startsOn
  if (!isCalendarDateString(startsOn) || startsOn < PAID_AS_FROM_START || startsOn > `${new Date().getUTCFullYear() + 1}-12-31`) return fail(400, 'Choose a real start date, no later than the end of next year.')
  try {
    if (!(await allMine(admin, orgId, ids))) return fail(404, 'Person not found')
    const book = await loadPaidAs(admin, orgId)
    if (!book.ready) return fail(409, NOT_READY)
    const rows = ids.filter((id) => (input.onlyNotSet !== true || !book.byUser.has(id)) && paidAsOn(book.byUser.get(id), startsOn) !== paidAs).map((user_id) => ({ user_id, paid_as: paidAs, starts_on: startsOn, created_by: actorId }))
    if (!rows.length) return { ok: true, changed: 0 }
    const { error } = await orgDb(admin, orgId).from('user_paid_as').insert(rows)
    return error ? refused(error) : { ok: true, changed: rows.length }
  } catch (e) {
    return refused(e as { code?: string })
  }
}

/** Take one start day off a person (a mistake). It stays on record. Doing it twice changes nothing. */
export async function removePaidAs(admin: SupabaseClient, orgId: string, actorId: string, input: { userId: unknown; startsOn: unknown }): Promise<PaidAsWrite> {
  if (typeof input.userId !== 'string' || !isUuid(input.userId) || !isCalendarDateString(input.startsOn)) return fail(400, 'Bad request')
  const { data, error } = await orgDb(admin, orgId).from('user_paid_as').update({ removed_at: new Date().toISOString(), removed_by: actorId }).eq('user_id', input.userId).eq('starts_on', input.startsOn).is('removed_at', null).select('id')
  return error ? refused(error) : { ok: true, changed: data?.length ?? 0 }
}

/** W-9 on file, yes or no. A person who is also a crew has theirs on the crew's papers: one answer, kept there. */
export async function saveW9(admin: SupabaseClient, orgId: string, actorId: string, input: { userId: unknown; onFile: unknown }): Promise<PaidAsWrite> {
  if (typeof input.userId !== 'string' || !isUuid(input.userId) || typeof input.onFile !== 'boolean') return fail(400, 'W-9 on file must be yes or no')
  try {
    if (!(await allMine(admin, orgId, [input.userId]))) return fail(404, 'Person not found')
    if ((await loadW9(admin, orgId, input.userId)).get(input.userId)?.onCrew) return fail(409, 'Their W-9 is kept on their crew’s papers. Change it there.')
    const { error } = await orgDb(admin, orgId).from('user_w9').upsert({ user_id: input.userId, w9_on_file: input.onFile, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: 'org_id,user_id' })
    return error ? refused(error) : { ok: true, changed: 1 }
  } catch (e) {
    return refused(e as { code?: string })
  }
}
