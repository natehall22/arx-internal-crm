import { NextResponse } from 'next/server'

import { assignEquipment, markEquipmentServiced, retireEquipment, updateEquipment } from '@/lib/equipment-db'
import { reportEquipmentProblem } from '@/lib/equipment-logs-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/equipment/<id> — one change per request (each is one audited writer):
 *   managers: { action: 'update', ...fields } · { action: 'assign', holderId? | crewId? (neither = the shop) } · { action: 'serviced', servicedOn? } · { action: 'retire' }
 *   managers, or the person / crew member who has it: { action: 'problem', id?, canUse, note? }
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
      return answer(await assignEquipment(r.admin, r.actor, params.id, 'crewId' in rest || 'holderId' in rest ? { holderId: rest.holderId ?? null, crewId: rest.crewId ?? null } : null))
    case 'serviced':
      return answer(await markEquipmentServiced(r.admin, r.actor, params.id, rest.servicedOn))
    case 'retire':
      return answer(await retireEquipment(r.admin, r.actor, params.id))
    case 'problem':
      return answer(await reportEquipmentProblem(r.admin, { ...r.actor, name: r.profile.full_name ?? null }, params.id, rest), 201)
    default:
      return NextResponse.json({ error: 'Unknown change' }, { status: 400 })
  }
}
