import { NextResponse } from 'next/server'

import { loadCrewProjectStops, type CrewProjectStop } from '@/lib/crew-day-projects'
import { parseCrewProblem } from '@/lib/crew-flow'
import { notifyOfficeCrewProblem } from '@/lib/crew-flow-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isOrgFeatureOn, orgFeatureOffResponse } from '@/lib/org-features-server'
import { ymdInZone } from '@/lib/service-plans'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { loadCrewVisit, loadVisits } from '@/lib/service-plans-db'
import { createServiceClient } from '@/lib/supabase/service'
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
  const visit = await loadCrewVisit(admin, crew, id)
  let stop: CrewProjectStop | undefined
  if (!visit) {
    const today = ymdInZone(new Date(), await loadOrgTimeZone(admin, crew.orgId))
    const stops = await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, today, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }).catch(() => [])
    stop = stops.find((s) => s.id === id)
    if (!stop) return (await replay()) ?? NextResponse.json({ error: 'Stop not found' }, { status: 404 })
  }
  const res = await rollWorkOrder(admin, crew.orgId, id, { reason, by: { userId: null, subId: crew.subId }, schedulingUserId: '', onlySubId: crew.subId, expectFrom: from })
  if (!res.ok) return (res.status === 409 ? await replay() : null) ?? NextResponse.json({ error: res.error }, { status: res.status })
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
