import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { CREW_WORK_FINISHED_MESSAGE } from '@/lib/crew-link'
import { crewTapDay, crewTapTime } from '@/lib/crew-offline'
import { applyJobChecklistAction, saveJobSignoff } from '@/lib/job-checklist-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeCrewDay } from '@/lib/service-plans-access'
import { cleanPrintName, cleanSignatureImage } from '@/lib/signing-input'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/jobs/[jobId]/checklist — public (the crew's phone link or a lead's My day): one change to the job's
 * checklist (lib/job-checklist-db.ts, the one writer). Only a job on one of THIS crew's stops on the day it was tapped (today or
 * yesterday: an offline tap sent next morning). Body, with the outbox's `at` / `deviceNow` / `tapId`:
 *   { action: 'tick', label, done }               a tick / untick (a photo item needs its photo; a sign-off item is never ticked here)
 *   { action: 'signoff', label, name, signature }  the builder's super signs (typed name + finger signature, PNG data URL)
 * A repeat (ticked already, signed already) answers OK and changes nothing, so an offline replay is safe.
 */
export async function POST(request: Request, { params }: { params: { token: string; jobId: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'Nothing to save', permanent: true }, { status: 400 })
  const tz = await loadOrgTimeZone(admin, crew.orgId)
  const day = crewTapDay(body, tz)
  const stops = await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, day, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }).catch(() => null)
  if (!stops) return NextResponse.json({ error: 'Could not check your stops. Try again.' }, { status: 503 })
  if (!stops.some((s) => s.jobId === params.jobId)) return NextResponse.json({ error: 'That job isn’t on your day', permanent: true }, { status: 404 })
  // Finished work is closed to the crew (lib/crew-link.ts crewAccessClosed): every one of this crew's stops on the job is done.
  if (!stops.some((s) => s.jobId === params.jobId && !s.finished)) return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE, permanent: true }, { status: 410 })
  const at = crewTapTime(body) ?? new Date()
  const actor = { kind: 'crew' as const, name: crew.crewName }
  if (body.action === 'signoff') {
    const name = cleanPrintName(body.name)
    const signature = cleanSignatureImage(body.signature)
    if (!name) return NextResponse.json({ error: 'Type the super’s name', permanent: true }, { status: 400 })
    if (!signature) return NextResponse.json({ error: 'The signature didn’t come through. Sign again.', permanent: true }, { status: 400 })
    const r = await saveJobSignoff(admin, { orgId: crew.orgId, jobId: params.jobId, actor, label: body.label, name, signature, signedAt: at.toISOString() })
    if (!r.ok) return NextResponse.json({ error: r.error, ...(r.status === 503 ? {} : { permanent: true }) }, { status: r.status })
    return NextResponse.json({ ok: true, alreadyDone: !r.changed, checklist: r.items })
  }
  if (body.action !== 'tick') return NextResponse.json({ error: 'Unknown action', permanent: true }, { status: 400 })
  const r = await applyJobChecklistAction(admin, { orgId: crew.orgId, jobId: params.jobId, actor, action: { type: 'tick', label: body.label, done: body.done }, now: at })
  if (!r.ok) return NextResponse.json({ error: r.error, ...(r.status === 503 ? {} : { permanent: true }) }, { status: r.status })
  return NextResponse.json({ ok: true, alreadyDone: !r.changed, checklist: r.items })
}
