import { NextResponse } from 'next/server'

import { assignEquipment, markEquipmentServiced, retireEquipment, updateEquipment } from '@/lib/equipment-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/equipment/<id> — one change per request (managers only; each is one audited writer in lib/equipment-db.ts):
 *   { action: 'update', ...fields } · { action: 'assign', holderId: uuid | null (the shop) } · { action: 'serviced', servicedOn? } · { action: 'retire' }
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const { action, ...rest } = body
  switch (action) {
    case 'update':
      return answer(await updateEquipment(r.admin, r.actor, params.id, rest))
    case 'assign':
      return answer(await assignEquipment(r.admin, r.actor, params.id, rest.holderId ?? null))
    case 'serviced':
      return answer(await markEquipmentServiced(r.admin, r.actor, params.id, rest.servicedOn))
    case 'retire':
      return answer(await retireEquipment(r.admin, r.actor, params.id))
    default:
      return NextResponse.json({ error: 'Unknown change' }, { status: 400 })
  }
}
