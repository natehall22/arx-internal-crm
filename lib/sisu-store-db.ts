/**
 * Sisu points and the prize store. Points come from contest places (lib/sisu-contests-db.ts writes them), from the work
 * itself when an owner turned that on (lib/sisu-work-points-db.ts writes them) and, rarely, an
 * owner's adjustment (a new ledger row with a reason; the ledger is append-only, so nothing is ever edited). A rep
 * requests a prize (the points are held), the OWNER approves it and marks it delivered, and only then do the points come
 * off (one ledger row, once ever). Declining gives the held points straight back. Each step is ONE function with its
 * permission check and an audit row; the screens and the AI connector's prepare → approve call the same functions.
 *
 * Every number the screens show (balance, held, "need N more", next prize, stock left, dollars) is computed HERE.
 * A balance is always SUM(delta) - points on open requests.
 *
 * Photos, stock limits, adjustments and dollar costs need migration 202612230100; before it is applied the store works
 * as before and `extrasReady` is false. Dollars live in `sisu_prize_costs` (no signed-in access at all) and are only
 * put in a payload for a `reports:financials` holder.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { photoHref, safePhotoUrl, STORE_ITEM_PHOTO } from '@/lib/entity-photo'
import { contestsAvailable, CONTESTS_UNAVAILABLE, loadCompetitors, writeSisuAudit } from '@/lib/sisu-contests-db'
import { CONTEST_METRIC_LABELS, initialRedemptionStatus, isContestAdmin, nextRedemptionStatus, ordinal, pointsSummary, redemptionPointsKey, type ContestActor, type RedemptionAction, type RedemptionStatus } from '@/lib/sisu-contest-rules'
import { sendSisuNotice } from '@/lib/sisu-heats'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { isMissingColumn, isMissingFunctionNamed } from '@/lib/supabase/errors'
import { isOwnerProfile } from '@/lib/super-admin'
import { groupWorkDays } from '@/lib/sisu-work-points'
import { loadEarnInfo } from '@/lib/sisu-work-points-db'
import { orgDb } from '@/lib/supabase/org-db'
import { orgTimeZone, ymdInZone, zonedInstant } from '@/lib/timezone'

export type StoreItem = {
  id: string
  name: string
  points: number
  active: boolean
  /** The photo's app address (needs sign-in), or null. */
  image_url?: string | null
  /** Total units ever offered; null = no limit. */
  stock?: number | null
  /** Units left (stock minus requests that are waiting, approved or delivered); null = no limit. */
  left?: number | null
  /** Points the viewer is short of this prize (0 = can request). */
  short?: number
  /** How far the viewer's free points go toward it, 0-100 (100 = can request). */
  pct?: number
  /** The viewer already has an open request for it (display only: the card says so instead of offering Request again). */
  myOpen?: 'requested' | 'approved' | null
  /** Dollar cost in cents: only in the Manage payload, only for reports:financials holders. */
  cost_cents?: number | null
}
export type Redemption = { id: string; user_id: string; item_id?: string | null; item_name: string; points: number; status: RedemptionStatus; requested_at: string; decided_at: string | null; handed_out_at: string | null; reason?: string | null; image_url?: string | null }
export type NextPrize = { id: string; name: string; points: number; need: number; pct: number; image_url: string | null }
export type EarnContest = { id: string; name: string; metricLabel: string; upcoming: boolean; startsAt: string; endsAt: string; places: Array<{ place: string; points: number }> }
export type LedgerRow = { id?: string; delta: number; reason: string; created_at: string }
/** The rep's one Activity list: points earned or adjusted, and prize requests (held, delivered, declined, cancelled), newest first. */
export type ActivityRow = { id: string; at: string; kind: 'points'; delta: number; label: string } | { id: string; at: string; kind: 'request'; request: Redemption }
/** A prize the rep can request right now (the hero's "You can get"). */
export type CanGet = { id: string; name: string; points: number; image_url: string | null }

const REDEMPTION_COLS = 'id, user_id, item_id, item_name, points, status, requested_at, decided_at, handed_out_at'
const ITEM_COLS = 'id, name, points, active'
/** Requests in these states use up a unit of a limited prize. */
const USES_STOCK = ['requested', 'approved', 'handed_out']
const STORE_LINK = '/sisu/store'
const MANAGE_LINK = '/sisu/store/manage'
export const EXTRAS_NOT_READY = 'This turns on after one database update that is waiting for the owner to approve.'

type Fail = { ok: false; status: 400 | 403 | 404 | 409 | 500; error: string }

/** The owner (super admin or the owner role) approves, delivers, declines and adjusts points. */
export const mayRunStore = (actor: ContestActor): boolean => isOwnerProfile(actor)

