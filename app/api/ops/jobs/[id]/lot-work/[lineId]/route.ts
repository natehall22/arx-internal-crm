import { NextRequest, NextResponse } from 'next/server'

import { lotWorkGate } from '@/lib/lot-work-access'
import { removeLotWorkLine, updateLotWorkLine, type LotWorkPatch } from '@/lib/lot-work-db'

export const dynamic = 'force-dynamic'

/** PATCH { qty?, lineDate?, priceCents?, reason? } — a line not yet invoiced. A price change needs money access and a reason. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string; lineId: string } }) {
  const g = await lotWorkGate(params.id)
  if (!g.ok) return g.res
  const { c } = g
  if (!c.canEdit) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const patch: LotWorkPatch = {}
  if (b.qty !== undefined) { if (typeof b.qty !== 'number') return NextResponse.json({ error: 'Quantity must be more than zero' }, { status: 400 }); patch.qty = b.qty }
  if (b.lineDate !== undefined) { if (typeof b.lineDate !== 'string') return NextResponse.json({ error: 'The date is not valid' }, { status: 400 }); patch.lineDate = b.lineDate }
  if (b.priceCents !== undefined) { if (typeof b.priceCents !== 'number') return NextResponse.json({ error: 'A price is not valid' }, { status: 400 }); patch.priceCents = b.priceCents; patch.reason = typeof b.reason === 'string' ? b.reason : null }
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const r = await updateLotWorkLine(c.admin, c.orgId, c.userId, params.id, params.lineId, patch, c.mayChangePrice)
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string; lineId: string } }) {
  const g = await lotWorkGate(params.id)
  if (!g.ok) return g.res
  if (!g.c.canEdit) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const r = await removeLotWorkLine(g.c.admin, g.c.orgId, params.id, params.lineId, g.c.userId)
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}
