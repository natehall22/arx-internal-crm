import { NextResponse } from 'next/server'

import { loadCrewProjectStops, type CrewProjectStop } from '@/lib/crew-day-projects'
import { CREW_WORK_FINISHED_MESSAGE } from '@/lib/crew-link'
import { parseCrewProblem } from '@/lib/crew-flow'
import { notifyOfficeCrewProblem } from '@/lib/crew-flow-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isOrgFeatureOn, orgFeatureOffResponse } from '@/lib/org-features-server'
import { crewTapDay } from '@/lib/crew-offline'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { loadCrewVisit, loadVisits } from '@/lib/service-plans-db'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'
import { rollWorkOrder } from '@/lib/work-order-roll'
import { findCrewRoll } from '@/lib/work-order-moves-db'
import { parseRollReason } from '@/lib/work-order-rolls'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/roll  { id, from, reason? } — public (no session): the crew's phone link taps "Not ready — roll" on ONE of
 * its own stops from yesterday or today (a visit, or a project stop). It lands on the crew's next working day; the office sees
 * "Rolled N×" and the reason. A crew can roll its own work forward only — nothing else about the schedule.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  const off = await orgFeatureOffResponse(crew.orgId, 'servicePlans')
  if (off) return off
  const body = (await request.json().catch(() => null)) as { id?: unknown; reason?: unknown; from?: unknown } | null
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!id) return NextResponse.json({ error: 'Pick the stop' }, { status: 400 })
  const from = typeof body?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.from) ? body.from : ''
  if (!from) return NextResponse.json({ error: 'from (the day you saw it on) is required' }, { status: 400 })
  const reason = parseRollReason(body?.reason)
  if (reason && typeof reason === 'object') return NextResponse.json(reason, { status: 400 })
  // The stop must be one this link shows: one of its visits (yesterday / today), or a project stop of today.
  // "Can't finish" / "Skip / Problem" from the crew day flow ride on the roll: the office gets a bell once the roll has moved the stop.
  const problem = parseCrewProblem((body as { problem?: unknown } | null)?.problem)
  // A repeat of a roll that already went through (the phone's offline queue resending after a lost answer, a double tap): the stop
  // is no longer on `from`, and THIS crew rolled it from `from` lately — answer with that day; no second move, no second bell.
  const replay = async () => {
    const done = await findCrewRoll(admin, crew.orgId, id, crew.subId, from)
    return done ? NextResponse.json({ ok: true, to: done.to, replay: true }) : null
  }
  // The office moved (or closed) this crew's stop first: the roll is refused, but the work is no longer on `from`, so the phone
  // treats the roll as settled and still sends the clock stop that rides after it (`alreadyMoved`).
  const settled = async (): Promise<boolean> => {
    const { data } = await orgDb(admin, crew.orgId).from('work_orders').select('status, scheduled_date, assigned_sub_id').eq('id', id).maybeSingle()
    const wo = data as { status: string; scheduled_date: string | null; assigned_sub_id: string | null } | null
    return !!wo && wo.assigned_sub_id === crew.subId && (wo.status !== 'scheduled' || wo.scheduled_date !== from)
  }
  const visit = await loadCrewVisit(admin, crew, id)
  let stop: CrewProjectStop | undefined
  if (!visit) {
    // The day it was tapped (sent late from the phone's queue: that day's stops; today or yesterday).
    const day = crewTapDay(body as Record<string, unknown> | null, await loadOrgTimeZone(admin, crew.orgId))
    const stops = await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, day, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }).catch(() => [])
    stop = stops.find((s) => s.id === id)
    if (!stop) return (await replay()) ?? ((await settled()) ? NextResponse.json({ error: 'Already moved', alreadyMoved: true }, { status: 409 }) : NextResponse.json({ error: 'Stop not found' }, { status: 404 }))
    // Finished work is closed to the crew (lib/crew-link.ts crewAccessClosed): nothing to roll; settled, so the clock stop behind it still goes.
    if (stop.finished) return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE, alreadyMoved: true }, { status: 409 })
  }
  const res = await rollWorkOrder(admin, crew.orgId, id, { reason, by: { userId: null, subId: crew.subId, crewUserId: crew.userId ?? null }, schedulingUserId: '', onlySubId: crew.subId, expectFrom: from })
  if (!res.ok) return (res.status === 409 ? await replay() : null) ?? NextResponse.json({ error: res.error, ...(res.status === 409 && (await settled()) ? { alreadyMoved: true } : {}) }, { status: res.status })
  if (problem) {
    // Office-only words: the lot / job for a job stop; the customer and address for a visit (read for this crew and the day it was on).
    let stopLabel = stop ? [stop.lot ?? stop.tradeLabel, stop.jobNumber ? `Job ${stop.jobNumber}` : null].filter(Boolean).join(' · ') : 'A visit'
    if (!stop) {
      const v = (await loadVisits(admin, crew.orgId, { from, to: from, subId: crew.subId, accessNotes: false }).catch(() => [])).find((x) => x.id === id)
      if (v) stopLabel = [v.customerName, v.address].filter(Boolean).join(' — ') || v.planName || stopLabel
    }
    await notifyOfficeCrewProblem(admin, { orgId: crew.orgId, subId: crew.subId, crewName: crew.crewName }, { problem, stopLabel, toDay: res.to, jobId: stop?.jobId ?? null })
  }
  return NextResponse.json({ ok: true, to: res.to, rolls: res.rolls })
}