const cleanText = (v: unknown, max: number): string =>
  String(v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .trim()
    .slice(0, max)

type FullLedgerRow = LedgerRow & { id: string; user_id: string; source: string; redemption_id: string | null }
async function ledgerRows(admin: SupabaseClient, orgId: string, userId?: string): Promise<FullLedgerRow[]> {
  const db = orgDb(admin, orgId)
  return fetchSupabaseAllPages<FullLedgerRow>((from, to) => {
    const q = db.from('sisu_points_ledger').select('id, user_id, delta, reason, created_at, source, redemption_id')
    return (userId ? q.eq('user_id', userId) : q).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
  })
}

type Balance = { balance: number; held: number; available: number }
const NO_POINTS: Balance = { balance: 0, held: 0, available: 0 }

/**
 * THE balance reader (every screen, check and the AI use it): SUM(ledger) minus the points on open requests, per person.
 * Both reads are paged (never a `limit`), so the 501st row or the 201st open request still counts.
 */
export async function loadBalances(admin: SupabaseClient, orgId: string, userId?: string) {
  const db = orgDb(admin, orgId)
  const [ledger, open] = await Promise.all([
    ledgerRows(admin, orgId, userId),
    fetchSupabaseAllPages<{ id: string; user_id: string; points: number; status: string }>((from, to) => {
      const q = db.from('sisu_prize_redemptions').select('id, user_id, points, status').in('status', ['requested', 'approved'])
      return (userId ? q.eq('user_id', userId) : q).order('id', { ascending: true }).range(from, to)
    }),
  ])
  const byUser = new Map<string, { ledger: typeof ledger; open: typeof open }>()
  const slot = (id: string) => byUser.get(id) ?? byUser.set(id, { ledger: [], open: [] }).get(id)!
  for (const l of ledger) slot(l.user_id).ledger.push(l)
  for (const r of open) slot(r.user_id).open.push(r)
  const balances = new Map<string, Balance>(Array.from(byUser, ([id, v]) => [id, pointsSummary(v.ledger, v.open)]))
  return { ledger, balances }
}

export async function loadPoints(admin: SupabaseClient, orgId: string, userId: string) {
  const { ledger, balances } = await loadBalances(admin, orgId, userId)
  const recent = groupWorkDays(ledger).slice(0, 20)
  const history: LedgerRow[] = recent.map((r) => ({ id: r.id, delta: r.delta, reason: r.reason, created_at: r.created_at }))
  return { ...(balances.get(userId) ?? NO_POINTS), history, recent }
}

/** The store's items. `extrasReady` false = migration 202612230100 is not applied (no stock column yet); `photosReady` false = 202612311100 is not. */
async function loadItems(admin: SupabaseClient, orgId: string): Promise<{ items: StoreItem[]; extrasReady: boolean; photosReady: boolean }> {
  const db = orgDb(admin, orgId)
  const read = (cols: string) => db.from('sisu_store_items').select(cols).order('points', { ascending: true }).order('name', { ascending: true })
  let extrasReady = true
  let photosReady = true
  let { data, error } = await read(`${ITEM_COLS}, image_url, stock, photo_path`)
  if (error && isMissingColumn(error, 'photo_path')) {
    photosReady = false
    ;({ data, error } = await read(`${ITEM_COLS}, image_url, stock`))
  }
  if (error && (isMissingColumn(error, 'image_url') || isMissingColumn(error, 'stock'))) {
    extrasReady = false
    photosReady = false
    ;({ data, error } = await read(ITEM_COLS))
  }
  if (error) throw new Error(error.message)
  const items = ((data ?? []) as Array<StoreItem & { photo_path?: string | null }>).map(({ photo_path, ...i }) => ({ ...i, image_url: photoHref(STORE_ITEM_PHOTO, orgId, i.id, photo_path) ?? safePhotoUrl(i.image_url), stock: i.stock ?? null, left: null as number | null }))
  const limited = items.filter((i) => i.stock !== null)
  if (limited.length) {
    const used = await usedStock(admin, orgId, limited.map((i) => i.id))
    for (const i of limited) i.left = Math.max(0, (i.stock as number) - (used.get(i.id) ?? 0))
  }
  return { items, extrasReady, photosReady }
}

async function usedStock(admin: SupabaseClient, orgId: string, itemIds: string[]): Promise<Map<string, number>> {
  const db = orgDb(admin, orgId)
  const rows = await fetchSupabaseAllPages<{ item_id: string }>((from, to) =>
    db.from('sisu_prize_redemptions').select('id, item_id').in('item_id', itemIds).in('status', USES_STOCK).order('id', { ascending: true }).range(from, to)
  )
  const out = new Map<string, number>()
  for (const r of rows) out.set(r.item_id, (out.get(r.item_id) ?? 0) + 1)
  return out
}

/** The owner's words on a declined request (kept in the audit row, so no new column). */
async function declineReasons(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!ids.length) return out
  const { data } = await orgDb(admin, orgId).from('sisu_audit_log').select('subject_id, detail').eq('action', 'redemption.decline').in('subject_id', ids)
  for (const r of (data ?? []) as Array<{ subject_id: string; detail: { reason?: string } | null }>) if (r.detail?.reason) out.set(r.subject_id, r.detail.reason)
  return out
}

/** Live contests this person is in that pay points (started, not ended), ending soonest first. Cash is never part of this. */
export async function loadEarn(admin: SupabaseClient, orgId: string, userId: string, now: Date): Promise<EarnContest[]> {
  const db = orgDb(admin, orgId)
  const { data: mine } = await db.from('sisu_contest_entrants').select('contest_id').eq('user_id', userId)
  const ids = ((mine ?? []) as Array<{ contest_id: string }>).map((r) => r.contest_id)
  if (!ids.length) return []
  const rows = await selectIn<{ id: string; name: string; metric: keyof typeof CONTEST_METRIC_LABELS; starts_at: string; ends_at: string; rewards: unknown; parent_id: string | null }>(ids, (chunk) =>
    db.from('sisu_contests').select('id, name, metric, starts_at, ends_at, rewards, parent_id, status').in('id', chunk).eq('status', 'open').lte('starts_at', now.toISOString()).gt('ends_at', now.toISOString())
  )
  return rows
    .filter((c) => !c.parent_id)
    .map((c) => ({
      id: c.id,
      name: c.name,
      metricLabel: CONTEST_METRIC_LABELS[c.metric] ?? String(c.metric),
      upcoming: new Date(c.starts_at).getTime() > now.getTime(),
      startsAt: c.starts_at,
      endsAt: c.ends_at,
      places: (Array.isArray(c.rewards) ? (c.rewards as Array<{ place?: number; points?: number | null }>) : [])
        .filter((r) => Number(r.points) > 0)
        .map((r) => ({ place: ordinal(Number(r.place)), points: Number(r.points) })),
    }))
    .filter((c) => c.places.length > 0)
    .sort((a, b) => a.endsAt.localeCompare(b.endsAt))
    .slice(0, 5)
}

/** The most one of these contests pays for a place. */
export const topPlacePoints = (earn: readonly EarnContest[]): number => earn.reduce((m, c) => Math.max(m, ...c.places.map((p) => p.points)), 0)

