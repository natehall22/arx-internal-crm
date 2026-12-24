import { NextResponse } from 'next/server'

import { loadDealGutter, loadGutterSettings, resolveAreaMeasureTarget } from '@/lib/area-measure-db'
import { loadGutterItems } from '@/lib/gutter-measure-server'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { loadOrgProfile, roofingOr } from '@/lib/org-profile'
import { isPerSquareUnit } from '@/lib/proposal-line-squares'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { orgDb } from '@/lib/supabase/org-db'
import { threadAuth } from '@/lib/threads/api'

export const dynamic = 'force-dynamic'

type Draft = { id: string; proposal_number: string | null; total: number | string | null; measured_squares: unknown; sold_squares: unknown }
type DraftLine = { proposal_id: string; unit: string | null; name: string | null; pricebook_item_id: string | null; auto_kind: string | null }

/**
 * GET ?opportunity_id= — what "Put on quote" uses for ONE deal (read only; the quote builder writes the quote):
 * `measurement` (this deal's, or its lead's from before the deal; never another deal's), `item` (the company's gutter price
 * book item, null when none is chosen) and, for each choice, the DRAFT quote it would update, by number and total, so the
 * screen names it before anything is touched (null = a new quote). `gutterOnly` is only ever a draft whose lines are all
 * gutters — never a siding or flat-price one.
 */
export async function GET(request: Request) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const off = await orgFeatureOffResponse(ctx.viewer.orgId, 'gutterMeasure')
  if (off) return off
  // Draft numbers and totals are sales documents: field roles never read them, even on their own deal.
  if (await resolveSalesDocAccessBarred(ctx.admin, ctx.profile.id, ctx.profile)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const opportunityId = new URL(request.url).searchParams.get('opportunity_id')
  if (!opportunityId) return NextResponse.json({ error: 'Pick a deal first' }, { status: 400 })
  const t = await resolveAreaMeasureTarget(ctx.admin, ctx.viewer, { opportunityId })
  if (!t.ok) return NextResponse.json({ error: t.error }, { status: t.status })
  const orgId = ctx.viewer.orgId
  const db = orgDb(ctx.admin, orgId)
  const [measurement, settings, items, drafts] = await Promise.all([
    loadDealGutter(ctx.admin, orgId, opportunityId),
    loadGutterSettings(ctx.admin, orgId),
    loadGutterItems(ctx.admin, orgId),
    db.from('proposals').select('id, proposal_number, total, measured_squares, sold_squares').eq('opportunity_id', opportunityId).eq('status', 'draft').order('updated_at', { ascending: false }).limit(10),
  ])
  if (drafts.error) return NextResponse.json({ error: 'Could not read the quotes. Try again.' }, { status: 500 })
  const item = items.find((i) => i.id === settings.priceItemId) ?? null
  const list = (drafts.data ?? []) as Draft[]
  let lines: DraftLine[] = []
  if (list.length > 0) {
    // org-scope-ok: only the ids of this company's drafts, loaded company-scoped just above
    const { data, error } = await ctx.admin.from('proposal_line_items').select('proposal_id, unit, name, pricebook_item_id, auto_kind').in('proposal_id', list.map((p) => p.id))
    if (error) return NextResponse.json({ error: 'Could not read the quotes. Try again.' }, { status: 500 })
    lines = (data ?? []) as DraftLine[]
  }
  const linesOf = (p: Draft) => lines.filter((l) => l.proposal_id === p.id && !l.auto_kind)
  const hasSquares = (p: Draft) => Number(p.measured_squares) > 0 || Number(p.sold_squares) > 0 || linesOf(p).some((l) => isPerSquareUnit(l.unit ?? ''))
  const itemName = item?.name.trim().toLowerCase()
  const isGutterLine = (l: DraftLine) => (!!item && l.pricebook_item_id === item.id) || (!!itemName && (l.name ?? '').trim().toLowerCase() === itemName) || /gutter|downspout/i.test(l.name ?? '')
  const onlyGutters = (p: Draft) => !hasSquares(p) && linesOf(p).length > 0 && linesOf(p).every(isGutterLine)
  // "With the roof" means a draft with a roof on it; a company without roof pricing gets its newest draft of other work.
  const roofing = roofingOr(await loadOrgProfile(ctx.admin, orgId), true, false)
  const named = (p: Draft | undefined) => (p ? { id: p.id, number: p.proposal_number, total: Number(p.total) || 0 } : null)
  return NextResponse.json({
    measurement: measurement ? { id: measurement.id, savedAt: measurement.savedAt, feet: measurement.totals.feet } : null,
    item: item ? { id: item.id, name: item.name } : null,
    draft: { withOther: named(list.find(hasSquares) ?? (roofing ? undefined : list.find((p) => !onlyGutters(p)))), gutterOnly: named(list.find(onlyGutters)) },
  })
}
