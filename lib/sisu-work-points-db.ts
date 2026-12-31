/**
 * Sisu points for the work itself: the reads and writes (rules: lib/sisu-work-points.ts).
 *
 *  - Settings: `orgs.settings.sisu.points.versions`, written only by the three functions here (owner / admin, one audit row each).
 *  - Awards: `settleWorkPoints`, run by the hourly Sisu job. Each finished company day is paid once, POINTS_WAIT_DAYS full days
 *    after it ends, into the append-only ledger. The ledger's unique `source_key` is what makes a second runner, a retry or a
 *    day run again add nothing. Nothing is ever taken back by the system.
 *  - Before migration 202612300100 (`workPointsReady` false) nothing is saved, awarded or shown as on.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { getCustomDateRange } from '@/lib/date-ranges'
import { loadOrgFeatures } from '@/lib/org-features'
import { loadOrgProfile, roofingOr, t } from '@/lib/org-profile'
import { mergeOrgSettings, mergeOrgSettingsIfUnchanged } from '@/lib/org-settings'
import { addDaysYmd } from '@/lib/payroll-week-schedule'
import { fetchPeriodMetricRows, getContactDispositionIdSet, type PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { EARNED_SOURCES } from '@/lib/reporting/points-earned'
import { laneForPerson, RANK_METRICS, rankReps, type RankMetric } from '@/lib/reporting/rankings'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { isContestAdmin, readRewards, type ContestActor } from '@/lib/sisu-contest-rules'
import {
  actionWords,
  cleanFocus,
  cleanValues,
  countsSits,
  dayItemKeys,
  dayLedgerRows,
  latestVersion,
  placeKey,
  MAX_CATCH_UP_DAYS,
  POINTS_WAIT_DAYS,
  priceAt,
  readVersions,
  shortDay,
  shownMetrics,
  SUGGESTED_CAPS,
  SUGGESTED_VALUES,
  timesWord,
  withVersion,
  type ActionWords,
  type Focus,
  type PointsVersion,
  type SetDeal,
  type WorkedBefore,
} from '@/lib/sisu-work-points'
import { orgDb } from '@/lib/supabase/org-db'
import { mapLimit } from '@/lib/map-limit'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { hourInZone, orgTimeZone, todayYmd, ymdInZone } from '@/lib/timezone'

export const WORK_POINTS_NOT_READY = 'Points for work need one database update that is waiting for the owner to approve.'
const NOT_ALLOWED = 'Only an owner or admin sets points.'
const BEFORE_ACTION = 'points.worked_before'
const SETTLED_KEY = 'pointsSettledThrough'

type Fail = { ok: false; status: 400 | 403 | 409 | 500; error: string }

/** Is migration 202612300100 applied (the ledger takes work points)? Any read error = no. */
export async function workPointsReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { error } = await orgDb(admin, orgId).from('sisu_points_ledger').select('work_day').limit(1)
    return !error
  } catch {
    return false
  }
}

async function readOrg(admin: SupabaseClient, orgId: string): Promise<{ settings: Record<string, unknown>; zone: string; updatedAt: string }> {
  const { data, error } = await admin.from('orgs').select('settings, timezone, updated_at').eq('id', orgId).maybeSingle()
  if (error || !data) throw new Error(`sisu points: company settings not readable: ${error?.message ?? 'no company'}`)
  const row = data as { settings?: Record<string, unknown> | null; timezone?: string | null; updated_at?: string }
  return { settings: row.settings ?? {}, zone: orgTimeZone(row.timezone), updatedAt: String(row.updated_at ?? '') }
}

async function wordsFor(admin: SupabaseClient, orgId: string): Promise<ActionWords> {
  const profile = await loadOrgProfile(admin, orgId)
  return actionWords(roofingOr(profile, 'Appointment', t(profile, 'inspection')))
}

// ─── What people see ─────────────────────────────────────────────────────────────────────────────────────────────────

export type EarnAction = { metric: RankMetric; label: string; points: number; usual: number; cap: number }
/** "How you earn points": what every signed-in person may read. No names, no amounts of money. */
export type EarnInfo = {
  /** Points for work are on. False = points come only from contest places. */
  on: boolean
  actions: EarnAction[]
  /** Today's focuses, one sentence each. */
  focus: string[]
  waitDays: number
  /** This person is on a Sisu board. Owners and office staff are not, so they earn nothing. */
  earns: boolean
  /** Owner / admin: where to change it. */
  canEdit: boolean
}