/** The closest prize still out of reach (in stock, active): the progress bar. */
export function nextPrize(items: readonly StoreItem[], available: number): NextPrize | null {
  const n = items.filter((i) => i.active && i.left !== 0 && i.points > available).sort((a, b) => a.points - b.points)[0]
  if (!n) return null
  const have = Math.max(0, available)
  return { id: n.id, name: n.name, points: n.points, need: n.points - have, pct: Math.floor((have / n.points) * 100), image_url: n.image_url ?? null }
}

/** The priciest prize the rep can request now (active, in stock, covered by free points), or null. */
export function canGetPrize(items: readonly StoreItem[], available: number): CanGet | null {
  const n = items.filter((i) => i.active && i.left !== 0 && i.points <= available).sort((a, b) => b.points - a.points)[0]
  return n ? { id: n.id, name: n.name, points: n.points, image_url: n.image_url ?? null } : null
}

/** The rep's prize order: ones they can get first, then by points; out of stock last. */
export function storeOrder(items: StoreItem[]): StoreItem[] {
  const rank = (i: StoreItem) => (i.left === 0 ? 2 : (i.short ?? 0) > 0 ? 1 : 0)
  return [...items].sort((a, b) => rank(a) - rank(b) || a.points - b.points || a.name.localeCompare(b.name))
}

/** One Activity list: requests as they stand, plus ledger rows that are not a request's own debit / give-back. */
export function activityRows(mine: readonly Redemption[], ledger: ReadonlyArray<{ id: string; delta: number; reason: string; created_at: string; source?: string; redemption_id?: string | null }>): ActivityRow[] {
  const shown = new Set(mine.map((r) => r.id))
  const rows: ActivityRow[] = [
    ...mine.map((r) => ({ id: `r:${r.id}`, at: r.handed_out_at ?? r.decided_at ?? r.requested_at, kind: 'request' as const, request: r })),
    ...ledger.filter((l) => !(l.source === 'redemption' && l.redemption_id && shown.has(l.redemption_id))).map((l) => ({ id: `l:${l.id}`, at: l.created_at, kind: 'points' as const, delta: Number(l.delta) || 0, label: l.reason })),
  ]
  return rows.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
}

/** Requests that need the owner (waiting or approved, not yet delivered): ONE count for the Manage badge and the Requests tab. */
async function openRequestCount(admin: SupabaseClient, orgId: string): Promise<number> {
  const { count, error } = await orgDb(admin, orgId).from('sisu_prize_redemptions').select('id', { count: 'exact', head: true }).in('status', ['requested', 'approved'])
  if (error) throw new Error(error.message)
  return count ?? 0
}

async function orgZone(admin: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await admin.from('orgs').select('timezone').eq('id', orgId).maybeSingle()
  return orgTimeZone((data as { timezone?: string | null } | null)?.timezone)
}

async function namesFor(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const db = orgDb(admin, orgId)
  const people = await selectIn<{ id: string; full_name: string | null }>(Array.from(new Set(ids)), (chunk) => db.from('users').select('id, full_name').in('id', chunk))
  return new Map(people.map((p) => [p.id, p.full_name || 'Unknown']))
}

/** The rep's store: balance, next prize, prizes, how to earn, my requests. The owner also gets every open request. */
export async function loadStore(admin: SupabaseClient, orgId: string, actor: ContestActor, now = new Date()) {
  if (!(await contestsAvailable(admin, orgId))) return { available: false as const, message: CONTESTS_UNAVAILABLE }
  const db = orgDb(admin, orgId)
  const owner = mayRunStore(actor)
  const [{ items }, mineRes, points, open, earn, timeZone, work] = await Promise.all([
    loadItems(admin, orgId),
    db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).eq('user_id', actor.id).order('requested_at', { ascending: false }).limit(20),
    loadPoints(admin, orgId, actor.id),
    db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).in('status', ['requested', 'approved']).order('requested_at', { ascending: true }).limit(100),
    loadEarn(admin, orgId, actor.id, now),
    orgZone(admin, orgId),
    loadEarnInfo(admin, orgId, actor, now),
  ])
  const free = Math.max(0, points.available)
  const rows = (mineRes.data ?? []) as Redemption[]
  const myOpen = new Map<string, 'requested' | 'approved'>()
  for (const r of rows) if (r.item_id && (r.status === 'requested' || r.status === 'approved') && !myOpen.has(r.item_id)) myOpen.set(r.item_id, r.status)
  const all = storeOrder(items.map((i) => ({ ...i, short: Math.max(0, i.points - free), pct: Math.min(100, Math.floor((free / i.points) * 100)), myOpen: myOpen.get(i.id) ?? null })))
  const reasons = await declineReasons(admin, orgId, rows.filter((r) => r.status === 'declined').map((r) => r.id))
  const images = new Map(items.map((i) => [i.id, i.image_url ?? null]))
  const mine = rows.map((r) => ({ ...r, reason: reasons.get(r.id) ?? null, image_url: r.item_id ? images.get(r.item_id) ?? null : null }))
  const openRows = (open.data ?? []) as Redemption[]
  let queue: Array<Redemption & { who: string }> = []
  if (owner && openRows.length) {
    const names = await namesFor(admin, orgId, openRows.map((r) => r.user_id))
    queue = openRows.map((r) => ({ ...r, who: names.get(r.user_id) ?? 'Unknown' }))
  }
  const { recent, ...shownPoints } = points
  return {
    available: true as const,
    items: isContestAdmin(actor) ? all : all.filter((i) => i.active),
    mine,
    points: shownPoints,
    next: nextPrize(all, points.available),
    canGet: canGetPrize(all.filter((i) => !i.myOpen), points.available),
    activity: activityRows(mine, recent),
    earn,
    /** The most one live contest pays for a place (the "up to N pts" line). */
    earnTop: topPlacePoints(earn),
    /** What the work itself earns, and today's focus (off = contests only). */
    work,
    timeZone,
    queue,
    canRunStore: owner,
    canEditItems: isContestAdmin(actor),
    /** Requests that need the owner (the "Manage store" badge, same count as the Requests tab); 0 for everyone who cannot manage. */
    waiting: isContestAdmin(actor) ? await openRequestCount(admin, orgId) : 0,
  }
}

