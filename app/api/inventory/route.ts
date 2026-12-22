import { NextResponse } from 'next/server'

import { createInventoryItem, listInventory, listRestockJobs, listStockVendors } from '@/lib/inventory-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET /api/inventory — managers only (everyone else 404). `?jobs=1` adds the open jobs a restock order can go on. */
export async function GET(request: Request) {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  try {
    const list = await listInventory(r.admin, r.actor)
    if ('ok' in list) return answer(list)
    if (!list.ready) return NextResponse.json({ ready: false, rows: [], vendors: [] })
    const wantJobs = new URL(request.url).searchParams.get('jobs') === '1'
    const [vendors, jobs] = await Promise.all([listStockVendors(r.admin, r.actor.orgId), wantJobs ? listRestockJobs(r.admin, r.profile) : Promise.resolve(undefined)])
    return NextResponse.json({ ready: true, rows: list.rows, vendors, ...(jobs ? { jobs } : {}) })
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
