/**
 * The Gopher's suggestions (server only; owner Nathan 2026-12-23): run the watchers over one company's work, tell the right person, and
 * remember what was said. PAID ONLY: every door here asks for `aiInsights` first (off = nothing read, nothing written, nothing shown).
 * SUGGEST ONLY: nothing here sends marketing, assigns a rep or changes a work area; the one write is the person's own notification.
 *
 * A suggestion IS a notification (type `gopher_area`), so there is no table of its own: `data` holds the evidence, `resolution` the
 * person's answer. One per person per week by construction: the row's id is made from company + person + week, so a second run that
 * week hits the primary key.
 *
 * Who: marketing → owners. Door knocking → sales managers, only while the company uses the Canvass app; no sales manager → owners.
 * Field roles never. A person limited to some work categories gets it counted over those categories only.
 */
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, jobAllowed, type CategoryScope } from '@/lib/category-scope'
import { customerViewPath } from '@/lib/customer-tiles'
import { resolveIsCrewFieldRole, resolveIsFieldRole } from '@/lib/effective-permissions'
import { loadAreaDoors, loadWorkStops } from '@/lib/gopher/area-data'
import { areaCoverage, areaIsQuiet, areaMessage, doorsWorthIt, toldThisWeek, watchAreas, type AreaDoors, type AreaFinding, type Coverage, type GopherAction, type LeftOutJob, type ToldBefore, type WorkStop } from '@/lib/gopher/area-watcher'
import { areaSuggestionsOn, gopherLookedOn, GOPHER_SETTINGS_KEY } from '@/lib/gopher/settings'
import { getOrgFeatures } from '@/lib/org-features-server'
import type { OrgFeatures } from '@/lib/org-features'
import { addDaysYmd, weekdayOfYmd, ymdInZone } from '@/lib/service-plans'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isOwnerProfile } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import { orgTimeZone } from '@/lib/timezone'

export const GOPHER_PREFIX = 'gopher_'
export const GOPHER_AREA_TYPE = 'gopher_area'
export const GOPHER_FEATURE = 'aiInsights' as const

type Person = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: unknown }

/** Whose suggestions these are: owner, sales manager, or nobody's. Field roles are refused first; a custom role that cannot be read is refused too. */
export async function gopherAudience(admin: SupabaseClient, p: Person): Promise<'owner' | 'sales_manager' | null> {
  if (p.active === false || (await resolveIsFieldRole(admin, p)) || (await resolveIsCrewFieldRole(admin, p))) return null
  if (isOwnerProfile(p)) return 'owner'
  return p.role === 'sales_manager' ? 'sales_manager' : null
}

/** Names the work categories a suggestion was counted over, so it is hidden once the person's limit changes. `only:` can never be a category's own slug. */
const scopeKeyOf = (s: CategoryScope): string => (s.limited ? `only:${Array.from(s.allowed).sort().join(',')}` : 'all')
const inScope = <T extends { jobCategory: string | null; customerCategory: string | null }>(rows: readonly T[], s: CategoryScope) => (s.limited ? rows.filter((x) => jobAllowed(s, x.jobCategory, x.customerCategory)) : rows)

export type CompanyWork = { orgId: string; stops: WorkStop[]; leftOut: LeftOutJob[]; timeZone: string; today: string; now: Date }

export async function loadCompanyWork(admin: SupabaseClient, orgId: string, now: Date, features: Pick<OrgFeatures, 'projectTools'>): Promise<CompanyWork> {
  const { data, error } = await admin.from('orgs').select('address, timezone').eq('id', orgId).maybeSingle()
  if (error) throw new Error(`company: ${error.message}`)
  const org = (data ?? {}) as { address?: string | null; timezone?: unknown }
  const timeZone = orgTimeZone(org.timezone)
  const today = ymdInZone(now, timeZone)
  const work = await loadWorkStops(admin, orgId, { today, timeZone, companyAddress: org.address ?? null, projectTools: features.projectTools })
  return { orgId, ...work, timeZone, today, now }
}

export type Look = { findings: AreaFinding[]; nothing: string | null; coverage: Coverage & { jobsWithoutADate: number; pastJobsNotMarkedDone: number } }

