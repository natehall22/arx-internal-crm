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
import { mergeOrgSettings } from '@/lib/org-settings'
import { addDaysYmd } from '@/lib/payroll-week-schedule'
import { fetchPeriodMetricRows, getContactDispositionIdSet } from '@/lib/reporting/period-metrics'
import { RANK_METRICS, rankReps, type RankMetric } from '@/lib/reporting/rankings'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { isContestAdmin, type ContestActor } from '@/lib/sisu-contest-rules'
import {
  actionWords,
  cleanFocus,
  cleanValues,
  dayLedgerRows,
  latestVersion,
  MAX_CATCH_UP_DAYS,
  POINTS_WAIT_DAYS,
  priceAt,
  readVersions,
  shortDay,
  SUGGESTED_CAPS,
  SUGGESTED_VALUES,
  timesWord,
  withVersion,
  type ActionWords,
  type Focus,
  type PerAction,
  type PointsVersion,
  type WorkedBefore,
} from '@/lib/sisu-work-points'
import { orgDb } from '@/lib/supabase/org-db'
import { orgTimeZone, todayYmd, ymdInZone } from '@/lib/timezone'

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

async function readOrg(admin: SupabaseClient, orgId: string): Promise<{ settings: Record<string, unknown>; zone: string }> {
  const { data, error } = await admin.from('orgs').select('settings, timezone').eq('id', orgId).maybeSingle()
  if (error || !data) throw new Error(`sisu points: company settings not readable: ${error?.message ?? 'no company'}`)
  const row = data as { settings?: Record<string, unknown> | null; timezone?: string | null }
  return { settings: row.settings ?? {}, zone: orgTimeZone(row.timezone) }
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
  /** Today's focus, in words, or null. */
  focus: string | null
  waitDays: number
  /** Owner / admin: where to change it. */
  canEdit: boolean
}

const shownMetrics = (canvassing: boolean): RankMetric[] => RANK_METRICS.filter((m) => canvassing || (m !== 'doors' && m !== 'contacts'))

export async function loadEarnInfo(admin: SupabaseClient, orgId: string, actor: ContestActor, now = new Date()): Promise<EarnInfo> {
  const canEdit = isContestAdmin(actor)
  const off: EarnInfo = { on: false, actions: [], focus: null, waitDays: POINTS_WAIT_DAYS, canEdit }
  try {
    const { settings, zone } = await readOrg(admin, orgId)
    const versions = readVersions(settings)
    const v = latestVersion(versions)
    if (!v?.on || !(await workPointsReady(admin, orgId))) return off
    const [words, features] = await Promise.all([wordsFor(admin, orgId), loadOrgFeatures(admin, orgId)])
    const live = liveFocus(v, zone, now)
    return {
      ...off,
      on: true,
      actions: shownMetrics(features.canvassing).filter((m) => v.values[m] > 0).map((m) => {
        const p = priceAt(versions, m, now.getTime(), zone)
        return { metric: m, label: words[m].one, points: p.points, usual: v.values[m], cap: v.caps[m] }
      }),
      focus: live ? focusSentence(live, words) : null,
    }
  } catch (e) {
    // The page never fails over this box: it falls back to the contests line.
    console.error('[sisu-points] earn info not read:', e instanceof Error ? e.message : e)
    return off
  }
}

const liveFocus = (v: PointsVersion, zone: string, now: Date): Focus | null => {
  const today = todayYmd(zone, now)
  return v.focus && v.focus.startsOn <= today && today <= v.focus.endsOn ? v.focus : null
}
const listWords = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`)
export const focusSentence = (f: Focus, words: ActionWords): string => {
  const what = listWords(f.metrics.map((m) => words[m].many))
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} are worth ${timesWord(f.times)} through ${shortDay(f.endsOn)}.`
}

/** The settings screen (owner / admin). null = not allowed. */
export async function loadPointsSettings(admin: SupabaseClient, orgId: string, actor: ContestActor, now = new Date()) {
  if (!isContestAdmin(actor)) return null
  const [{ settings, zone }, ready, words, features] = await Promise.all([readOrg(admin, orgId), workPointsReady(admin, orgId), wordsFor(admin, orgId), loadOrgFeatures(admin, orgId)])
  const v = latestVersion(readVersions(settings))
  const today = todayYmd(zone, now)
  const focus = v?.focus && v.focus.endsOn >= today ? v.focus : null
  return {
    ready,
    message: ready ? null : WORK_POINTS_NOT_READY,
    /** The version this screen shows; sent back with a save so two people never overwrite each other. */
    version: v?.from ?? null,
    on: v?.on ?? false,
    values: v?.values ?? SUGGESTED_VALUES,
    caps: v?.caps ?? SUGGESTED_CAPS,
    /** The actions this company has (doors and contacts only with canvassing on). */
    metrics: shownMetrics(features.canvassing),
    words,
    focus,
    focusLive: !!focus && focus.startsOn <= today,
    focusText: focus ? focusSentence(focus, words) : null,
    today,
    waitDays: POINTS_WAIT_DAYS,
  }
}
export type PointsSettings = NonNullable<Awaited<ReturnType<typeof loadPointsSettings>>>

