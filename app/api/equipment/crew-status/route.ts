import { NextResponse } from 'next/server'

import { takesDailyCheck } from '@/lib/equipment'
import { listEquipment } from '@/lib/equipment-db'
import { isYmd } from '@/lib/service-plans'
import { stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * GET ?day=YYYY-MM-DD — for the Schedule's Dispatch columns: per crew, its gear that is Out of service (the same status function as
 * the Fleet page) AND matters that day: the crew's rig (vehicles / trailers), or a machine that one of the crew's stops that day
 * needs (truck-sheet machines, matched by the machine-list link). Managers only; anyone else gets an empty answer (no chip).
 */
export async function GET(request: Request) {
  const r = await stockRequest('equipment')
  if (r instanceof Response || !r.actor.manage) return NextResponse.json({ down: {} })
  const list = await listEquipment(r.admin, r.actor, new Date(), { places: false }).catch(() => null)
  if (!list?.ready) return NextResponse.json({ down: {} })
  const q = new URL(request.url).searchParams.get('day')
  const day = q && isYmd(q) ? q : list.today
  const downs = list.rows.filter((x) => x.crewId && x.status === 'out_of_service')
  const down: Record<string, string[]> = {}
  const machineCrews = Array.from(new Set(downs.filter((x) => !takesDailyCheck(x.assetKind) && x.machineItemId).map((x) => x.crewId as string)))
  const needed = new Map<string, Set<string>>()
  if (machineCrews.length > 0) {
    const [{ loadVisits }, { loadCrewProjectStops }, { loadDayMachineIds }] = await Promise.all([import('@/lib/service-plans-db'), import('@/lib/crew-day-projects'), import('@/lib/truck-sheet-db')])
    for (const crewId of machineCrews.slice(0, 20)) {
      try {
        const [visits, stops] = await Promise.all([loadVisits(r.admin, r.actor.orgId, { from: day, to: day, subId: crewId, accessNotes: false }), loadCrewProjectStops(r.admin, { orgId: r.actor.orgId, subId: crewId }, day)])
        const open = visits.filter((v) => v.status === 'scheduled')
        needed.set(crewId, new Set(await loadDayMachineIds(r.admin, r.actor.orgId, open.map((v) => ({ id: v.id, planId: v.planId, step: v.step })), stops.filter((s) => s.status !== 'completed').map((s) => s.id))))
      } catch (e) {
        console.error('[equipment] crew machines failed', e instanceof Error ? e.message : e)
      }
    }
  }
  for (const x of downs) {
    const matters = takesDailyCheck(x.assetKind) || (!!x.machineItemId && !!needed.get(x.crewId as string)?.has(x.machineItemId))
    if (matters) (down[x.crewId as string] ??= []).push(x.name)
  }
  return NextResponse.json({ down })
}