/**
 * Does this company use points: points for work are on, somebody has earned some, or an open contest pays some? Only then does the screen
 * offer the points board. Not readable = yes: a board that says "no points yet" is better than one that vanished.
 */
export async function pointsInUse(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const db = orgDb(admin, orgId)
    const [{ settings }, earned, contests] = await Promise.all([
      readOrg(admin, orgId),
      db.from('sisu_points_ledger').select('id').in('source', EARNED_SOURCES).gt('delta', 0).limit(1),
      db.from('sisu_contests').select('id, rewards').in('status', ['open', 'settling']),
    ])
    if (earned.error || contests.error) return true
    return latestVersion(readVersions(settings))?.on === true || (earned.data ?? []).length > 0 || ((contests.data ?? []) as Array<{ rewards: unknown }>).some((c) => readRewards(c.rewards).some((r) => (r.points ?? 0) > 0))
  } catch {
    return true
  }
}

/** Is this person on a Sisu board (the boards' own `laneForPerson`, custom roles included)? */
async function onABoard(admin: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('users').select('role, custom_role_id').eq('id', userId).maybeSingle()
  // Not readable: never tell a rep they earn nothing.
  if (error) return true
  const person = data as { role: string; custom_role_id?: string | null } | null
  if (!person) return false
  const { data: custom, error: customError } = person.custom_role_id ? await db.from('custom_roles').select('name, display_name').eq('id', person.custom_role_id).maybeSingle() : { data: null, error: null }
  if (customError) return true
  return laneForPerson({ role: person.role, customRoleName: custom?.name, customRoleDisplayName: custom?.display_name }) !== null
}

export async function loadEarnInfo(admin: SupabaseClient, orgId: string, actor: ContestActor, now = new Date()): Promise<EarnInfo> {
  const off: EarnInfo = { on: false, actions: [], focus: [], waitDays: POINTS_WAIT_DAYS, earns: true, canEdit: isContestAdmin(actor) }
  try {
    off.earns = await onABoard(admin, orgId, actor.id)
    const { settings, zone } = await readOrg(admin, orgId)
    const versions = readVersions(settings)
    const v = latestVersion(versions)
    if (!v?.on || !(await workPointsReady(admin, orgId))) return off
    const [words, features] = await Promise.all([wordsFor(admin, orgId), loadOrgFeatures(admin, orgId)])
    const today = todayYmd(zone, now)
    const shown = shownMetrics(features.canvassing, settings).filter((m) => v.values[m] > 0)
    return {
      ...off,
      on: shown.length > 0,
      actions: shown.map((m) => {
        const p = priceAt(versions, m, now.getTime(), zone)
        return { metric: m, label: words[m].one, points: p.points, usual: v.values[m], cap: v.caps[m] }
      }),
      focus: v.focuses
        .filter((f) => f.startsOn <= today && today <= f.endsOn)
        .map((f) => ({ ...f, metrics: f.metrics.filter((m) => shown.includes(m)) }))
        .filter((f) => f.metrics.length > 0)
        .map((f) => focusSentence(f, words)),
    }
  } catch (e) {
    // The page never fails over this box: it falls back to the contests line.
    console.error('[sisu-points] earn info not read:', e instanceof Error ? e.message : e)
    return off
  }
}

const listWords = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`)
export const focusSentence = (f: Focus, words: ActionWords): string => {
  const what = listWords(f.metrics.map((m) => words[m].many))
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} are worth ${timesWord(f.times)} through ${shortDay(f.endsOn)}.`
}

