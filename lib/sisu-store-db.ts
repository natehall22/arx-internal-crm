/**
 * Sisu points and prize store (Phase 2). Points come ONLY from contest places (lib/sisu-contests-db.ts writes them);
 * this file reads the balance and runs the store: a rep requests a prize, the OWNER approves it and marks it handed
 * out, and only then do the points come off (one ledger row, once ever). Each step is ONE function with its permission
 * check and an audit row; the screen and the AI connector's prepare → approve call the same functions.
 *
 * The ledger is append-only (the migration's trigger refuses UPDATE / DELETE): a balance is always SUM(delta).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { contestsAvailable, CONTESTS_UNAVAILABLE, writeSisuAudit } from '@/lib/sisu-contests-db'
import { initialRedemptionStatus, isContestAdmin, nextRedemptionStatus, pointsSummary, redemptionPointsKey, type ContestActor, type RedemptionAction, type RedemptionStatus } from '@/lib/sisu-contest-rules'
import { sendSisuNotice } from '@/lib/sisu-heats'
import { isOwnerProfile } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'

export type StoreItem = { id: string; name: string; points: number; active: boolean }
export type Redemption = { id: string; user_id: string; item_name: string; points: number; status: RedemptionStatus; requested_at: string; decided_at: string | null; handed_out_at: string | null }
const REDEMPTION_COLS = 'id, user_id, item_name, points, status, requested_at, decided_at, handed_out_at'

type Fail = { ok: false; status: 400 | 403 | 404 | 409 | 500; error: string }

/** The owner (super admin or the owner role) approves and hands out redemptions. */
export const mayRunStore = (actor: ContestActor): boolean => isOwnerProfile(actor)

export async function loadPoints(admin: SupabaseClient, orgId: string, userId: string) {
  const db = orgDb(admin, orgId)
  const [ledger, open] = await Promise.all([
    db.from('sisu_points_ledger').select('delta, reason, created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(500),
    db.from('sisu_prize_redemptions').select('points, status').eq('user_id', userId).in('status', ['requested', 'approved']),
  ])
  if (ledger.error || open.error) throw new Error((ledger.error ?? open.error)?.message ?? 'points not readable')
  const rows = (ledger.data ?? []) as Array<{ delta: number; reason: string; created_at: string }>
  return { ...pointsSummary(rows, (open.data ?? []) as Array<{ points: number; status: string }>), history: rows.slice(0, 20) }
}

/** The store page: items, my points and requests; the owner also gets every open request. */
export async function loadStore(admin: SupabaseClient, orgId: string, actor: ContestActor) {
  if (!(await contestsAvailable(admin, orgId))) return { available: false as const, message: CONTESTS_UNAVAILABLE }
  const db = orgDb(admin, orgId)
  const owner = mayRunStore(actor)
  const [items, mine, points, open] = await Promise.all([
    db.from('sisu_store_items').select('id, name, points, active').order('points', { ascending: true }),
    db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).eq('user_id', actor.id).order('requested_at', { ascending: false }).limit(20),
    loadPoints(admin, orgId, actor.id),
    owner ? db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).in('status', ['requested', 'approved']).order('requested_at', { ascending: true }).limit(100) : Promise.resolve({ data: [] as Redemption[] }),
  ])
  const all = (items.data ?? []) as StoreItem[]
  let queue: Array<Redemption & { who: string }> = []
  if (owner && (open.data ?? []).length) {
    const ids = Array.from(new Set(((open.data ?? []) as Redemption[]).map((r) => r.user_id)))
    const { data: people } = await db.from('users').select('id, full_name').in('id', ids)
    const names = new Map(((people ?? []) as Array<{ id: string; full_name: string | null }>).map((p) => [p.id, p.full_name || 'Unknown']))
    queue = ((open.data ?? []) as Redemption[]).map((r) => ({ ...r, who: names.get(r.user_id) ?? 'Unknown' }))
  }
  return {
    available: true as const,
    items: isContestAdmin(actor) ? all : all.filter((i) => i.active),
    mine: (mine.data ?? []) as Redemption[],
    points,
    queue,
    canRunStore: owner,
    canEditItems: isContestAdmin(actor),
  }
}