/** Cents by ref (item, request, or the company id = monthly budget). null = table not there yet. */
async function loadCosts(admin: SupabaseClient, orgId: string, refs: string[]): Promise<Map<string, number> | null> {
  const db = orgDb(admin, orgId)
  try {
    const rows = await selectIn<{ ref_id: string; cost_cents: number }>(refs, (chunk) => db.from('sisu_prize_costs').select('ref_id, cost_cents').in('ref_id', chunk))
    return new Map(rows.map((r) => [r.ref_id, r.cost_cents]))
  } catch (e) {
    console.warn('[sisu-store] costs not read:', e instanceof Error ? e.message : e)
    return null
  }
}

/** The Manage store screens (owner / admin). `money` = the viewer holds reports:financials (the route decides it). */
export async function loadStoreManage(admin: SupabaseClient, orgId: string, actor: ContestActor, opts: { money: boolean }, now = new Date()) {
  if (!isContestAdmin(actor)) return null
  if (!(await contestsAvailable(admin, orgId))) return { available: false as const, message: CONTESTS_UNAVAILABLE }
  const db = orgDb(admin, orgId)
  const zone = await orgZone(admin, orgId)
  const [{ items, extrasReady, photosReady }, openRes, doneRes, { ledger, balances }, comp] = await Promise.all([
    loadItems(admin, orgId),
    // The queue list (display only); balances never come from it.
    db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).in('status', ['requested', 'approved']).order('requested_at', { ascending: true }).limit(200),
    db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).in('status', ['handed_out', 'declined', 'cancelled']).order('requested_at', { ascending: false }).limit(30),
    loadBalances(admin, orgId),
    loadCompetitors(admin, orgId),
  ])
  if (openRes.error || doneRes.error) throw new Error((openRes.error ?? doneRes.error)!.message)
  const open = (openRes.data ?? []) as Redemption[]
  const done = (doneRes.data ?? []) as Redemption[]
  const names = await namesFor(admin, orgId, [...open, ...done].map((r) => r.user_id).concat(Array.from(balances.keys()), comp.people.map((p) => p.id)))
  const reasons = await declineReasons(admin, orgId, done.filter((r) => r.status === 'declined').map((r) => r.id))
  const images = new Map(items.map((i) => [i.id, i.image_url ?? null]))
  const dress = (r: Redemption) => ({ ...r, who: names.get(r.user_id) ?? 'Unknown', reason: reasons.get(r.id) ?? null, image_url: r.item_id ? images.get(r.item_id) ?? null : null })

  // Everyone who can earn or has ever had points (or holds some), from the ONE balance reader.
  const ids = Array.from(new Set(comp.people.filter((p) => p.active !== false && comp.isCompetitor(p.id)).map((p) => p.id).concat(Array.from(balances.keys()))))
  const people = ids
    .map((id) => {
      const s = balances.get(id) ?? NO_POINTS
      return { id, name: names.get(id) ?? 'Unknown', balance: s.balance, available: s.available }
    })
    .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name))

  let shown: StoreItem[] = items
  let budget: { budgetCents: number | null; approvedCents: number; waitingCents: number; month: string } | null = null
  if (opts.money && extrasReady) {
    const monthStart = zonedInstant(`${ymdInZone(now, zone).slice(0, 7)}-01`, '00:00', zone).toISOString()
    // Both paged: the month's totals count every row (the queue list above is capped for display only).
    const [approved, waiting] = await Promise.all([
      fetchSupabaseAllPages<{ id: string }>((from, to) => db.from('sisu_prize_redemptions').select('id').in('status', ['approved', 'handed_out']).gte('decided_at', monthStart).order('id', { ascending: true }).range(from, to)),
      fetchSupabaseAllPages<{ id: string }>((from, to) => db.from('sisu_prize_redemptions').select('id').eq('status', 'requested').order('id', { ascending: true }).range(from, to)),
    ])
    const costs = await loadCosts(admin, orgId, [orgId, ...items.map((i) => i.id), ...approved.map((r) => r.id), ...waiting.map((r) => r.id)])
    if (costs) {
      const sum = (rows: Array<{ id: string }>) => rows.reduce((s, r) => s + (costs.get(r.id) ?? 0), 0)
      shown = items.map((i) => ({ ...i, cost_cents: costs.get(i.id) ?? null }))
      budget = { budgetCents: costs.get(orgId) ?? null, approvedCents: sum(approved), waitingCents: sum(waiting), month: new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: zone }).format(now) }
    }
  }
  return {
    available: true as const,
    items: shown,
    /** Requests that need the owner: the Requests tab count (same function as the rep page's Manage badge). */
    toDo: await openRequestCount(admin, orgId),
    queue: open.map(dress),
    recent: done.map(dress),
    people,
    history: groupWorkDays(ledger).slice(0, 100).map((l) => ({ id: l.id, who: names.get(l.user_id) ?? 'Unknown', delta: l.delta, reason: l.reason, created_at: l.created_at })),
    budget,
    timeZone: zone,
    canRunStore: mayRunStore(actor),
    extrasReady,
    photosReady,
  }
}

/** Dollars typed by a person → cents. null = blank (clear it); undefined = not a sensible amount. */
export function centsFrom(v: unknown): number | null | undefined {
  const s = String(v ?? '').trim().replace(/^\$/, '').replace(/,/g, '')
  if (s === '') return null
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return undefined
  return Math.round(Number(s) * 100)
}

async function saveCost(admin: SupabaseClient, orgId: string, actorId: string, refId: string, cents: number | null): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const { error } = cents === null
    ? await db.from('sisu_prize_costs').delete().eq('ref_id', refId)
    : await db.from('sisu_prize_costs').upsert({ ref_id: refId, cost_cents: cents, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: 'org_id,ref_id' })
  if (error) console.warn('[sisu-store] cost not saved:', error.message)
  return !error
}