/** The settings screen (owner / admin). null = not allowed. */
export async function loadPointsSettings(admin: SupabaseClient, orgId: string, actor: ContestActor, now = new Date()) {
  if (!isContestAdmin(actor)) return null
  const [{ settings, zone }, ready, words, features, items] = await Promise.all([
    readOrg(admin, orgId),
    workPointsReady(admin, orgId),
    wordsFor(admin, orgId),
    loadOrgFeatures(admin, orgId),
    orgDb(admin, orgId).from('sisu_store_items').select('name, points').eq('active', true).order('points', { ascending: true }).limit(100),
  ])
  const versions = readVersions(settings)
  const v = latestVersion(versions)
  const today = todayYmd(zone, now)
  const metrics = shownMetrics(features.canvassing, settings)
  const values = { ...(v?.values ?? SUGGESTED_VALUES) }
  for (const m of RANK_METRICS) if (!metrics.includes(m)) values[m] = 0
  return {
    ready,
    message: ready ? null : WORK_POINTS_NOT_READY,
    /** The version this screen shows; sent back with a save so two people never overwrite each other. */
    version: v?.from ?? null,
    on: v?.on ?? false,
    values,
    caps: v?.caps ?? SUGGESTED_CAPS,
    /** The actions this company has: doors and contacts only with canvassing on, appointments sat only when an outcome counts as sat. */
    metrics,
    /** Why appointments sat is missing, or null. */
    noSat: countsSits(settings) ? null : noSatLine(words),
    words,
    focuses: (v?.focuses ?? []).filter((f) => f.endsOn >= today).map((f) => ({ ...f, live: f.startsOn <= today, text: focusSentence(f, words) })),
    /** The first day whose points should be in by now and are not, in words, or null. */
    lateSince: ready ? lateSince(settings, versions, zone, now) : null,
    /** The store's prizes, cheapest first: the screen warns when one costs less than a single full day. */
    prizes: ((items.data ?? []) as Array<{ name: string; points: number }>).map((p) => ({ name: p.name, points: Number(p.points) })),
    today,
    waitDays: POINTS_WAIT_DAYS,
  }
}
export type PointsSettings = NonNullable<Awaited<ReturnType<typeof loadPointsSettings>>>

const noSatLine = (words: ActionWords) => `${words.sat.one} can't earn points yet: no saved visit outcome counts as sat. Save your outcomes in Settings first.`

// ─── The three actions (owner / admin; one audit row each) ───────────────────────────────────────────────────────────

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type Draft = Omit<PointsVersion, 'from'>
type OrgRead = Awaited<ReturnType<typeof readOrg>>

async function saveVersion(
  admin: SupabaseClient,
  orgId: string,
  actor: ContestActor,
  sent: unknown,
  action: string,
  build: (last: PointsVersion | null, today: string, org: OrgRead) => Promise<{ value: Draft } | { error: string }>,
  now: Date
): Promise<{ ok: true } | Fail> {
  if (!isContestAdmin(actor)) return { ok: false, status: 403, error: NOT_ALLOWED }
  if (!(await workPointsReady(admin, orgId))) return { ok: false, status: 409, error: WORK_POINTS_NOT_READY }
  const startedAt = Date.now()
  // Another setting saved in the same moment only means reading again; someone else's points save is refused below.
  for (let attempt = 0; attempt < 5; attempt++) {
    const org = await readOrg(admin, orgId)
    const versions = readVersions(org.settings)
    const last = latestVersion(versions)
    const built = await build(last, todayYmd(org.zone, now), org)
    if ('error' in built) return { ok: false, status: 400, error: built.error }
    const next = built.value
    // A double tap or a retry after a lost answer: already saved.
    if (last && same({ on: last.on, values: last.values, caps: last.caps, focuses: last.focuses }, { on: next.on, values: next.values, caps: next.caps, focuses: next.focuses })) return { ok: true }
    if ((sent ?? null) !== (last?.from ?? null)) return { ok: false, status: 409, error: 'Changed by someone else. Reload and try again.' }
    const pays = (v: Pick<PointsVersion, 'on' | 'values'> | null, m: RankMetric) => !!v?.on && v.values[m] > 0
    const starting = (['set', 'sat', 'sales'] as const).filter((m) => pays(next, m) && !pays(last, m))
    // The new values start AFTER the list of earlier work was read, so nothing falls between the list and the start.
    const existing = starting.length ? await earlierWork(admin, orgId, now) : null
    if (starting.length && !existing) return { ok: false, status: 500, error: 'Not saved. Try again.' }
    const all = withVersion(versions, next, new Date(now.getTime() + (Date.now() - startedAt)))
    if (existing) {
      const detail = { at: all[all.length - 1].from, set: starting.includes('set'), sat: starting.includes('sat') ? existing.sat : [], sales: starting.includes('sales') ? existing.sales : [] }
      const { error } = await orgDb(admin, orgId).from('sisu_audit_log').insert({ actor_user_id: actor.id, action: BEFORE_ACTION, subject_id: null, detail })
      if (error) return { ok: false, status: 500, error: 'Not saved. Try again.' }
    }
    const saved = await mergeOrgSettingsIfUnchanged(admin, orgId, org, ['sisu'], { points: { versions: all } })
    if (saved === 'changed') continue
    if (saved !== 'saved') return { ok: false, status: 500, error: 'Not saved. Try again.' }
    await writeSisuAudit(admin, orgId, actor.id, action, null, { from: last, to: next })
    return { ok: true }
  }
  return { ok: false, status: 409, error: 'Changed by someone else. Reload and try again.' }
}