/** Add or edit a store item (owner / admin). */
export async function saveStoreItem(admin: SupabaseClient, orgId: string, actor: ContestActor, body: { id?: unknown; name?: unknown; points?: unknown; active?: unknown }): Promise<{ ok: true; id: string } | Fail> {
  if (!isContestAdmin(actor)) return { ok: false, status: 403, error: 'Only an owner or admin edits the store.' }
  const name = String(body.name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 80)
  const points = Number(body.points)
  if (!name) return { ok: false, status: 400, error: 'Give the prize a name.' }
  if (!Number.isInteger(points) || points < 1 || points > 1_000_000) return { ok: false, status: 400, error: 'Points are a whole number above 0.' }
  const db = orgDb(admin, orgId)
  const row = { name, points, active: body.active !== false }
  if (typeof body.id === 'string' && body.id) {
    const { data, error } = await db.from('sisu_store_items').update(row).eq('id', body.id).select('id')
    if (error) return { ok: false, status: 500, error: 'Not saved. Try again.' }
    if (!(data?.length ?? 0)) return { ok: false, status: 404, error: 'Not found' }
    await writeSisuAudit(admin, orgId, actor.id, 'store_item.updated', body.id, row)
    return { ok: true, id: body.id }
  }
  const { data, error } = await db.from('sisu_store_items').insert({ ...row, created_by: actor.id }).select('id').single()
  if (error || !data) return { ok: false, status: 500, error: 'Not saved. Try again.' }
  await writeSisuAudit(admin, orgId, actor.id, 'store_item.created', (data as { id: string }).id, row)
  return { ok: true, id: (data as { id: string }).id }
}

/**
 * A rep asks for a prize. Refused when their available points (balance minus points on open requests) can't cover it.
 * Two taps at once: both may insert, so the request re-checks after inserting and cancels itself if it overdrew.
 */
export async function requestRedemption(admin: SupabaseClient, orgId: string, actor: ContestActor, itemId: string, requestKey?: string): Promise<{ ok: true; id: string; status: RedemptionStatus } | Fail> {
  if (!(await contestsAvailable(admin, orgId))) return { ok: false, status: 409, error: CONTESTS_UNAVAILABLE }
  const db = orgDb(admin, orgId)
  // A retry with the same key (the phone lost the answer) returns the request that key already made; no second one.
  if (requestKey) {
    const { data: prior } = await db.from('sisu_audit_log').select('subject_id, detail').eq('actor_user_id', actor.id).eq('action', 'redemption.requested').order('created_at', { ascending: false }).limit(50)
    const hit = ((prior ?? []) as Array<{ subject_id: string | null; detail: { requestKey?: string } | null }>).find((r) => r.detail?.requestKey === requestKey && r.subject_id)
    if (hit?.subject_id) {
      const { data: row } = await db.from('sisu_prize_redemptions').select('id, status').eq('id', hit.subject_id).eq('user_id', actor.id).maybeSingle()
      if (row) return { ok: true, id: (row as { id: string }).id, status: (row as { status: RedemptionStatus }).status }
    }
  }
  const { data: item } = await db.from('sisu_store_items').select('id, name, points, active').eq('id', itemId).maybeSingle()
  const it = item as StoreItem | null
  if (!it || !it.active) return { ok: false, status: 404, error: 'That prize is not in the store.' }
  const before = await loadPoints(admin, orgId, actor.id)
  if (before.available < it.points) return { ok: false, status: 409, error: `You need ${it.points} points; you have ${before.available} to spend.` }
  const { data: org } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const status = initialRedemptionStatus((org as { settings?: { sisu?: unknown } } | null)?.settings?.sisu)
  const nowIso = new Date().toISOString()
  const base = { user_id: actor.id, item_id: it.id, item_name: it.name, points: it.points, status, ...(status === 'approved' ? { decided_at: nowIso } : {}) }
  const insertRow = (row: Record<string, unknown>) => db.from('sisu_prize_redemptions').insert(row).select('id').single()
  // With the request_key column (migration 202612210060) the database itself closes the in-flight race: a second insert
  // with the same key is a unique violation and answers with the request the first one made. Before the migration is
  // applied the column is missing (42703 / PGRST204): insert without it (the audit-row lookup above is the fallback).
  let { data: made, error } = requestKey ? await insertRow({ ...base, request_key: requestKey }) : await insertRow(base)
  if (requestKey && error) {
    const code = (error as { code?: string }).code
    if (code === '23505') {
      const { data: same } = await db.from('sisu_prize_redemptions').select('id, status').eq('user_id', actor.id).eq('request_key', requestKey).maybeSingle()
      if (same) return { ok: true, id: (same as { id: string }).id, status: (same as { status: RedemptionStatus }).status }
    } else if (code === '42703' || code === 'PGRST204') {
      ;({ data: made, error } = await insertRow(base))
    }
  }
  if (error || !made) return { ok: false, status: 500, error: 'Not sent. Try again.' }
  const id = (made as { id: string }).id
  const after = await loadPoints(admin, orgId, actor.id)
  if (after.available < 0) {
    await db.from('sisu_prize_redemptions').update({ status: 'cancelled' }).eq('id', id).in('status', ['requested', 'approved'])
    return { ok: false, status: 409, error: 'Not enough points for that (another request just used them).' }
  }
  await writeSisuAudit(admin, orgId, actor.id, 'redemption.requested', id, { item: it.name, points: it.points, status, ...(requestKey ? { requestKey } : {}) })
  if (status === 'approved') await notifyPrizeApproved(admin, orgId, actor.id, it.name)
  return { ok: true, id, status }
}

