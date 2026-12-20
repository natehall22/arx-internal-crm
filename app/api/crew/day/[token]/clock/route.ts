import { NextResponse } from 'next/server'

import { crewStartRefusal } from '@/lib/crew-flow-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeCrewDay } from '@/lib/service-plans-access'
import { MY_DAY_TOKEN_PREFIX } from '@/lib/service-plans'
import { createServiceClient } from '@/lib/supabase/service'
import { parseClockTap } from '@/lib/time-tracking'
import { applyClockTap, loadClockState, type ClockActor } from '@/lib/time-tracking-db'

export const dynamic = 'force-dynamic'
// A tap re-syncs payroll hours (per-person lease, up to ~6 s each) and labor cost (per job / visit lease, up to ~4 s each).
export const maxDuration = 60

const noStore = { 'Cache-Control': 'no-store, private' }

/** The crew this phone link is for, when the company uses the time clock. Null = no clock (a sub, a dead link, switch off). */
async function crewActor(token: string): Promise<{ admin: ReturnType<typeof createServiceClient>; actor: ClockActor & { via: 'crew_link' } } | null> {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, token)
  if (!crew || !(await isOrgFeatureOn(crew.orgId, 'timeTracking'))) return null
  return { admin, actor: { via: 'crew_link', orgId: crew.orgId, subId: crew.subId } }
}

/**
 * May a refused My day tap be sent again later? Only when the session is missing or ran out (sign in, then it goes) or the
 * company lookup is down for a moment. A real session that is refused (deactivated, another company's person) is final.
 */
async function retryLater(): Promise<boolean> {
  const { sessionState } = await import('@/lib/auth')
  const s = await sessionState()
  return s === 'signed_out' || s === 'unavailable'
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
  const c = await crewActor(params.token)
  if (!c) {
    // A signed-in lead's My day (`me.<crew>`) with NO session (it ran out while the tap sat offline): the phone keeps the tap and
    // sends it after sign-in. Any other refusal (not lead any more, crew or switch off, someone else signed in) is final, so
    // one dead tap never holds up the queue behind it.
    const signedOut = params.token.startsWith(MY_DAY_TOKEN_PREFIX) && (await retryLater())
    return NextResponse.json(
      { error: signedOut ? 'Signed out — sign in again to send this tap.' : 'This link is no longer active — ask the office for a new one.', permanent: !signedOut },
      { status: 404, headers: noStore }
    )
  }
  const parsed = parseClockTap(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error, permanent: true }, { status: 400, headers: noStore })
  // Only the next stop can be started (the crew day flow): a job clock-in on a later stop waits until the one before it is Done or Skipped.
  const refused = await crewStartRefusal(c.admin, { orgId: c.actor.orgId, subId: c.actor.subId }, parsed.tap)
  if (refused) return NextResponse.json({ error: refused, permanent: true }, { status: 409, headers: noStore })
  const res = await applyClockTap(c.admin, c.actor, parsed.tap)
  if (!res.ok) return NextResponse.json({ error: res.error, permanent: res.permanent ?? false }, { status: res.status, headers: noStore })
  return NextResponse.json({ ok: true, done: res.done }, { headers: noStore })
}
