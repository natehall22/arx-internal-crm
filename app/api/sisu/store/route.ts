import { NextRequest, NextResponse } from 'next/server'

import { canSeeFinancials } from '@/lib/financials-access'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { contestsUnavailableFor } from '@/lib/sisu-contests-db'
import { readJson, sisuRouteAuth, type SisuRouteContext } from '@/lib/sisu-route-auth'
import { actOnRedemption, adjustPoints, loadStore, loadStoreManage, requestRedemption, saveBudget, saveStoreItem } from '@/lib/sisu-store-db'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Prize dollars: only an owner / admin who holds reports:financials. */
const seesDollars = async (ctx: SisuRouteContext): Promise<boolean> =>
  isContestAdmin(ctx.actor) && (await canSeeFinancials(ctx.admin, { id: ctx.actor.id, role: ctx.actor.role ?? '', custom_role_id: ctx.customRoleId }))

/**
 * GET: the rep's store (items, my points and requests; the owner also gets the open requests).
 * GET ?view=manage: the Manage store screens (owner / admin).
 */
export async function GET(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ available: false, message: contestsUnavailableFor(ctx.actor) })
  if (req.nextUrl.searchParams.get('view') === 'manage') {
    if (!isContestAdmin(ctx.actor)) return NextResponse.json({ error: 'Only an owner or admin manages the store.' }, { status: 403 })
    return NextResponse.json(await loadStoreManage(ctx.admin, ctx.orgId, ctx.actor, { money: await seesDollars(ctx) }))
  }
  return NextResponse.json(await loadStore(ctx.admin, ctx.orgId, ctx.actor))
}

/**
 * POST { action }:
 *  - request { itemId, requestKey? } (anyone; the same key never makes a second request) · cancel { id } (the rep, their own)
 *  - approve | decline { reason? } | hand_out { id } (the owner; points come off at hand_out = delivered)
 *  - adjust { userId, delta, reason, requestKey } (the owner; a new ledger row)
 *  - save_item { id?, name, points, active, left?, cost? } (owner / admin; cost needs reports:financials)
 *  - set_budget { amount } (owner / admin with reports:financials)
 */
export async function POST(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ error: contestsUnavailableFor(ctx.actor) }, { status: 409 })
  const body = await readJson(req)
  const id = typeof body.id === 'string' ? body.id : ''
  if (body.action === 'save_item') {
    if (id && !UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const r = await saveStoreItem(ctx.admin, ctx.orgId, ctx.actor, body, { money: await seesDollars(ctx) })
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
  }
  if (body.action === 'set_budget') {
    const r = await saveBudget(ctx.admin, ctx.orgId, ctx.actor, body.amount, { money: await seesDollars(ctx) })
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
  }
  if (body.action === 'adjust') {
    if (!UUID.test(String(body.userId ?? ''))) return NextResponse.json({ error: 'Pick a person' }, { status: 400 })
    const r = await adjustPoints(ctx.admin, ctx.orgId, ctx.actor, body)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
  }
  if (body.action === 'request') {
    const itemId = typeof body.itemId === 'string' ? body.itemId : ''
    if (!UUID.test(itemId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const requestKey = typeof body.requestKey === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.requestKey) ? body.requestKey : undefined
    const r = await requestRedemption(ctx.admin, ctx.orgId, ctx.actor, itemId, requestKey)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
  }
  if (body.action === 'approve' || body.action === 'decline' || body.action === 'hand_out' || body.action === 'cancel') {
    if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const r = await actOnRedemption(ctx.admin, ctx.orgId, ctx.actor, id, body.action, new Date(), body.reason)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