// ─── The three actions (owner / admin; one audit row each) ───────────────────────────────────────────────────────────

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

async function saveVersion(
  admin: SupabaseClient,
  orgId: string,
  actor: ContestActor,
  sent: unknown,
  action: string,
  build: (last: PointsVersion | null, today: string) => { value: Omit<PointsVersion, 'from'> } | { error: string },
  now: Date
): Promise<{ ok: true } | Fail> {
  if (!isContestAdmin(actor)) return { ok: false, status: 403, error: NOT_ALLOWED }
  if (!(await workPointsReady(admin, orgId))) return { ok: false, status: 409, error: WORK_POINTS_NOT_READY }
  const { settings, zone } = await readOrg(admin, orgId)
  const versions = readVersions(settings)
  const last = latestVersion(versions)
  const built = build(last, todayYmd(zone, now))
  if ('error' in built) return { ok: false, status: 400, error: built.error }
  const next = built.value
  // A double tap or a retry after a lost answer: already saved.
  if (last && same({ on: last.on, values: last.values, caps: last.caps, focus: last.focus }, { on: next.on, values: next.values, caps: next.caps, focus: next.focus })) return { ok: true }
  if ((sent ?? null) !== (last?.from ?? null)) return { ok: false, status: 409, error: 'Someone else just changed this. Reload and try again.' }
  const pays = (v: Pick<PointsVersion, 'on' | 'values'> | null, m: RankMetric) => !!v?.on && v.values[m] > 0
  const starting = (['sat', 'sales'] as const).filter((m) => pays(next, m) && !pays(last, m))
  if (starting.length && !(await rememberWorkedBefore(admin, orgId, actor.id, starting, now))) return { ok: false, status: 500, error: 'Not saved. Try again.' }
  const { error } = await mergeOrgSettings(admin, orgId, { points: { versions: withVersion(versions, next, now) } }, { path: ['sisu'] })
  if (error) return { ok: false, status: 500, error: 'Not saved. Try again.' }
  await writeSisuAudit(admin, orgId, actor.id, action, null, { from: last, to: next })
  return { ok: true }
}

/**
 * When appointments sat or sales START earning, write down the ones that already exist. Saving an old outcome again moves its
 * date to today, so without this list old work would be paid as new. Not written = the change is not saved.
 */
async function rememberWorkedBefore(admin: SupabaseClient, orgId: string, actorId: string, metrics: ReadonlyArray<'sat' | 'sales'>, now: Date): Promise<boolean> {
  try {
    const rows = await fetchPeriodMetricRows(admin, { orgId, startIso: '2000-01-01T00:00:00.000Z', endIso: now.toISOString(), only: ['sits', 'sales'] })
    const detail = {
      at: now.toISOString(),
      sat: metrics.includes('sat') ? rows.sits.map((r) => r.opportunity_id) : [],
      sales: metrics.includes('sales') ? rows.sales.map((r) => r.key ?? r.opportunity_id) : [],
    }
    const { error } = await orgDb(admin, orgId).from('sisu_audit_log').insert({ actor_user_id: actorId, action: BEFORE_ACTION, subject_id: null, detail })
    if (error) throw new Error(error.message)
    return true
  } catch (e) {
    console.error('[sisu-points] earlier work not written down:', e instanceof Error ? e.message : e)
    return false
  }
}

/** A failed read throws: old work must not be paid because the list could not be read. */
async function loadWorkedBefore(admin: SupabaseClient, orgId: string): Promise<WorkedBefore[]> {
  const { data, error } = await orgDb(admin, orgId).from('sisu_audit_log').select('detail').eq('action', BEFORE_ACTION).order('created_at', { ascending: true })
  if (error) throw new Error(`sisu points: earlier work not readable: ${error.message}`)
  return ((data ?? []) as Array<{ detail: { at?: string; sat?: string[]; sales?: string[] } | null }>).map((r) => ({ at: String(r.detail?.at ?? ''), sat: new Set(r.detail?.sat ?? []), sales: new Set(r.detail?.sales ?? []) }))
}

/** Turn points for work on or off, and what each action is worth, from this moment on. */
export const savePointValues = (admin: SupabaseClient, orgId: string, actor: ContestActor, body: Record<string, unknown>, now = new Date()) =>
  saveVersion(admin, orgId, actor, body.version, 'points.values_saved', (last, today) => {
    const c = cleanValues(body)
    if ('error' in c) return c
    const focus = last?.focus && last.focus.endsOn >= today ? last.focus : null
    return { value: { ...c.value, focus: focus?.metrics.some((m) => c.value.values[m] === 0) ? null : focus } }
  }, now)

