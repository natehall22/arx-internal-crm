import { NextResponse } from 'next/server'

import { crewStartRefusal } from '@/lib/crew-flow-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { createServiceClient } from '@/lib/supabase/service'
import { FINISHING_ACTIONS, parseClockTap } from '@/lib/time-tracking'
import { applyClockTap, loadClockState, type ClockActor } from '@/lib/time-tracking-db'

export const dynamic = 'force-dynamic'
// A tap re-syncs payroll hours (per-person lease, up to ~6 s each) and labor cost (per job / visit lease, up to ~4 s each).
export const maxDuration = 60

const noStore = { 'Cache-Control': 'no-store, private' }

/** The crew this phone link is for, when the company uses the time clock. Null = no clock (a sub, a dead link, switch off). */
async function crewActor(token: string, finishing = false): Promise<{ admin: ReturnType<typeof createServiceClient>; actor: ClockActor & { via: 'crew_link' } } | null> {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, token)
  // A tap that only finishes something running is taken even after the company turned the clock off.
  if (!crew || (!finishing && !(await isOrgFeatureOn(crew.orgId, 'timeTracking')))) return null
  return { admin, actor: { via: 'crew_link', orgId: crew.orgId, subId: crew.subId } }
}

/** GET — who on this crew is clocked in, lunch, machines running, and any "what time did you finish?" questions. */
export async function GET(_request: Request, { params }: { params: { token: string } }) {
  const c = await crewActor(params.token)
  if (!c) return NextResponse.json({ error: 'No time clock on this link' }, { status: 404, headers: noStore })
  return NextResponse.json(await loadClockState(c.admin, c.actor), { headers: noStore })
}

/**
 * POST — one tap from the crew phone (public: the link is the key). Taps may arrive late from the phone's offline
 * queue; each carries its own id so a resend changes nothing. 4xx with `permanent: true` = don't retry.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const parsed = parseClockTap(await request.json().catch(() => null))
  const c = await crewActor(params.token, !('error' in parsed) && FINISHING_ACTIONS.includes(parsed.tap.action))
  // A dead link is final; a My day (`me.<crew>`) whose session ran out keeps the tap on the phone (crewLinkGone).
  if (!c) return NextResponse.json(await crewLinkGone(params.token), { status: 404, headers: noStore })
  if ('error' in parsed) return NextResponse.json({ error: parsed.error, permanent: true }, { status: 400, headers: noStore })
  // Only the next stop can be started (the crew day flow): a job clock-in on a later stop waits until the one before it is Done or Skipped.
  const refused = await crewStartRefusal(c.admin, { orgId: c.actor.orgId, subId: c.actor.subId }, parsed.tap)
  if (refused) return NextResponse.json({ error: refused, permanent: true }, { status: 409, headers: noStore })
  const res = await applyClockTap(c.admin, c.actor, parsed.tap)
  if (!res.ok) return NextResponse.json({ error: res.error, permanent: res.permanent ?? false }, { status: res.status, headers: noStore })
  return NextResponse.json({ ok: true, done: res.done, ...(res.held ? { held: true } : {}) }, { headers: noStore })
}