/**
 * When appointments or sales START earning, the ones that already exist are written down. Saving an old outcome again moves its
 * date to today, so without this list old work would be paid as new. null = not readable (the change is then not saved).
 */
async function earlierWork(admin: SupabaseClient, orgId: string, now: Date): Promise<{ sat: string[]; sales: string[] } | null> {
  try {
    const rows = await fetchPeriodMetricRows(admin, { orgId, startIso: '2000-01-01T00:00:00.000Z', endIso: new Date(now.getTime() + 86_400_000).toISOString(), only: ['sits', 'sales'] })
    return { sat: rows.sits.map((r) => r.opportunity_id), sales: rows.sales.map((r) => r.key ?? r.opportunity_id) }
  } catch (e) {
    console.error('[sisu-points] earlier work not read:', e instanceof Error ? e.message : e)
    return null
  }
}

/** A failed read throws: old work must not be paid because the list could not be read. */
async function loadWorkedBefore(admin: SupabaseClient, orgId: string): Promise<WorkedBefore[]> {
  const { data, error } = await orgDb(admin, orgId).from('sisu_audit_log').select('detail').eq('action', BEFORE_ACTION).order('created_at', { ascending: true })
  if (error) throw new Error(`sisu points: earlier work not readable: ${error.message}`)
  return ((data ?? []) as Array<{ detail: { at?: string; set?: boolean; sat?: string[]; sales?: string[] } | null }>).map((r) => ({ at: String(r.detail?.at ?? ''), set: r.detail?.set === true, sat: new Set(r.detail?.sat ?? []), sales: new Set(r.detail?.sales ?? []) }))
}

const stillOn = (focuses: readonly Focus[], today: string) => focuses.filter((f) => f.endsOn >= today)

/** Turn points for work on or off, and what each action is worth, from this moment on. Focuses stay, less any action now worth 0. */
export const savePointValues = (admin: SupabaseClient, orgId: string, actor: ContestActor, body: Record<string, unknown>, now = new Date()) =>
  saveVersion(admin, orgId, actor, body.version, 'points.values_saved', async (last, today, org) => {
    const shown = shownMetrics((await loadOrgFeatures(admin, orgId)).canvassing, org.settings)
    if (!shown.includes('sat') && Number((body.values as Record<string, unknown> | undefined)?.sat) > 0) return { error: noSatLine(await wordsFor(admin, orgId)) }
    const c = cleanValues(body, shown)
    if ('error' in c) return c
    const focuses = stillOn(last?.focuses ?? [], today)
      .map((f) => ({ ...f, metrics: f.metrics.filter((m) => c.value.values[m] > 0) }))
      .filter((f) => f.metrics.length > 0)
    return { value: { ...c.value, focuses } }
  }, now)

/** Add a focus: one or more actions worth more for some days, beside any other. Starting today counts from now, not from this morning. */
export const savePointsFocus = (admin: SupabaseClient, orgId: string, actor: ContestActor, body: Record<string, unknown>, now = new Date()) =>
  saveVersion(admin, orgId, actor, body.version, 'points.focus_saved', async (last, today) => {
    if (!last?.on) return { error: 'Turn on points for work first.' }
    const others = stillOn(last.focuses, today)
    const own = cleanFocus(body, last.values, today)
    if ('error' in own) return own
    // The same focus sent again (a lost answer) is the one already there, not a clash with itself.
    if (last.focuses.some((f) => same(f, own.value))) return { value: last }
    const c = cleanFocus(body, last.values, today, others, await wordsFor(admin, orgId))
    if ('error' in c) return c
    const focuses = [...others, c.value].sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.endsOn.localeCompare(b.endsOn))
    return { value: { on: last.on, values: last.values, caps: last.caps, focuses } }
  }, now)