/** "Your prize was approved": in-app notice + iPhone push to the Sisu tab. Best effort (sendSisuNotice never throws into the caller's decision). */
async function notifyPrizeApproved(admin: SupabaseClient, orgId: string, userId: string, itemName: string): Promise<void> {
  await sendSisuNotice(admin, orgId, userId, { type: 'sisu_prize_approved', title: 'Prize approved', body: `${itemName} was approved. Your manager will hand it out.`, push: { type: 'sisu_prize' } })
}

const handOutLedgerRow = (r: Redemption, actorId: string) => ({ user_id: r.user_id, delta: -r.points, reason: `Prize: ${r.item_name}`, source: 'redemption', source_key: redemptionPointsKey(r.id), redemption_id: r.id, created_by: actorId })

/**
 * Move a request one step: approve / decline / hand out (the owner) or cancel (the rep, their own, still requested).
 * Hand-out takes the points off: the status flips first (conditional), then ONE ledger row keyed by the request; if the
 * ledger write fails the flip is undone so the owner can try again. Never twice (the key is unique).
 */
export async function actOnRedemption(admin: SupabaseClient, orgId: string, actor: ContestActor, id: string, action: RedemptionAction, now = new Date()): Promise<{ ok: true; status: RedemptionStatus } | Fail> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('sisu_prize_redemptions').select(REDEMPTION_COLS).eq('id', id).maybeSingle()
  const r = data as Redemption | null
  if (!r) return { ok: false, status: 404, error: 'Not found' }
  if (action === 'cancel' ? r.user_id !== actor.id : !mayRunStore(actor)) return { ok: false, status: 403, error: action === 'cancel' ? 'Only the person who asked can cancel it.' : 'Only the owner approves and hands out prizes.' }
  // Hand-out tapped again (e.g. the first answer was lost): finish it — the ledger row is keyed by the request, so the
  // points come off at most once — and answer as done.
  if (action === 'hand_out' && r.status === 'handed_out') {
    if (r.points <= 0) return { ok: true, status: 'handed_out' } // a heat prize: no points to take off
    const { error } = await db.from('sisu_points_ledger').insert(handOutLedgerRow(r, actor.id))
    if (error && (error as { code?: string }).code !== '23505') return { ok: false, status: 500, error: 'The points could not be taken off. Try again.' }
    return { ok: true, status: 'handed_out' }
  }
  const next = nextRedemptionStatus(r.status, action)
  if (!next) return { ok: false, status: 409, error: `It is ${r.status.replace('_', ' ')}; that step is not possible now.` }
  const nowIso = now.toISOString()
  const patch: Record<string, unknown> = { status: next }
  if (action === 'approve' || action === 'decline') Object.assign(patch, { decided_by: actor.id, decided_at: nowIso })
  if (action === 'hand_out') Object.assign(patch, { handed_out_by: actor.id, handed_out_at: nowIso })
  const { data: flipped } = await db.from('sisu_prize_redemptions').update(patch).eq('id', id).eq('status', r.status).select('id')
  if (!(flipped?.length ?? 0)) return { ok: false, status: 409, error: 'Someone just changed this request. Reload.' }
  // A heat prize (lib/sisu-heat-prize.ts) costs no points: handed out, nothing comes off the ledger.
  if (action === 'hand_out' && r.points > 0) {
    const { error } = await db.from('sisu_points_ledger').insert(handOutLedgerRow(r, actor.id))
    if (error && (error as { code?: string }).code !== '23505') {
      await db.from('sisu_prize_redemptions').update({ status: r.status, handed_out_by: null, handed_out_at: null }).eq('id', id).eq('status', 'handed_out')
      return { ok: false, status: 500, error: 'The points could not be taken off. Nothing changed; try again.' }
    }
  }
  await writeSisuAudit(admin, orgId, actor.id, `redemption.${action}`, id, { from: r.status, to: next, points: r.points })
  // Once per approval: the conditional flip above only passes for the one call that moved it requested → approved.
  if (action === 'approve') await notifyPrizeApproved(admin, orgId, r.user_id, r.item_name)
  return { ok: true, status: next }
}
