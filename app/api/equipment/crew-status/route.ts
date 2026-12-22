import { NextResponse } from 'next/server'

import { listEquipment } from '@/lib/equipment-db'
import { stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * GET — for the Schedule's Dispatch columns: per crew, the names of its assigned pieces that are Out of service (the same status
 * function as the Fleet page). Managers only; anyone else (or the switch off) gets an empty answer, so the chip just doesn't show.
 */
export async function GET() {
  const r = await stockRequest('equipment')
  if (r instanceof Response || !r.actor.manage) return NextResponse.json({ down: {} })
  const list = await listEquipment(r.admin, r.actor, new Date(), { places: false }).catch(() => null)
  const down: Record<string, string[]> = {}
  if (list?.ready) for (const row of list.rows) if (row.crewId && row.status === 'out_of_service') (down[row.crewId] ??= []).push(row.name)
  return NextResponse.json({ down })
}