/** Make one or more actions worth more for some days. Starting today counts from now, not from this morning. */
export const savePointsFocus = (admin: SupabaseClient, orgId: string, actor: ContestActor, body: Record<string, unknown>, now = new Date()) =>
  saveVersion(admin, orgId, actor, body.version, 'points.focus_saved', (last, today) => {
    if (!last?.on) return { error: 'Turn on points for work first.' }
    const c = cleanFocus(body, last.values, today)
    return 'error' in c ? c : { value: { on: last.on, values: last.values, caps: last.caps, focus: c.value } }
  }, now)

/** End the focus now (or drop one that has not started). Work already done keeps its focus points. */
export const endPointsFocus = (admin: SupabaseClient, orgId: string, actor: ContestActor, body: Record<string, unknown>, now = new Date()) =>
  saveVersion(admin, orgId, actor, body.version, 'points.focus_ended', (last) => (last ? { value: { on: last.on, values: last.values, caps: last.caps, focus: null } } : { error: 'There is no focus to end.' }), now)

// ─── The hourly award ────────────────────────────────────────────────────────────────────────────────────────────────

const dayRange = (ymd: string, zone: string) => getCustomDateRange(ymd, ymd, zone)

/** Was anything worth points at any moment of this day? */
function paysOn(versions: readonly PointsVersion[], day: { start: Date; end: Date }): boolean {
  return versions.some((v, i) => v.on && Date.parse(v.from) < day.end.getTime() && (i === versions.length - 1 || Date.parse(versions[i + 1].from) > day.start.getTime()))
}

/** Pay every finished day that is due, oldest first. A day that fails is tried again next hour; later days wait for it. */
export async function settleWorkPoints(admin: SupabaseClient, orgId: string, now = new Date(), deadline = Infinity): Promise<{ days: number }> {
  const { settings, zone } = await readOrg(admin, orgId)
  const versions = readVersions(settings)
  if (!versions.length || !(await workPointsReady(admin, orgId))) return { days: 0 }
  const due = addDaysYmd(todayYmd(zone, now), -(POINTS_WAIT_DAYS + 1))
  const saved = String((settings.sisu as Record<string, unknown> | undefined)?.[SETTLED_KEY] ?? '')
  const firstDay = ymdInZone(new Date(versions[0].from), zone)
  const next = /^\d{4}-\d{2}-\d{2}$/.test(saved) ? addDaysYmd(saved, 1) : firstDay
  if (next > due) return { days: 0 }
  const oldest = addDaysYmd(due, -(MAX_CATCH_UP_DAYS - 1))
  const start = next < oldest ? oldest : next
  if (next < oldest && versions.some((v) => v.on)) await writeSisuAudit(admin, orgId, null, 'points.days_not_paid', null, { from: next, to: addDaysYmd(oldest, -1) })
  const done = async (day: string) => {
    const { error } = await mergeOrgSettings(admin, orgId, { [SETTLED_KEY]: day }, { path: ['sisu'] })
    if (error) throw new Error(`sisu points: settled day not saved: ${error}`)
  }
  let days = 0
  let words: ActionWords | null = null
  let before: WorkedBefore[] | null = null
  for (let day = start; day <= due; day = addDaysYmd(day, 1)) {
    if (Date.now() > deadline) return { days }
    const range = dayRange(day, zone)
    if (paysOn(versions, range)) {
      words ??= await wordsFor(admin, orgId)
      before ??= await loadWorkedBefore(admin, orgId)
      // Doors by the server's receipt time, like contests: a late sync lands on the day it arrived, a phone clock can't move it.
      const rows = await fetchPeriodMetricRows(admin, { orgId, startIso: range.start.toISOString(), endIso: range.end.toISOString(), timeBasis: 'receipt' })
      const ranked = await rankReps(admin, { orgId, viewer: { id: '', role: 'admin' }, scope: 'national', period: range, timeZone: zone, roster: 'competitors', rows, now })
      const contactDispositionIdSet = getContactDispositionIdSet((settings.canvass_dispositions ?? null) as never)
      const ledger = dayLedgerRows({ day, rows, people: [...ranked.setters, ...ranked.closers], versions, timeZone: zone, contactDispositionIdSet, before, words })
      if (ledger.length) {
        const { error } = await orgDb(admin, orgId).from('sisu_points_ledger').upsert(ledger, { onConflict: 'org_id,source_key', ignoreDuplicates: true })
        if (error) throw new Error(`sisu points: ${day} not written: ${error.message}`)
      }
      days++
    }
    if (paysOn(versions, range) || day === due) await done(day)
  }
  return { days }
}
export type { PerAction }
