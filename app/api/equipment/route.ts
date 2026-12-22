import { NextResponse } from 'next/server'

import { createEquipment, listEquipment, listStockPeople } from '@/lib/equipment-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET /api/equipment — managers: every active piece + the people list; everyone else: only what is assigned to them. */
export async function GET() {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  try {
    const list = await listEquipment(r.admin, r.actor)
    if (!list.ready) return NextResponse.json({ ready: false, rows: [], manage: r.actor.manage })
    const people = r.actor.manage ? await listStockPeople(r.admin, r.actor.orgId) : []
    return NextResponse.json({ ready: true, rows: list.rows, today: list.today, manage: r.actor.manage, people })
  } catch (e) {
    console.error('[equipment] list failed', e)
    return NextResponse.json({ error: 'Could not load equipment' }, { status: 500 })
  }
}

/** POST /api/equipment { name, kind?, serial?, notes?, holderId?, serviceEveryDays?, serviceDueOn?, serviceAssigneeId? } — managers only. */
export async function POST(request: Request) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const body = await request.json().catch(() => null)
  return answer(await createEquipment(r.admin, r.actor, body), 201)
}