/**
 * Add, edit, retire or bring back a prize (owner / admin). `left` (optional): units left, '' = no limit; absent = unchanged.
 * `cost` (dollars) is read only for a reports:financials holder (`opts.money`); for anyone else it is left alone.
 */
export async function saveStoreItem(admin: SupabaseClient, orgId: string, actor: ContestActor, body: { id?: unknown; name?: unknown; points?: unknown; active?: unknown; left?: unknown; cost?: unknown }, opts: { money?: boolean } = {}): Promise<{ ok: true; id: string } | Fail> {
  if (!isContestAdmin(actor)) return { ok: false, status: 403, error: 'Only an owner or admin edits the store.' }
  const name = cleanText(body.name, 80)
  const points = Number(body.points)
  if (!name) return { ok: false, status: 400, error: 'Give the prize a name.' }
  if (!Number.isInteger(points) || points < 1 || points > 1_000_000) return { ok: false, status: 400, error: 'Points are a whole number above 0.' }
  const cents = opts.money && body.cost !== undefined ? centsFrom(body.cost) : null
  if (cents === undefined) return { ok: false, status: 400, error: 'Cost is a dollar amount, like 35 or 34.99.' }
  const id = typeof body.id === 'string' && body.id ? body.id : null
  const db = orgDb(admin, orgId)
  const row: Record<string, unknown> = { name, points, active: body.active !== false }
  if (body.left !== undefined) {
    const blank = body.left === null || String(body.left).trim() === ''
    const left = Number(body.left)
    if (!blank && (!Number.isInteger(left) || left < 0 || left > 100_000)) return { ok: false, status: 400, error: 'How many are left is a whole number, or blank for no limit.' }
    // Stored as the total ever offered, so requests never have to write to the prize row.
    row.stock = blank ? null : left + (id ? (await usedStock(admin, orgId, [id])).get(id) ?? 0 : 0)
  }
  const write = async (values: Record<string, unknown>) =>
    id
      ? await db.from('sisu_store_items').update(values).eq('id', id).select('id')
      : await db.from('sisu_store_items').insert({ ...values, created_by: actor.id }).select('id')
  let { data, error } = await write(row)
  if (error && isMissingColumn(error, 'stock')) {
    if (row.stock !== null) return { ok: false, status: 409, error: EXTRAS_NOT_READY }
    delete row.stock
    ;({ data, error } = await write(row))
  }
  if (error) return { ok: false, status: 500, error: 'Not saved. Try again.' }
  const saved = ((data ?? []) as Array<{ id: string }>)[0]?.id
  if (!saved) return { ok: false, status: 404, error: 'Not found' }
  await writeSisuAudit(admin, orgId, actor.id, id ? 'store_item.updated' : 'store_item.created', saved, row)
  if (opts.money && body.cost !== undefined && !(await saveCost(admin, orgId, actor.id, saved, cents)) && cents !== null) {
    return { ok: false, status: 409, error: `The prize was saved, but not its cost. ${EXTRAS_NOT_READY}` }
  }
  return { ok: true, id: saved }
}

/** The optional monthly prize budget, in dollars. Informational: it never blocks a request. */
export async function saveBudget(admin: SupabaseClient, orgId: string, actor: ContestActor, amount: unknown, opts: { money: boolean }): Promise<{ ok: true } | Fail> {
  if (!isContestAdmin(actor) || !opts.money) return { ok: false, status: 403, error: 'You do not have access to prize dollars.' }
  const cents = centsFrom(amount)
  if (cents === undefined) return { ok: false, status: 400, error: 'The budget is a dollar amount, or blank for none.' }
  if (!(await saveCost(admin, orgId, actor.id, orgId, cents))) return { ok: false, status: 409, error: EXTRAS_NOT_READY }
  await writeSisuAudit(admin, orgId, actor.id, 'store_budget.updated', null, { cents })
  return { ok: true }
}

/**
 * The owner adds or takes away points: ONE new ledger row with a reason (the ledger is never edited), keyed by the tap so
 * a double tap or a retry adds it once. Points can never be taken below what the person has free.
 */