/** End one focus now (or drop one that has not started), named by its days and actions. Work already done keeps its focus points. */
export const endPointsFocus = (admin: SupabaseClient, orgId: string, actor: ContestActor, body: Record<string, unknown>, now = new Date()) =>
  saveVersion(admin, orgId, actor, body.version, 'points.focus_ended', async (last) => {
    if (!last) return { error: 'There is no focus to end.' }
    const isIt = (f: Focus) => f.startsOn === body.startsOn && f.endsOn === body.endsOn && same(f.metrics, body.metrics)
    // Not there any more = already ended (a double tap): nothing changes.
    return { value: last.focuses.some(isIt) ? { on: last.on, values: last.values, caps: last.caps, focuses: last.focuses.filter((f) => !isIt(f)) } : last }
  }, now)

// ─── The hourly award ────────────────────────────────────────────────────────────────────────────────────────────────

/** Was anything worth points at any moment of this day? */
function paysOn(versions: readonly PointsVersion[], day: { start: Date; end: Date }): boolean {
  return versions.some((v, i) => v.on && Date.parse(v.from) < day.end.getTime() && (i === versions.length - 1 || Date.parse(versions[i + 1].from) > day.start.getTime()))
}

/** The last day that is due, and the first one not paid yet. */
function dueDays(settings: Record<string, unknown>, versions: readonly PointsVersion[], zone: string, now: Date): { next: string; due: string } {
  const saved = String((settings.sisu as Record<string, unknown> | undefined)?.[SETTLED_KEY] ?? '')
  return {
    due: addDaysYmd(todayYmd(zone, now), -(POINTS_WAIT_DAYS + 1)),
    next: /^\d{4}-\d{2}-\d{2}$/.test(saved) ? addDaysYmd(saved, 1) : ymdInZone(new Date(versions[0].from), zone),
  }
}

/** The hourly job has had three hours for the newest day; an older one is late at once. Only days that pay count. */
function lateSince(settings: Record<string, unknown>, versions: readonly PointsVersion[], zone: string, now: Date): string | null {
  if (!versions.length) return null
  const { next, due } = dueDays(settings, versions, zone, now)
  const last = hourInZone(now, zone) >= 3 ? due : addDaysYmd(due, -1)
  const from = next < addDaysYmd(due, -MAX_CATCH_UP_DAYS) ? addDaysYmd(due, -MAX_CATCH_UP_DAYS) : next
  for (let day = from; day <= last; day = addDaysYmd(day, 1)) if (paysOn(versions, getCustomDateRange(day, day, zone))) return shortDay(day)
  return null
}

type AppointmentRow = { id: string; opportunity_id: string | null; lead_id: string | null; canvasser_user_id: string | null; created_at: string; appointment_type: string | null }

/**
 * Each appointment's deal (or lead), and when its setter FIRST booked it, cancelled ones included: a reschedule is a new row.
 * Two rows are the same deal when their deals match, or, while one has no deal yet, when their leads do.
 */
async function loadSetDeals(admin: SupabaseClient, orgId: string, sets: PeriodMetricRows['sets']): Promise<Map<string, SetDeal>> {
  const db = orgDb(admin, orgId)
  const read = (col: 'id' | 'lead_id' | 'opportunity_id', ids: string[]) =>
    selectIn<AppointmentRow>(Array.from(new Set(ids)), (chunk, from, to) =>
      db.from('scheduled_appointments').select('id, opportunity_id, lead_id, canvasser_user_id, created_at, appointment_type').in(col, chunk).order('id', { ascending: true }).range(from, to)
    )
  const own = await read('id', sets.flatMap((r) => (r.id ? [r.id] : [])))
  const [byLead, byDeal] = await Promise.all([read('lead_id', own.flatMap((r) => r.lead_id ?? [])), read('opportunity_id', own.flatMap((r) => r.opportunity_id ?? []))])
  const all = Array.from(new Map([...own, ...byLead, ...byDeal].map((r) => [r.id, r])).values())
  return new Map(
    own.map((a) => {
      const sameDeal = all.filter((r) => (r.opportunity_id && a.opportunity_id ? r.opportunity_id === a.opportunity_id : !!r.lead_id && r.lead_id === a.lead_id) || r.id === a.id)
      const booked = sameDeal.filter((r) => r.canvasser_user_id === a.canvasser_user_id && (!r.appointment_type || r.appointment_type === 'inspection')).map((r) => r.created_at)
      return [a.id, {
        deal: a.opportunity_id ?? a.lead_id ?? a.id,
        aliases: Array.from(new Set([a.id, ...sameDeal.flatMap((r) => [r.opportunity_id, r.lead_id])].filter((x): x is string => !!x))),
        firstAt: booked.sort((x, y) => Date.parse(x) - Date.parse(y))[0] ?? a.created_at,
      }]
    })
  )
}

