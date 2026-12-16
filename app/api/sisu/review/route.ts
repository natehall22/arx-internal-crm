import { NextRequest, NextResponse } from 'next/server'

import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { contestsUnavailableFor, loadOwnerReview, markPrizeHandedOut, reviewSaleFlag } from '@/lib/sisu-contests-db'
import { readJson, sisuRouteAuth } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET: contest prizes to hand out and wins whose sale was later cancelled (KR-97) — owners / admins only. */
export async function GET() {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!isContestAdmin(ctx.actor)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!ctx.available) return NextResponse.json({ available: false, message: contestsUnavailableFor(ctx.actor) })
  const { isOwnerProfile } = await import('@/lib/super-admin')
  // Only an owner reviews a cancelled-sale flag (the button is shown to owners only; the POST refuses others too).
  return NextResponse.json({ available: true, canReviewFlags: isOwnerProfile(ctx.actor), ...(await loadOwnerReview(ctx.admin, ctx.orgId)) })
}

/** POST { action: 'prize_handed_out', id } (owner / admin) | { action: 'flag_reviewed', kind: 'contest' | 'heat', id } (owner). */
export async function POST(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ error: contestsUnavailableFor(ctx.actor) }, { status: 409 })
  const body = await readJson(req)
  const id = typeof body.id === 'string' ? body.id : ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const r =
    body.action === 'prize_handed_out'
      ? await markPrizeHandedOut(ctx.admin, ctx.orgId, ctx.actor, id)
      : body.action === 'flag_reviewed' && (body.kind === 'contest' || body.kind === 'heat')
        ? await reviewSaleFlag(ctx.admin, ctx.orgId, ctx.actor, body.kind, id)
        : { ok: false as const, status: 400 as const, error: 'Unknown action' }
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}