export async function adjustPoints(admin: SupabaseClient, orgId: string, actor: ContestActor, body: { userId?: unknown; delta?: unknown; reason?: unknown; requestKey?: unknown }): Promise<{ ok: true } | Fail> {
  if (!mayRunStore(actor)) return { ok: false, status: 403, error: 'Only the owner adjusts points.' }
  const userId = String(body.userId ?? '')
  const delta = Number(body.delta)
  const reason = cleanText(body.reason, 120)
  const key = String(body.requestKey ?? '')
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100_000) return { ok: false, status: 400, error: 'Points are a whole number, like 50 or -50.' }
  if (!reason) return { ok: false, status: 400, error: 'Say why. It shows in their points history.' }
  if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) return { ok: false, status: 400, error: 'Reload the page and try again.' }
  const db = orgDb(admin, orgId)
  const { data: person } = await db.from('users').select('id, active').eq('id', userId).maybeSingle()
  if (!person) return { ok: false, status: 404, error: 'Person not found' }
  const sourceKey = `adjust:${key}`
  // The same tap again (the answer was lost) = already done. The same key with another person, amount or reason is stale:
  // never answer "updated" for something that was not written.
  const undoKey = `${sourceKey}:undone`
  const NOT_ENOUGH: Fail = { ok: false, status: 409, error: 'They do not have that many free points.' }
  // A take-away that left free points below zero (a prize request in flight used the same points) is undone by ONE keyed
  // reversing row: the ledger stays append-only. Run after the write AND on every retry that finds the take-away without
  // its undo (the undo write failed, or the process died before it). A failed undo is an error, never "done".
  const undoIfOverdrawn = async (): Promise<Fail | null> => {
    if (delta >= 0 || (await loadPoints(admin, orgId, userId)).available >= 0) return null
    const { error: undoError } = await db.from('sisu_points_ledger').insert({ user_id: userId, delta: -delta, reason: `Adjustment undone (not enough free points): ${reason}`, source: 'adjustment', source_key: undoKey, created_by: actor.id })
    if (undoError && (undoError as { code?: string }).code !== '23505') {
      console.error('[sisu-store] adjustment not undone:', undoError.message)
      return { ok: false, status: 500, error: 'That left them below zero and could not be undone. Tap Save again.' }
    }
    await writeSisuAudit(admin, orgId, actor.id, 'points.adjust_undone', userId, { delta, reason })
    return NOT_ENOUGH
  }
  const sameTap = async (): Promise<{ ok: true } | Fail | null> => {
    const { data: rows } = await db.from('sisu_points_ledger').select('id, user_id, delta, reason, source_key').in('source_key', [sourceKey, undoKey])
    const list = (rows ?? []) as Array<{ user_id: string; delta: number; reason: string; source_key: string }>
    const p = list.find((r) => r.source_key === sourceKey)
    if (!p) return null
    if (list.some((r) => r.source_key === undoKey)) return NOT_ENOUGH
    if (!(p.user_id === userId && Number(p.delta) === delta && p.reason === `Adjustment: ${reason}`)) return { ok: false, status: 409, error: 'Reload the page and try again.' }
    return (await undoIfOverdrawn()) ?? { ok: true }
  }
  const prior = await sameTap()
  if (prior) return prior
  if (delta < 0 && (await loadPoints(admin, orgId, userId)).available + delta < 0) return NOT_ENOUGH
  const { error } = await db.from('sisu_points_ledger').insert({ user_id: userId, delta, reason: `Adjustment: ${reason}`, source: 'adjustment', source_key: sourceKey, created_by: actor.id })
  if (error) {
    const code = (error as { code?: string }).code
    if (code === '23505') return (await sameTap()) ?? { ok: false, status: 500, error: 'Not saved. Try again.' }
    // 23514: the ledger's source check does not allow 'adjustment' until the migration is applied.
    return { ok: false, status: code === '23514' ? 409 : 500, error: code === '23514' ? EXTRAS_NOT_READY : 'Not saved. Try again.' }
  }
  const undone = await undoIfOverdrawn()
  if (undone) return undone
  await writeSisuAudit(admin, orgId, actor.id, 'points.adjusted', userId, { delta, reason })
  return { ok: true }
}

/** The owners (or, with none, the admins) hear about a new request. Never fails the request. */
export async function notifyNewRequest(admin: SupabaseClient, orgId: string, requesterId: string, itemName: string): Promise<void> {
  try {
    const { data } = await orgDb(admin, orgId).from('users').select('id, full_name, role, is_super_admin, active')
    const people = (data ?? []) as Array<{ id: string; full_name: string | null; role: string | null; is_super_admin?: boolean | null; active?: boolean | null }>
    const live = people.filter((p) => p.active !== false && p.id !== requesterId)
    const owners = live.filter((p) => mayRunStore(p))
    const to = owners.length ? owners : live.filter((p) => isContestAdmin(p))
    const who = people.find((p) => p.id === requesterId)?.full_name || 'Someone'
    for (const p of to) await sendSisuNotice(admin, orgId, p.id, { type: 'sisu_prize_request', title: 'Prize request', body: `${who} asked for ${itemName}.`, link: MANAGE_LINK, push: { type: 'sisu_prize_request' } })
  } catch (e) {
    console.error('[sisu-store] request notice failed:', e instanceof Error ? e.message : e)
  }
}

/** The rep hears what happened to their request: in-app notice + iPhone push to the Sisu tab. No texts. */
async function notifyRequester(admin: SupabaseClient, orgId: string, userId: string, kind: 'approved' | 'delivered' | 'declined', itemName: string, reason?: string): Promise<void> {
  const copy = {
    approved: { title: 'Prize approved', body: `${itemName} was approved. Your manager will hand it out.` },
    delivered: { title: 'Prize delivered', body: `${itemName} is marked delivered. Enjoy it.` },
    declined: { title: 'Prize request declined', body: `${itemName} was declined${reason ? `: ${reason}` : '.'} Your points are back.` },
  }[kind]
  try {
    await sendSisuNotice(admin, orgId, userId, { type: `sisu_prize_${kind}`, ...copy, link: STORE_LINK, push: { type: 'sisu_prize' } })
  } catch (e) {
    console.error('[sisu-store] rep notice failed:', e instanceof Error ? e.message : e)
  }
}

/** The request this tap already made (the database's own key), or null. */
async function requestByKey(admin: SupabaseClient, orgId: string, userId: string, requestKey: string) {
  const { data } = await orgDb(admin, orgId).from('sisu_prize_redemptions').select('id, status').eq('user_id', userId).eq('request_key', requestKey).maybeSingle()
  return (data ?? null) as { id: string; status: RedemptionStatus } | null
}

function answerFor(row: { id: string; status: RedemptionStatus }): { ok: true; id: string; status: RedemptionStatus } | Fail {
  return row.status === 'cancelled' ? { ok: false, status: 409, error: 'That request was not kept. Try again.' } : { ok: true, id: row.id, status: row.status }
}

/**
 * A rep asks for a prize. Refused when their free points (balance minus points on open requests) can't cover it, or a
 * limited prize is gone. Two taps at once: the request key makes one row; two different requests both re-check after
 * inserting and cancel themselves if they overdrew the points or the stock.
 */
