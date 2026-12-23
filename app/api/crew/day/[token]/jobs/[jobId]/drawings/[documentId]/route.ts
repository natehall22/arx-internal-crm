import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { signCrewDrawing } from '@/lib/files/drawings'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeCrewDay } from '@/lib/service-plans-access'
import { ymdInZone } from '@/lib/timezone'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/crew/day/[token]/jobs/[jobId]/drawings/[documentId] — public (the crew's phone link or a lead's My day): open ONE
 * current drawing / permit set of a job on one of THIS crew's open stops today, in this crew's company (lib/files/drawings.ts).
 * Answers a 10-minute signed link (redirect). An older version, another job, another company or a finished stop answers 404.
 */
export async function GET(_request: Request, { params }: { params: { token: string; jobId: string; documentId: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  const today = ymdInZone(new Date(), await loadOrgTimeZone(admin, crew.orgId))
  const stops = await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, today, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }).catch(() => null)
  if (!stops) return NextResponse.json({ error: 'Could not check your stops. Try again.' }, { status: 503 })
  // Only a stop of this crew that is not finished (lib/crew-link.ts crewAccessClosed: done past the company's grace, default 2 hours).
  const onDay = stops.some((s) => s.jobId === params.jobId && !s.finished)
  if (!onDay) return NextResponse.json({ error: 'That job isn’t on your day' }, { status: 404 })
  const url = await signCrewDrawing(admin, crew.orgId, params.jobId, params.documentId)
  if (!url) return NextResponse.json({ error: 'This drawing isn’t available any more. Ask the office for the latest.' }, { status: 404 })
  return NextResponse.redirect(url)
}
