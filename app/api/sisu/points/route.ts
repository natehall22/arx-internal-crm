import { NextRequest, NextResponse } from 'next/server'

import { contestsUnavailableFor } from '@/lib/sisu-contests-db'
import { readJson, sisuRouteAuth } from '@/lib/sisu-route-auth'
import { endPointsFocus, loadPointsSettings, savePointsFocus, savePointValues } from '@/lib/sisu-work-points-db'

export const dynamic = 'force-dynamic'

/** GET: the points settings (owner / admin). Everyone else reads what earns points on My Sisu and in the store. */
export async function GET() {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  const settings = await loadPointsSettings(ctx.admin, ctx.orgId, ctx.actor)
  return settings ? NextResponse.json(settings) : NextResponse.json({ error: 'Only an owner or admin sets points.' }, { status: 403 })
}

/**
 * POST { action, version }: save_values { on, values, caps } · set_focus { metrics, times, startsOn, endsOn } · end_focus { metrics, startsOn, endsOn }.
 * `version` = the one the screen showed. Owner / admin only (checked in each function). Answers with the new settings.
 */
export async function POST(req: NextRequest) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!ctx.available) return NextResponse.json({ error: contestsUnavailableFor(ctx.actor) }, { status: 409 })
  const body = await readJson(req)
  const run = body.action === 'save_values' ? savePointValues : body.action === 'set_focus' ? savePointsFocus : body.action === 'end_focus' ? endPointsFocus : null
  if (!run) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const r = await run(ctx.admin, ctx.orgId, ctx.actor, body)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, settings: await loadPointsSettings(ctx.admin, ctx.orgId, ctx.actor) })
}