export async function requestRedemption(admin: SupabaseClient, orgId: string, actor: ContestActor, itemId: string, requestKey?: string): Promise<{ ok: true; id: string; status: RedemptionStatus } | Fail> {
  if (!(await contestsAvailable(admin, orgId))) return { ok: false, status: 409, error: CONTESTS_UNAVAILABLE }
  const db = orgDb(admin, orgId)
  // A retry with the same key (the phone lost the answer, or a double tap) returns the request that key already made.
  if (requestKey) {
    const same = await requestByKey(admin, orgId, actor.id, requestKey)
    if (same) return answerFor(same)
    const { data: prior } = await db.from('sisu_audit_log').select('subject_id, detail').eq('actor_user_id', actor.id).eq('action', 'redemption.requested').order('created_at', { ascending: false }).limit(50)
    const hit = ((prior ?? []) as Array<{ subject_id: string | null; detail: { requestKey?: string } | null }>).find((r) => r.detail?.requestKey === requestKey && r.subject_id)
    if (hit?.subject_id) {
      const { data: row } = await db.from('sisu_prize_redemptions').select('id, status').eq('id', hit.subject_id).eq('user_id', actor.id).maybeSingle()
      if (row) return answerFor(row as { id: string; status: RedemptionStatus })
    }
  }
  const { items, extrasReady } = await loadItems(admin, orgId)
  const it = items.find((i) => i.id === itemId)
  if (!it || !it.active) return { ok: false, status: 404, error: 'That prize is not in the store.' }
  const before = await loadPoints(admin, orgId, actor.id)
  if (before.available < it.points) return { ok: false, status: 409, error: `You need ${it.points} points; you have ${before.available} to spend.` }
  if (it.left === 0) return { ok: false, status: 409, error: 'That prize is out of stock.' }
  const { data: org } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const status = initialRedemptionStatus((org as { settings?: { sisu?: unknown } } | null)?.settings?.sisu)
  const nowIso = new Date().toISOString()
  const base = { user_id: actor.id, item_id: it.id, item_name: it.name, points: it.points, status, ...(status === 'approved' ? { decided_at: nowIso } : {}) }
  // With migration 202612230100 the stock check and the insert are ONE database function holding the prize row's lock
  // (`sisu_request_prize`), so two requests can never both keep the last unit. Before it (or while the API has not seen
  // it yet): a plain insert, and a limited prize is re-counted after it (below).
  let locked = extrasReady
  const insertRow = async (key?: string): Promise<{ id: string | null; error: { code?: string; message?: string } | null }> => {
    if (locked) {
      const { data, error } = await admin.rpc('sisu_request_prize', { p_org: orgId, p_user: actor.id, p_item: it.id, p_name: it.name, p_points: it.points, p_status: status, p_request_key: key ?? null })
      if (!isMissingFunctionNamed(error, 'sisu_request_prize')) return { id: typeof data === 'string' ? data : null, error }
      locked = false
    }
    const { data, error } = await db.from('sisu_prize_redemptions').insert(key ? { ...base, request_key: key } : base).select('id').single()
    return { id: (data as { id: string } | null)?.id ?? null, error }
  }
  // With the request_key column (migration 202612210060) the database itself closes the in-flight race: a second insert
  // with the same key is a unique violation and answers with the request the first one made. Without the column
  // (42703 / PGRST204): insert without it (the audit-row lookup above is the fallback).
  let { id: madeId, error } = await insertRow(requestKey)
  if (requestKey && error) {
    const code = error.code
    if (code === '23505') {
      const same = await requestByKey(admin, orgId, actor.id, requestKey)
      if (same) return answerFor(same)
    } else if (isMissingColumn(error, 'request_key')) {
      ;({ id: madeId, error } = await insertRow())
    }
  }
  if (error && String(error.message ?? '').includes('sisu_out_of_stock')) return { ok: false, status: 409, error: 'Someone just took the last one.' }
  if (error && String(error.message ?? '').includes('sisu_prize_gone')) return { ok: false, status: 404, error: 'That prize is not in the store.' }
  if (error || !madeId) return { ok: false, status: 500, error: 'Not sent. Try again.' }
  const id = madeId
  const cancel = () => db.from('sisu_prize_redemptions').update({ status: 'cancelled' }).eq('id', id).in('status', ['requested', 'approved'])
  const after = await loadPoints(admin, orgId, actor.id)
  if (after.available < 0) {
    await cancel()
    return { ok: false, status: 409, error: 'Not enough points for that (another request just used them).' }
  }
  if (!locked && typeof it.stock === 'number') {
    // Fallback only (no database function): re-count after inserting and give up if over the limit. Two requests at once
    // may then both give up, but a prize is never promised twice.
    const live = await fetchSupabaseAllPages<{ id: string }>((from, to) =>
      db.from('sisu_prize_redemptions').select('id').eq('item_id', it.id).in('status', USES_STOCK).order('id', { ascending: true }).range(from, to)
    )
    if (live.length > it.stock) {
      await cancel()
      return { ok: false, status: 409, error: 'Someone just took the last one.' }
    }
  }
  await writeSisuAudit(admin, orgId, actor.id, 'redemption.requested', id, { item: it.name, points: it.points, status, ...(requestKey ? { requestKey } : {}) })
  // What it cost when asked for, so a later price change never restates a month (no-op before the migration).
  if (extrasReady) {
    const cost = (await loadCosts(admin, orgId, [it.id]))?.get(it.id)
    if (cost !== undefined) await saveCost(admin, orgId, actor.id, id, cost)
  }
  if (status === 'approved') await notifyRequester(admin, orgId, actor.id, 'approved', it.name)
  await notifyNewRequest(admin, orgId, actor.id, it.name)
  return { ok: true, id, status }
}

const handOutLedgerRow = (r: Redemption, actorId: string) => ({ user_id: r.user_id, delta: -r.points, reason: `Prize: ${r.item_name}`, source: 'redemption', source_key: redemptionPointsKey(r.id), redemption_id: r.id, created_by: actorId })

/**
 * Fallback only: a debit written for a request that then did not end delivered (declined, or another tap moved it) is
 * given back with ONE keyed row, so points are never lost. With `sisu_deliver_prize` this never finds anything.
 */
