import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { mayLogPallets, parsePalletsUsed } from '@/lib/lot-pallets'
import { writeLotPalletsUsed } from '@/lib/lot-pallets-db'
import { crewTapDay } from '@/lib/crew-offline'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/pallets  { id, used, note? } — public (no session): the crew's phone link records the pallets used on ONE of
 * its own project stops (id = the stop's work order id). The stop must be one this link shows today (assigned to this crew); a count and a
 * note only, never a price.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  const body = (await request.json().catch(() => null)) as ({ id?: unknown } & Record<string, unknown>) | null
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!id) return NextResponse.json({ error: 'Pick the stop' }, { status: 400 })
  const parsed = parsePalletsUsed(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  // The day it was tapped (sent late from the phone's queue: that day's stops; today or yesterday).
  const day = crewTapDay(body, await loadOrgTimeZone(admin, crew.orgId))
  const stops = await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, day).catch(() => null)
  if (!stops) return NextResponse.json({ error: 'Could not check your stops. Try again.' }, { status: 503 })
  const stop = stops.find((s) => s.id === id)
  // A FINISHED stop (lib/crew-link.ts crewAccessClosed) still takes its pallets count on purpose (2026-12-22): the 4th after photo completes
  // the trade before the Finish sheet's count arrives from the outbox, and this answer carries no job details back.
  if (!mayLogPallets({ kind: 'crew', assigned: !!stop })) return NextResponse.json({ error: 'Stop not found' }, { status: 404 })
  const res = await writeLotPalletsUsed(admin, crew.orgId, stop!.jobId, parsed.value, { userId: null, label: crew.crewName })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ ok: true, changed: res.changed })
}
