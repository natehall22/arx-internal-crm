import { NextResponse } from 'next/server'

import { checkAfterPhotoGate, loadAfterPhotoRules } from '@/lib/after-photos-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { completeTradeFromCrewPhotos } from '@/lib/job-status-events'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { crewTapDay } from '@/lib/crew-offline'
import { jobChecklistLock } from '@/lib/job-checklist-db'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { CREW_WORK_FINISHED_MESSAGE } from '@/lib/crew-link'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/stops/[id]/done — public (no session): the crew's phone link marks ONE of its own lot stops done (id = the
 * stop's work order id). Only when the company requires after photos on lot stops, and only once the four tagged photos are in (the same
 * rule as the 4th photo completing the trade: `completeTradeFromCrewPhotos`, the one completer). Never completes the job.
 */
export async function POST(request: Request, { params }: { params: { token: string; id: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  // The day it was tapped (a Done sent late from the phone's queue is checked against that day's stops; today or yesterday).
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const day = crewTapDay(body, await loadOrgTimeZone(admin, crew.orgId))
  const stops = await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, day, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }).catch(() => null)
  if (!stops) return NextResponse.json({ error: 'Could not check your stops. Try again.' }, { status: 503 })
  const stop = stops.find((s) => s.id === params.id)
  // Already completed (the 4th photo, or the office's "complete anyway"): a crew Done is a replay (checked first: a finished stop carries no lot).
  if (stop && stop.status === 'completed') return NextResponse.json({ ok: true, alreadyDone: true })
  // The job itself is finished (complete / collected): closed to the crew (lib/crew-link.ts crewAccessClosed).
  if (stop?.finished) return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE, permanent: true }, { status: 410 })
  if (!stop || !stop.lot) return NextResponse.json({ error: 'Stop not found' }, { status: 404 })
  if (!(await loadAfterPhotoRules(admin, crew.orgId)).lot) return NextResponse.json({ error: 'Ask the office to mark this one done.' }, { status: 403 })
  // "Mark done" is locked until every item of the job's checklist is ticked (lib/job-checklist.ts): a real lock is final for this tap
  // (409, the phone shows the words and stops retrying); only an unreadable checklist asks it to try again (503).
  const lock = await jobChecklistLock(admin, crew.orgId, stop.jobId)
  if (lock === 'unknown') return NextResponse.json({ error: 'Could not check the job’s checklist. Try again.' }, { status: 503 })
  if (lock) return NextResponse.json({ error: lock, code: 'checklist_open', permanent: true }, { status: 409 })
  const gate = await checkAfterPhotoGate(admin, crew.orgId, stop.id, true)
  if (!gate.ok) return NextResponse.json({ error: gate.error, missingPhotoTags: gate.missingPhotoTags }, { status: gate.status })
  const done = await completeTradeFromCrewPhotos(admin, { orgId: crew.orgId, jobId: stop.jobId, workOrderId: stop.id, crewSaidDone: true })
  if (!done.completed && done.checklist) return done.retry ? NextResponse.json({ error: done.checklist }, { status: 503 }) : NextResponse.json({ error: done.checklist, code: 'checklist_open', permanent: true }, { status: 409 })
  if (!done.completed) return NextResponse.json({ error: 'Could not mark it done. Try again, or ask the office.' }, { status: 409 })
  return NextResponse.json({ ok: true })
}
