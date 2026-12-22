import { NextResponse } from 'next/server'

import { takesDailyCheck } from '@/lib/equipment'
import { listEquipment } from '@/lib/equipment-db'
import { isYmd } from '@/lib/service-plans'
import { stockRequest } from '@/lib/stock-route'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

/**
 * GET ?day=YYYY-MM-DD — for the Schedule's Dispatch columns: per crew, its gear that is Out of service (the same status function as
 * the Fleet page) AND matters that day: the crew's rig (vehicles / trailers), or a machine one of the crew's stops that day needs
 * (truck-sheet machines, matched by the machine-list link). A few reads for all crews together. Managers only; anyone else (or the
 * switch off) gets an empty answer, so no chip.
 */
export async function GET(request: Request) {
  const r = await stockRequest('equipment')
  if (r instanceof Response || !r.actor.manage) return NextResponse.json({ down: {} })
  const list = await listEquipment(r.admin, r.actor, new Date(), { places: false }).catch(() => null)
  if (!list?.ready) return NextResponse.json({ down: {} })
  const q = new URL(request.url).searchParams.get('day')
  const day = q && isYmd(q) ? q : list.today
  const downs = list.rows.filter((x) => x.crewId && x.status === 'out_of_service')
  const machineCrews = Array.from(new Set(downs.filter((x) => !takesDailyCheck(x.assetKind) && x.machineItemId).map((x) => x.crewId as string)))
  const needed = new Map<string, Set<string>>()
  if (machineCrews.length > 0) {
    try {
      const [{ loadVisits }, { projectStopsToday }, { loadStopMachineIds }, { addDaysYmd }] = await Promise.all([import('@/lib/service-plans-db'), import('@/lib/crew-day-projects'), import('@/lib/truck-sheet-db'), import('@/lib/service-plans')])
      const crews = new Set(machineCrews)
      const [visits, wo] = await Promise.all([
        loadVisits(r.admin, r.actor.orgId, { from: day, to: day, accessNotes: false }),
        // The crew project stops' own read (lib/crew-day-projects.ts), for these crews at once.
        orgDb(r.admin, r.actor.orgId).from('work_orders').select('id, assigned_sub_id, status, scheduled_date, install_days').in('assigned_sub_id', machineCrews).eq('work_order_type', 'install').not('trade', 'is', null).not('job_id', 'is', null).neq('status', 'cancelled').gte('scheduled_date', addDaysYmd(day, -1)).lte('scheduled_date', day),
      ])
      const open = visits.filter((v) => v.status === 'scheduled' && v.subId && crews.has(v.subId))
      const stops = projectStopsToday((wo.data ?? []) as Array<{ id: string; assigned_sub_id: string; status: string; scheduled_date: string | null; install_days: unknown }>, day).filter((s) => s.status !== 'completed')
      const byStop = await loadStopMachineIds(r.admin, r.actor.orgId, open.map((v) => ({ id: v.id, planId: v.planId, step: v.step })), stops.map((s) => s.id))
      const add = (crew: string, ids: string[] | undefined) => { const set = needed.get(crew) ?? new Set<string>(); for (const i of ids ?? []) set.add(i); needed.set(crew, set) }
      for (const v of open) add(v.subId as string, byStop.get(v.id))
      for (const s of stops) add(s.assigned_sub_id, byStop.get(s.id))
    } catch (e) {
      console.error('[equipment] crew machines failed', e instanceof Error ? e.message : e)
    }
  }
  const down: Record<string, string[]> = {}
  for (const x of downs) {
    const matters = takesDailyCheck(x.assetKind) || (!!x.machineItemId && !!needed.get(x.crewId as string)?.has(x.machineItemId))
    if (matters) (down[x.crewId as string] ??= []).push(x.name)
  }
  return NextResponse.json({ down })
}
