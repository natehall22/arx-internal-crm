import { NextResponse } from 'next/server'

import { createInventoryItem, listInventory, listStockVendors } from '@/lib/inventory-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET /api/inventory — managers only (everyone else 404). */
export async function GET() {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  try {
    const list = await listInventory(r.admin, r.actor)
    if ('ok' in list) return answer(list)
    if (!list.ready) return NextResponse.json({ ready: false, rows: [], vendors: [] })
    return NextResponse.json({ ready: true, rows: list.rows, vendors: await listStockVendors(r.admin, r.actor.orgId) })
  } catch (e) {
    console.error('[inventory] list failed', e)
    return NextResponse.json({ error: 'Could not load inventory' }, { status: 500 })
  }
}

/** POST /api/inventory { name, unit?, onHand?, lowAt?, reorderQty?, defaultVendorId?, notes? } — managers only. */
export async function POST(request: Request) {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  const body = await request.json().catch(() => null)
  return answer(await createInventoryItem(r.admin, r.actor, body), 201)
}