type PaidRow = { source_key: string; work_day: string | null; user_id: string }
const PAID_COLS = 'id, source_key, work_day, user_id'
/** `work:<action>:<thing>:` of a ledger key: the same thing whoever was paid. */
const thingOf = (key: string) => key.slice(0, key.lastIndexOf(':') + 1)

/** Which of these keys are already in the ledger. */
async function loadPaid(admin: SupabaseClient, orgId: string, keys: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  // 60 at a time: a key is about 90 letters, and these travel in the address of the request.
  for (let i = 0; i < keys.length; i += 60) {
    const rows = await selectIn<PaidRow>(keys.slice(i, i + 60), (chunk) => orgDb(admin, orgId).from('sisu_points_ledger').select(PAID_COLS).in('source_key', chunk))
    for (const r of rows) out.add(r.source_key)
  }
  return out
}

/** Everything already paid for these days. */
const loadPlaces = (admin: SupabaseClient, orgId: string, from: string, to: string): Promise<PaidRow[]> =>
  fetchSupabaseAllPages<PaidRow>((a, b) => orgDb(admin, orgId).from('sisu_points_ledger').select(PAID_COLS).eq('source', 'work').gte('work_day', from).lte('work_day', to).order('id', { ascending: true }).range(a, b))

/** The visits (as `work:sat:<deal>:`) that paid ANYONE for another day. */
async function satPaidElsewhere(admin: SupabaseClient, orgId: string, day: string, things: string[]): Promise<Set<string>> {
  const rows = await mapLimit(things, 5, async (thing) => {
    const { data, error } = await orgDb(admin, orgId).from('sisu_points_ledger').select(PAID_COLS).like('source_key', `${thing}%`)
    if (error) throw new Error(`sisu points: paid visits not readable: ${error.message}`)
    return (data ?? []) as PaidRow[]
  })
  return new Set(rows.flat().filter((r) => r.work_day !== day).map((r) => thingOf(r.source_key)))
}

/**
 * Sales whose agreement has been in the app for the full wait. A paper agreement is dated the day it was signed, so without this
 * one uploaded by mistake would pay at the next run, before anyone could void it. A door soft wash is dated its own approval.
 */
async function waitedSales(admin: SupabaseClient, orgId: string, sales: PeriodMetricRows['sales'], due: string, zone: string): Promise<PeriodMetricRows['sales']> {
  const deals = sales.filter((r) => !r.soft_wash).map((r) => r.opportunity_id)
  if (!deals.length) return sales
  const rows = await selectIn<{ opportunity_id: string; created_at: string }>(Array.from(new Set(deals)), (chunk, from, to) =>
    orgDb(admin, orgId).from('order_form_contracts').select('id, opportunity_id, created_at').in('opportunity_id', chunk).eq('status', 'completed').in('agreement_type', [...SALE_AGREEMENT_TYPES]).order('id', { ascending: true }).range(from, to)
  )
  const waited = new Set(rows.filter((r) => ymdInZone(new Date(r.created_at), zone) <= due).map((r) => r.opportunity_id))
  const known = new Set(rows.map((r) => r.opportunity_id))
  // No agreement found under the deal's id (one with no deal is keyed by itself): dated as the board dates it.
  return sales.filter((r) => r.soft_wash || waited.has(r.opportunity_id) || !known.has(r.opportunity_id))
}