async function returnStrandedDebit(admin: SupabaseClient, orgId: string, r: Redemption, actorId: string): Promise<void> {
  if (r.points <= 0) return
  const db = orgDb(admin, orgId)
  const { data: debit } = await db.from('sisu_points_ledger').select('id').eq('source_key', redemptionPointsKey(r.id)).maybeSingle()
  if (!debit) return
  const { error } = await db.from('sisu_points_ledger').insert({ user_id: r.user_id, delta: r.points, reason: `Prize not delivered: ${r.item_name}`, source: 'redemption', source_key: `${redemptionPointsKey(r.id)}:returned`, redemption_id: r.id, created_by: actorId })
  if (error && (error as { code?: string }).code !== '23505') console.error('[sisu-store] debit not returned:', error.message)
}

/**
 * Delivered: the points come off and the request flips, at most once per request. With migration 202612230100 both are
 * ONE database function under the request's row lock. Before it: the debit (keyed by the request) is written FIRST, then
 * the conditional flip, so free points never rise in between and a crash leaves the debit for the next tap to finish.
 */
async function deliver(admin: SupabaseClient, orgId: string, r: Redemption, actorId: string, nowIso: string): Promise<'delivered' | 'already' | Fail> {
  const { data, error } = await admin.rpc('sisu_deliver_prize', { p_org: orgId, p_id: r.id, p_actor: actorId, p_at: nowIso })
  if (!error) {
    if (data === 'delivered' || data === 'already') return data
    if (data === 'not_found') return { ok: false, status: 404, error: 'Not found' }
    return { ok: false, status: 409, error: 'Someone just changed this request. Reload.' }
  }
  if (!isMissingFunctionNamed(error, 'sisu_deliver_prize')) return { ok: false, status: 500, error: 'The points could not be taken off. Nothing changed; try again.' }
  const db = orgDb(admin, orgId)
  // A heat prize (lib/sisu-heat-prize.ts) costs no points: delivered, nothing comes off the ledger.
  if (r.points > 0) {
    const { error: debitError } = await db.from('sisu_points_ledger').insert(handOutLedgerRow(r, actorId))
    if (debitError && (debitError as { code?: string }).code !== '23505') return { ok: false, status: 500, error: 'The points could not be taken off. Nothing changed; try again.' }
  }
  if (r.status === 'handed_out') return 'already'
  const { data: flipped } = await db.from('sisu_prize_redemptions').update({ status: 'handed_out', handed_out_by: actorId, handed_out_at: nowIso }).eq('id', r.id).eq('status', 'approved').select('id')
  if (flipped?.length) return 'delivered'
  const { data: now } = await db.from('sisu_prize_redemptions').select('status').eq('id', r.id).maybeSingle()
  const status = (now as { status?: string } | null)?.status
  if (status === 'handed_out') return 'already'
  // Still approved (the flip's answer was lost): keep the debit; the next tap flips it. Give it back only once the request
  // can never be delivered, or a later tap would find the debit key taken and deliver for free.
  if (status !== 'declined' && status !== 'cancelled') return { ok: false, status: 500, error: 'Not finished. Tap Delivered again.' }
  await returnStrandedDebit(admin, orgId, r, actorId)
  return { ok: false, status: 409, error: 'Someone just changed this request. Reload.' }
}

/**
 * Move a request one step: approve / decline / hand out = "delivered" (the owner) or cancel (the rep, their own, still
 * requested). Delivery takes the points off, once per request (`deliver`). Approve / decline / cancel are a conditional
 * flip, so a second tap or a second person changes nothing.
 */
export async function actOnRedemption(admin: SupabaseClient, orgId: string, actor: ContestActor, id: string, action: RedemptionAction, now = new Date(), why?: unknown): Promise<{ ok: true; status: RedemptionStatus } | Fail> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).eq('id', id).maybeSingle()
  const r = data as Redemption | null
  if (!r) return { ok: false, status: 404, error: 'Not found' }
  if (action === 'cancel' ? r.user_id !== actor.id : !mayRunStore(actor)) return { ok: false, status: 403, error: action === 'cancel' ? 'Only the person who asked can cancel it.' : 'Only the owner approves and hands out prizes.' }
  // Delivered tapped again (e.g. the first answer was lost) finishes it and answers as done, without a second notice.
  const next = action === 'hand_out' && r.status === 'handed_out' ? 'handed_out' : nextRedemptionStatus(r.status, action)
  if (!next) return { ok: false, status: 409, error: `It is ${r.status.replace('_', ' ')}; that step is not possible now.` }
  const nowIso = now.toISOString()
  if (action === 'hand_out') {
    const done = await deliver(admin, orgId, r, actor.id, nowIso)
    if (typeof done !== 'string') return done
    if (done === 'already') return { ok: true, status: 'handed_out' }
  } else {
    const patch: Record<string, unknown> = { status: next }
    if (action === 'approve' || action === 'decline') Object.assign(patch, { decided_by: actor.id, decided_at: nowIso })
    const { data: flipped } = await db.from('sisu_prize_redemptions').update(patch).eq('id', id).eq('status', r.status).select('id')
    if (!(flipped?.length ?? 0)) return { ok: false, status: 409, error: 'Someone just changed this request. Reload.' }
    if (action === 'decline' && r.status === 'approved') await returnStrandedDebit(admin, orgId, r, actor.id)
  }
  const reason = action === 'decline' ? cleanText(why, 200) : ''
  await writeSisuAudit(admin, orgId, actor.id, `redemption.${action}`, id, { from: r.status, to: next, points: r.points, ...(reason ? { reason } : {}) })
  // Once per step: the conditional flip above only passes for the one call that moved it.
  if (action === 'approve') await notifyRequester(admin, orgId, r.user_id, 'approved', r.item_name)
  if (action === 'hand_out') await notifyRequester(admin, orgId, r.user_id, 'delivered', r.item_name)
  if (action === 'decline') await notifyRequester(admin, orgId, r.user_id, 'declined', r.item_name, reason)
  return { ok: true, status: next }
}