/** What the watcher sees over the work THIS person may see. */
export function lookFor(w: CompanyWork, scope: CategoryScope): Look {
  const input = { stops: inScope(w.stops, scope), today: w.today }
  const leftOut = inScope(w.leftOut, scope)
  const count = (why: LeftOutJob['why']) => leftOut.filter((j) => j.why === why).length
  return { ...watchAreas(input), coverage: { ...areaCoverage(input), jobsWithoutADate: count('no_date'), pastJobsNotMarkedDone: count('not_marked_done') } }
}

export const doorsAt = (admin: SupabaseClient, w: CompanyWork, f: AreaFinding): Promise<AreaDoors> => loadAreaDoors(admin, w.orgId, f, w)

export type AreasNow = Look & { doors: Map<AreaFinding, AreaDoors> }

const LOOK_CACHE_MS = 5 * 60_000
const LOOK_CACHE_MAX = 200
const lookCache = new Map<string, { at: number; value: Promise<AreasNow> }>()
/** Test hook. */
export const clearGopherCache = (): void => lookCache.clear()

/**
 * What the watcher sees now, for a person asking through their own AI. Kept 5 minutes per company AND work-category limit (so nobody is
 * answered from someone else's scope); simultaneous asks share one read, a failed one is not kept. It holds findings only: the CALLER
 * checks the add-on and the person's role on every ask, before this.
 */
export function areasNow(admin: SupabaseClient, orgId: string, scope: CategoryScope, features: Pick<OrgFeatures, 'canvassing' | 'projectTools'>, now: Date): Promise<AreasNow> {
  const key = [orgId, scopeKeyOf(scope), features.canvassing, features.projectTools].join('|')
  const hit = lookCache.get(key)
  if (hit && Date.now() - hit.at < LOOK_CACHE_MS) return hit.value
  const value = (async () => {
    const work = await loadCompanyWork(admin, orgId, now, features)
    const look = lookFor(work, scope)
    const doors = new Map(features.canvassing ? await Promise.all(look.findings.map(async (f) => [f, await doorsAt(admin, work, f)] as const)) : [])
    return { ...look, doors }
  })()
  if (lookCache.size >= LOOK_CACHE_MAX) lookCache.clear()
  lookCache.set(key, { at: Date.now(), value })
  value.catch(() => lookCache.get(key)?.value === value && lookCache.delete(key))
  return value
}

const at5 = (n: number) => n.toFixed(5)
/** The Canvass map on the middle of the area. */
export const areaMapPath = (c: { lat: number; lng: number }): string => `/canvass?at=${at5(c.lat)},${at5(c.lng)}`
/** The Customers page on the homes behind one suggestion (the id is the person's own notification). */
export const areaCustomersPath = (id: string): string => `${customerViewPath('everyone')}&area=${id}`

/** Monday of the company's week. */
const weekOf = (today: string) => addDaysYmd(today, -((weekdayOfYmd(today) + 6) % 7))

