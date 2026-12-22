import { NextResponse } from 'next/server'

import { retireInventoryItem, setInventoryCount, updateInventoryItem } from '@/lib/inventory-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/inventory/<id> — one change per request (managers only; audited writers in lib/inventory-db.ts):
 *   { action: 'update', ...fields } · { action: 'count', count, expected (the count you saw), note? } · { action: 'retire' }
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const { action, ...rest } = body
  switch (action) {
    case 'update':
      return answer(await updateInventoryItem(r.admin, r.actor, params.id, rest))
    case 'count':
      return answer(await setInventoryCount(r.admin, r.actor, params.id, { count: rest.count, expected: rest.expected, note: rest.note }))
    case 'retire':
      return answer(await retireInventoryItem(r.admin, r.actor, params.id))
    default:
      return NextResponse.json({ error: 'Unknown change' }, { status: 400 })
  }
}
