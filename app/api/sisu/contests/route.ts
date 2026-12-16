import { NextRequest, NextResponse } from 'next/server'

import { contestFormOptions, createContest, contestsUnavailableFor, listContests } from '@/lib/sisu-contests-db'
import { readJson, sisuRouteAuth } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

/** GET: contests (running, coming up, settled in the last 14 days) and what the create form may offer this person. */
export async function GET() {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ available: false, message: contestsUnavailableFor(ctx.actor), contests: [] })
  const [contests, form] = await Promise.all([listContests(ctx.admin, ctx.orgId, ctx.actor.id), contestFormOptions(ctx.admin, ctx.orgId, ctx.actor)])
  return NextResponse.json({ available: true, contests, form })
}

/** POST: create a contest — THE create function (permission rule + audit inside). */
export async function POST(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  const r = await createContest(ctx.admin, ctx.orgId, ctx.actor, await readJson(req))
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, id: r.id, entrants: r.entrants })
}
