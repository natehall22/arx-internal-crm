import { NextRequest, NextResponse } from 'next/server'

import { contestsUnavailableFor } from '@/lib/sisu-contests-db'
import { readJson, sisuRouteAuth } from '@/lib/sisu-route-auth'
import { actOnRedemption, loadStore, requestRedemption, saveStoreItem } from '@/lib/sisu-store-db'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET: store items, my points and requests; the owner also gets the open requests. */
export async function GET() {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ available: false, message: contestsUnavailableFor(ctx.actor) })
  return NextResponse.json(await loadStore(ctx.admin, ctx.orgId, ctx.actor))
}

/**
 * POST { action }:
 *  - request { itemId, requestKey? } (anyone; the same key never makes a second request) · cancel { id } (the rep, their own)
 *  - approve | decline | hand_out { id } (the owner; points come off at hand_out)
 *  - save_item { id?, name, points, active } (owner / admin)
 */
export async function POST(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ error: contestsUnavailableFor(ctx.actor) }, { status: 409 })
  const body = await readJson(req)
  const id = typeof body.id === 'string' ? body.id : ''
  if (body.action === 'save_item') {
    if (id && !UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const r = await saveStoreItem(ctx.admin, ctx.orgId, ctx.actor, body)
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
    const r = await actOnRedemption(ctx.admin, ctx.orgId, ctx.actor, id, body.action)
    return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
