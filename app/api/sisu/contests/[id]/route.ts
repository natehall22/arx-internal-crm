import { NextRequest, NextResponse } from 'next/server'

import { cancelContest, contestsUnavailableFor, loadContestBoard } from '@/lib/sisu-contests-db'
import { readJson, sisuRouteAuth } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET: the live board — names, ranks and counts; dollars only as the viewer's own reward (or for owners / admins). */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ available: false, message: contestsUnavailableFor(ctx.actor) })
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const board = await loadContestBoard(ctx.admin, ctx.orgId, ctx.actor, params.id)
  if (!board) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ available: true, board })
}

/** PATCH { action: 'cancel' }: an admin or the manager who made it, before it settles. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ error: contestsUnavailableFor(ctx.actor) }, { status: 409 })
  if (!UUID.test(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await readJson(req)
  if (body.action !== 'cancel') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const r = await cancelContest(ctx.admin, ctx.orgId, ctx.actor, params.id)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true })
}
