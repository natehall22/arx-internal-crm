import { NextRequest, NextResponse } from 'next/server'

import { readJson, sisuRouteAuth } from '@/lib/sisu-route-auth'
import { loadUnseenWin, markWinSeen } from '@/lib/sisu-wins-db'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET: the one finished contest this person has not been shown the winner of (or null). Never in a support session. */
export async function GET() {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available || ctx.support) return NextResponse.json({ board: null })
  try {
    return NextResponse.json({ board: await loadUnseenWin(ctx.admin, ctx.orgId, ctx.actor, ctx.uiPrefs) })
  } catch (e) {
    console.error('GET /api/sisu/wins', e)
    return NextResponse.json({ board: null })
  }
}

/** POST { contestId }: it was shown to this person. */
export async function POST(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available || ctx.support) return NextResponse.json({ ok: false })
  const id = String((await readJson(req)).contestId ?? '').toLowerCase()
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ok: await markWinSeen(ctx.admin, ctx.orgId, ctx.actor.id, ctx.uiPrefs, id) })
}
