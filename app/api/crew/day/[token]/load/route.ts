import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { saveCrewDayLoad } from '@/lib/crew-flow-db'
import { ymdInZone } from '@/lib/service-plans'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/load  { palletsLoaded } — public (no session): the crew lead types how many pallets went on the truck this
 * morning (blank clears it). One number per crew per company day (the link's own crew and the company's today, never request values).
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  const body = (await request.json().catch(() => null)) as { palletsLoaded?: unknown } | null
  const today = ymdInZone(new Date(), await loadOrgTimeZone(admin, crew.orgId))
  const res = await saveCrewDayLoad(admin, { orgId: crew.orgId, subId: crew.subId, label: crew.crewName }, today, body?.palletsLoaded ?? null)
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ ok: true, palletsLoaded: res.palletsLoaded })
}
