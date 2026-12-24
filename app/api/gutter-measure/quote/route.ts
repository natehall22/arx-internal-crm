import { NextResponse } from 'next/server'

import { loadDealGutter, loadGutterSettings, resolveAreaMeasureTarget } from '@/lib/area-measure-db'
import { loadGutterItems } from '@/lib/gutter-measure-server'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { isPerSquareUnit } from '@/lib/proposal-line-squares'
import { orgDb } from '@/lib/supabase/org-db'
import { threadAuth } from '@/lib/threads/api'

export const dynamic = 'force-dynamic'

/**
 * GET ?opportunity_id= — what "Put on quote" uses for ONE deal (read only; the quote builder writes the quote):
 * `measurement` (this deal's, or its lead's from before the deal; never another deal's), `item` (the company's gutter price
 * book item, null when none is chosen) and the newest DRAFT quote of each kind (`withOther`, `gutterOnly`) to update.
 */
export async function GET(request: Request) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const off = await orgFeatureOffResponse(ctx.viewer.orgId, 'gutterMeasure')
  if (off) return off
  const opportunityId = new URL(request.url).searchParams.get('opportunity_id')
  if (!opportunityId) return NextResponse.json({ error: 'Pick a deal first' }, { status: 400 })
  const t = await resolveAreaMeasureTarget(ctx.admin, ctx.viewer, { opportunityId })
  if (!t.ok) return NextResponse.json({ error: t.error }, { status: t.status })
  const orgId = ctx.viewer.orgId
  const db = orgDb(ctx.admin, orgId)
  const [measurement, settings, items, drafts] = await Promise.all([
    loadDealGutter(ctx.admin, orgId, opportunityId, t.target.leadId),
    loadGutterSettings(ctx.admin, orgId),
    loadGutterItems(ctx.admin, orgId),
    db.from('proposals').select('id, measured_squares, sold_squares').eq('opportunity_id', opportunityId).eq('status', 'draft').order('updated_at', { ascending: false }).limit(10),
  ])
  if (drafts.error) return NextResponse.json({ error: 'Could not read the quotes. Try again.' }, { status: 500 })
  const item = items.find((i) => i.id === settings.priceItemId) ?? null
  const list = (drafts.data ?? []) as Array<{ id: string; measured_squares: unknown; sold_squares: unknown }>
  const squareLines = new Set<string>()
  if (list.length > 0) {
    // org-scope-ok: only the ids of this company's drafts, loaded company-scoped just above
    const { data, error } = await ctx.admin.from('proposal_line_items').select('proposal_id, unit').in('proposal_id', list.map((p) => p.id))
    if (error) return NextResponse.json({ error: 'Could not read the quotes. Try again.' }, { status: 500 })
    for (const l of (data ?? []) as Array<{ proposal_id: string; unit: string | null }>) if (isPerSquareUnit(l.unit ?? '')) squareLines.add(l.proposal_id)
  }
  const hasSquares = (p: (typeof list)[number]) => Number(p.measured_squares) > 0 || Number(p.sold_squares) > 0 || squareLines.has(p.id)
  return NextResponse.json({
    measurement: measurement ? { id: measurement.id, savedAt: measurement.savedAt, feet: measurement.totals.feet } : null,
    item: item ? { id: item.id, name: item.name } : null,
    draft: { withOther: list.find(hasSquares)?.id ?? null, gutterOnly: list.find((p) => !hasSquares(p))?.id ?? null },
  })
}