export function weeklyId(orgId: string, userId: string, today: string): string {
  const h = createHash('sha256').update(`gopher|${orgId}|${userId}|${weekOf(today)}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

type StoredArea = { center?: { lat: number; lng: number }; radiusMiles?: number; homes?: number; name?: string; from?: string; to?: string; customerIds?: string[] }
type StoredData = { area?: StoredArea; actions?: GopherAction[]; scope?: string } | null

async function toldBefore(admin: SupabaseClient, orgId: string, userId: string): Promise<ToldBefore[]> {
  const { data, error } = await orgDb(admin, orgId).from('notifications').select('created_at, resolution, data').eq('recipient_user_id', userId).eq('type', GOPHER_AREA_TYPE).order('created_at', { ascending: false }).limit(200)
  // Not readable = nobody can say what was already suggested: say nothing.
  if (error) throw new Error(`earlier suggestions: ${error.message}`)
  return ((data ?? []) as Array<{ created_at: string; resolution: string | null; data: StoredData }>).map((r) => ({
    at: r.created_at,
    center: r.data?.area?.center ?? null,
    radiusMiles: r.data?.area?.radiusMiles ?? 0,
    homes: r.data?.area?.homes ?? 0,
    answer: r.resolution === 'not_now' || r.resolution === 'not_useful' ? r.resolution : null,
  }))
}

export type GopherRun = { orgId: string; told: number; skipped?: 'off' | 'nobody_due' }

type RunnableOrg = { id: string; timezone: string; settings: Record<string, unknown> | null }

/** Not looked at yet on the company's own day (the cron runs a few times each morning so a run cut short is finished by the next). */
export const gopherDue = (org: RunnableOrg, now: Date): boolean => {
  const stored = org.settings?.[GOPHER_SETTINGS_KEY]
  return areaSuggestionsOn(stored) && gopherLookedOn(stored) !== ymdInZone(now, org.timezone)
}

export async function markLooked(admin: SupabaseClient, org: RunnableOrg, now: Date): Promise<void> {
  const { error } = await mergeOrgSettings(admin, org.id, { lookedOn: ymdInZone(now, org.timezone) }, { path: [GOPHER_SETTINGS_KEY] })
  // Not saved = the company is looked at again next hour; the one-a-week rule still holds.
  if (error) console.error('[gopher] day not marked', { orgId: org.id, error })
}

/** One company, once a morning: at most one new suggestion per person. */
export async function runGopherForOrg(admin: SupabaseClient, orgId: string, now: Date): Promise<GopherRun> {
  const features = await getOrgFeatures(orgId)
  if (!features[GOPHER_FEATURE]) return { orgId, told: 0, skipped: 'off' }

  const { data, error } = await orgDb(admin, orgId).from('users').select('*').eq('active', true)
  if (error) throw new Error(`people: ${error.message}`)
  const people = ((data ?? []) as Array<Person & { crm_login?: boolean | null; is_test_account?: boolean | null }>).filter((u) => u.crm_login !== false && u.is_test_account !== true)
  const owners: Person[] = []
  const managers: Person[] = []
  for (const p of people) {
    const who = await gopherAudience(admin, p)
    if (who === 'owner') owners.push(p)
    else if (who === 'sales_manager') managers.push(p)
  }
  const doorsTo = new Set((!features.canvassing ? [] : managers.length ? managers : owners).map((p) => p.id))
  const due: Array<{ person: Person; actions: GopherAction[]; told: ToldBefore[] }> = []
  for (const person of [...owners, ...managers]) {
    const actions: GopherAction[] = [...(owners.includes(person) ? (['marketing'] as const) : []), ...(doorsTo.has(person.id) ? (['doors'] as const) : [])]
    if (!actions.length) continue
    const told = await toldBefore(admin, orgId, person.id)
    if (!toldThisWeek(told, now)) due.push({ person, actions, told })
  }
  if (!due.length) return { orgId, told: 0, skipped: 'nobody_due' }

  const work = await loadCompanyWork(admin, orgId, now, features)
  const looks = new Map<string, Look>()
  const doorsSeen = new Map<AreaFinding, AreaDoors>()
  let told = 0
  for (const d of due) {
    const scope = categoryScopeOf(d.person)
    const scopeKey = scopeKeyOf(scope)
    const look = looks.get(scopeKey) ?? lookFor(work, scope)
    looks.set(scopeKey, look)
    for (const f of look.findings) {
      if (areaIsQuiet(f, d.told, now)) continue
      let doors: AreaDoors | null = null
      if (d.actions.includes('doors')) {
        doors = doorsSeen.get(f) ?? (await doorsAt(admin, work, f))
        doorsSeen.set(f, doors)
      }
      const actions = d.actions.filter((a) => a !== 'doors' || (doors && doorsWorthIt(doors)))
      if (!actions.length) continue
      if (await tell(admin, work, d.person.id, f, actions, doors, scopeKey)) told += 1
      break
    }
  }
  return { orgId, told }
}

async function tell(admin: SupabaseClient, w: CompanyWork, userId: string, f: AreaFinding, actions: GopherAction[], doors: AreaDoors | null, scope: string): Promise<boolean> {
  const { title, body } = areaMessage(f, actions)
  const id = weeklyId(w.orgId, userId, w.today)
  const link = actions.includes('marketing') ? areaCustomersPath(id) : areaMapPath(f.center)
  const { error } = await orgDb(admin, w.orgId).from('notifications').insert({
    id,
    recipient_user_id: userId,
    actor_user_id: null,
    type: GOPHER_AREA_TYPE,
    title,
    body,
    link_url: link,
    created_at: w.now.toISOString(),
    data: { area: actions.includes('marketing') ? f : { ...f, customerIds: [] }, actions, scope, doors, map_url: actions.includes('doors') ? areaMapPath(f.center) : null },
  })
  if (error) {
    if (error.code === '23505') return false // told this week by another run
    throw new Error(`suggestion not saved: ${error.message}`)
  }
  // Loaded when needed: the push module pulls in a JWT library the rest of this file must not drag into every importer.
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  sendPushToUserBackground(userId, title, body.slice(0, 140), { type: GOPHER_AREA_TYPE, url: link })
  return true
}

type BellRow = { type?: string | null; data?: unknown; read_at?: string | null; org_id?: string | null }
const isGopher = (r: BellRow) => String(r.type ?? '').startsWith(GOPHER_PREFIX)

/**
 * Suggestions a person may still see, checked each time they are read against their user row as it is NOW (an open bell stream holds the
 * profile it connected with): the add-on on, this company, still active, still an owner / sales manager, the same work categories, and
 * door suggestions only while the company knocks doors. Anything that cannot be read hides them. Every other notification passes
 * through, and with no suggestion in the list nothing is read.
 */
export async function withVisibleSuggestions<T extends BellRow>(admin: SupabaseClient, p: Person, rows: T[]): Promise<T[]> {
  if (!rows.some(isGopher)) return rows
  const features = await getOrgFeatures(p.org_id)
  const { data: live, error } = features[GOPHER_FEATURE] ? await orgDb(admin, p.org_id).from('users').select('*').eq('id', p.id).eq('active', true).maybeSingle() : { data: null, error: null }
  const now = error ? null : (live as Person | null)
  const who = now ? await gopherAudience(admin, now) : null
  const scope = scopeKeyOf(categoryScopeOf(now))
  return rows.filter((r) => {
    if (!isGopher(r)) return true
    const d = r.data as StoredData
    if (!who || !d?.actions || d.scope !== scope || r.org_id !== p.org_id) return false
    if (!d.actions.includes('marketing') && !features.canvassing) return false
    return who === 'owner' || !d.actions.includes('marketing')
  })
}

/** The unread number: `others` = unread without suggestions; the visible suggestions in the list are added (at most one a week). */
export const unreadWithSuggestions = (others: number, visible: readonly BellRow[]): number => others + visible.filter((r) => isGopher(r) && !r.read_at).length

/** One of the person's OWN suggestions, while they may still see it. */
export async function loadMySuggestion(admin: SupabaseClient, p: Person, id: string): Promise<StoredArea | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data, error } = await orgDb(admin, p.org_id).from('notifications').select('type, data, org_id').eq('recipient_user_id', p.id).eq('type', GOPHER_AREA_TYPE).eq('id', id).maybeSingle()
  if (error || !data) return null
  const [row] = await withVisibleSuggestions(admin, p, [data as BellRow])
  return (row?.data as StoredData)?.area ?? null
}

export type GopherAnswer = 'not_now' | 'not_useful'

/** "Not now" / "Not useful" on the person's own suggestion. Kept on the notification itself. */
export async function answerSuggestion(admin: SupabaseClient, p: Person, id: string, answer: GopherAnswer, now = new Date()): Promise<boolean> {
  if (!(await loadMySuggestion(admin, p, id))) return false
  const db = orgDb(admin, p.org_id)
  const patch = { resolution: answer, resolved_at: now.toISOString(), read_at: now.toISOString() }
  const { data, error } = await db.from('notifications').update(patch).eq('recipient_user_id', p.id).eq('type', GOPHER_AREA_TYPE).eq('id', id).select('id')
  if (error) throw new Error(error.message)
  return (data ?? []).length > 0
}
