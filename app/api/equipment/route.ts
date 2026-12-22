import { NextResponse } from 'next/server'

import { createEquipment, createSeveralEquipment } from '@/lib/equipment-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET /api/equipment — managers: every active piece + people, crews, the machine list and today's crew checks; everyone else: only what they or their crew have. No money. */
export async function GET() {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  try {
    const { loadEquipmentPageData } = await import('@/lib/equipment-page-data')
    return NextResponse.json(await loadEquipmentPageData(r.admin, r.actor))
  } catch (e) {
    console.error('[equipment] list failed', e)
    return NextResponse.json({ error: 'Could not load equipment' }, { status: 500 })
  }
}

/**
 * POST /api/equipment — managers only.
 *   { name, assetKind?, kind?, serial?, notes?, holderId? | crewId?, serviceEveryDays?, serviceDueOn?, serviceAssigneeId?, ...kind fields }
 *   { several: "Truck 3, vehicle\nMower 2" } — add several at once (idempotent on name).
 */
export async function POST(request: Request) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (body && typeof body.several === 'string') return answer(await createSeveralEquipment(r.admin, r.actor, body.several), 201)
  return answer(await createEquipment(r.admin, r.actor, body), 201)
}
