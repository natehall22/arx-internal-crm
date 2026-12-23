import { NextResponse } from 'next/server'

import { checkAfterPhotoGate, loadAfterPhotoRules } from '@/lib/after-photos-db'
import { CREW_VISIT_ACTIONS, SERVICE_STEP, parseVisitAction } from '@/lib/service-plans'
import { applyVisitAction, loadCrewVisit } from '@/lib/service-plans-db'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { createServiceClient } from '@/lib/supabase/service'
import { crewTapTime, crewVisitReplay } from '@/lib/crew-offline'
import { orgDb } from '@/lib/supabase/org-db'
import { CREW_WORK_FINISHED_MESSAGE, crewAccessClosedNow } from '@/lib/crew-link'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/visits/[id] — public (no session): the crew's phone link marks one of ITS visits from
 * yesterday or today done, or skipped with a reason. Never reopen / move / reassign (the office does those).
 */
export async function POST(request: Request, { params }: { params: { token: string; id: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const action = parseVisitAction(raw)
  if ('error' in action) return NextResponse.json({ error: action.error }, { status: 400 })
  if (!CREW_VISIT_ACTIONS.includes(action.action)) return NextResponse.json({ error: 'Ask the office to change that' }, { status: 403 })
  const visit = await loadCrewVisit(admin, crew, params.id)
  if (!visit) return NextResponse.json({ error: 'Visit not found' }, { status: 404 })
  // A repeat (the phone's offline queue resending after a lost answer, or a double tap): already in the state asked for = done.
  if (crewVisitReplay(action.action, visit.status)) return NextResponse.json({ ok: true, alreadyDone: true })
  // Finished past the company's grace (lib/crew-link.ts crewAccessClosed): no other change from the crew phone.
  if (await crewAccessClosedNow(admin, crew.orgId, { status: visit.status, completedAt: visit.completedAt })) return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE, permanent: true }, { status: 410 })
  // "Required after photos": a recurring service visit (not a follow-on step) is not done until the four tagged photos are in.
  if (action.action === 'done' && visit.status === 'scheduled' && (await loadAfterPhotoRules(admin, crew.orgId)).visits) {
    const { data: wo } = await orgDb(admin, crew.orgId).from('work_orders').select('visit_step').eq('id', visit.id).maybeSingle()
    if (((wo as { visit_step?: string | null } | null)?.visit_step ?? SERVICE_STEP) === SERVICE_STEP) {
      const gate = await checkAfterPhotoGate(admin, crew.orgId, visit.id, true)
      if (!gate.ok) return NextResponse.json({ error: gate.error, missingPhotoTags: gate.missingPhotoTags }, { status: gate.status })
    }
  }
  // The time it was tapped (it may have waited on the phone with no signal), clamped like a clock tap; a bad / too-old time = now.
  const tappedAt = crewTapTime(raw)
  const res = await applyVisitAction(admin, crew.orgId, visit.id, action, { userId: null, subId: crew.subId }, { onlySubId: crew.subId, ...(tappedAt ? { tappedAt } : {}) })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ ok: true })
}
