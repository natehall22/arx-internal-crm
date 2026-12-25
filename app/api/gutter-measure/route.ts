import { NextResponse } from 'next/server'

import { loadGutterSettings, resolveAreaMeasureTarget, saveGutterMeasurement } from '@/lib/area-measure-db'
import { parseGutterInput } from '@/lib/gutter-measure'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { threadAuth } from '@/lib/threads/api'

export const dynamic = 'force-dynamic'

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const coord = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : null)

/**
 * POST — save a gutter measurement as a NEW row. body: { customerId?, propertyId?, opportunityId?, leadId?, address?, lat?,
 * lng?, runs[], corners? }. Every id is checked against the caller's company and what they may open; drawn runs are
 * measured here from their points.
 */
export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const off = await orgFeatureOffResponse(ctx.viewer.orgId, 'gutterMeasure')
  if (off) return off
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const t = await resolveAreaMeasureTarget(ctx.admin, ctx.viewer, {
    customerId: str(body.customerId),
    propertyId: str(body.propertyId),
    opportunityId: str(body.opportunityId),
    leadId: str(body.leadId),
  })
  if (!t.ok) return NextResponse.json({ error: t.error }, { status: t.status })
  if (!t.target.canWrite) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const settings = await loadGutterSettings(ctx.admin, ctx.viewer.orgId)
  const parsed = parseGutterInput(body.runs, body.corners, settings.downspoutSpacingFt)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const saved = await saveGutterMeasurement(ctx.admin, ctx.viewer.orgId, {
    target: t.target,
    runs: parsed.runs,
    totals: parsed.totals,
    settings,
    address: str(body.address) ?? t.target.address,
    lat: coord(body.lat, 90),
    lng: coord(body.lng, 180),
    createdBy: ctx.profile.id,
  })
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
  return NextResponse.json({ measurement: { id: saved.row.id, totals: parsed.totals, runs: parsed.runs } }, { status: 201 })
}