/** Pay every finished day that is due, oldest first. A day that fails throws (the run ends as failed) and is tried again next hour. */
export async function settleWorkPoints(admin: SupabaseClient, orgId: string, now = new Date(), deadline = Infinity): Promise<{ days: number }> {
  const { settings, zone } = await readOrg(admin, orgId)
  const versions = readVersions(settings)
  if (!versions.length) return { days: 0 }
  const { next, due } = dueDays(settings, versions, zone, now)
  if (next > due || !(await workPointsReady(admin, orgId))) return { days: 0 }
  const done = async (day: string) => {
    const { error } = await mergeOrgSettings(admin, orgId, { [SETTLED_KEY]: day }, { path: ['sisu'] })
    if (error) throw new Error(`sisu points: settled day not saved: ${error}`)
  }
  const oldest = addDaysYmd(due, -(MAX_CATCH_UP_DAYS - 1))
  const start = next < oldest ? oldest : next
  if (next < oldest) {
    // The mark moves first, so this is written once and not every hour.
    await done(addDaysYmd(oldest, -1))
    if (versions.some((v) => v.on)) await writeSisuAudit(admin, orgId, null, 'points.days_not_paid', null, { from: next, to: addDaysYmd(oldest, -1) })
  }
  const contactDispositionIdSet = getContactDispositionIdSet((settings.canvass_dispositions ?? null) as never)
  const words = await wordsFor(admin, orgId)
  const before = await loadWorkedBefore(admin, orgId)
  const rangeOf = (from: string, to: string) => getCustomDateRange(from, to, zone)

  /** Pay the days in one window from these rows; what is already in the ledger is left alone. */
  const pay = async (from: string, to: string, read: PeriodMetricRows, lateSales = false) => {
    const rows = { ...read, sales: await waitedSales(admin, orgId, read.sales, due, zone) }
    const ranked = await rankReps(admin, { orgId, viewer: { id: '', role: 'admin' }, scope: 'national', period: rangeOf(from, to), timeZone: zone, roster: 'competitors', rows, now })
    const people = [...ranked.setters, ...ranked.closers]
    const setDeals = rows.sets.length ? await loadSetDeals(admin, orgId, rows.sets) : new Map<string, SetDeal>()
    const args = { rows, people, versions, timeZone: zone, contactDispositionIdSet, before, setDeals, words }
    const keys = dayItemKeys({ ...args, day: from })
    const [paid, places, satElsewhere] = await Promise.all([
      loadPaid(admin, orgId, keys),
      loadPlaces(admin, orgId, from, to),
      satPaidElsewhere(admin, orgId, from, Array.from(new Set(keys.filter((k) => k.startsWith('work:sat:')).map(thingOf)))),
    ])
    const used = new Map<string, number>()
    for (const p of places) {
      const place = placeKey(p.user_id, p.source_key.split(':')[1], String(p.work_day))
      used.set(place, (used.get(place) ?? 0) + 1)
    }
    // Paid to somebody else already, so to nobody now: a visit that paid for another day, and (reading sales again) any sale.
    const closed = new Set([...Array.from(satElsewhere), ...(lateSales ? places.map((p) => thingOf(p.source_key)) : [])])
    for (const k of keys) if (closed.has(thingOf(k))) paid.add(k)
    const onDay = (day: string): PeriodMetricRows => {
      if (from === to) return rows
      const inDay = <T extends { at: string }>(l: T[]) => l.filter((r) => ymdInZone(new Date(r.at), zone) === day)
      return { doors: inDay(rows.doors), sets: inDay(rows.sets), sits: inDay(rows.sits), sales: inDay(rows.sales), calendar: [] }
    }
    const ledger = []
    for (let day = from; day <= to; day = addDaysYmd(day, 1)) ledger.push(...dayLedgerRows({ ...args, rows: onDay(day), day, paid, used }))
    if (!ledger.length) return
    const { error } = await orgDb(admin, orgId).from('sisu_points_ledger').upsert(ledger, { onConflict: 'org_id,source_key', ignoreDuplicates: true })
    if (error) throw new Error(`sisu points: ${from} to ${to} not written: ${error.message}`)
  }
  const read = (from: string, to: string, only?: ReadonlyArray<keyof PeriodMetricRows>) => {
    const range = rangeOf(from, to)
    // Doors by the server's receipt time, like contests: a late sync lands on the day it arrived, a phone clock can't move it.
    return fetchPeriodMetricRows(admin, { orgId, startIso: range.start.toISOString(), endIso: range.end.toISOString(), timeBasis: 'receipt', ...(only ? { only } : {}) })
  }

  let days = 0
  for (let day = start; day <= due; day = addDaysYmd(day, 1)) {
    if (Date.now() > deadline) return { days }
    if (paysOn(versions, rangeOf(day, day))) {
      await pay(day, day, await read(day, day))
      days++
      if (day !== due) await done(day)
    }
  }
  // Once a day: a paper agreement is dated the day it was signed, which may be days before it was uploaded (and waited).
  // A sale somebody was already paid for pays nobody else here, so moving a deal to another person does not pay it again.
  if (paysOn(versions, rangeOf(oldest, due))) {
    const late = await read(oldest, due, ['sales'])
    if (late.sales.length) await pay(oldest, due, late, true)
  }
  await done(due)
  return { days }
}
