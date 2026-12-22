import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { crewTapDay } from '@/lib/crew-offline'
import { crewAllGood, crewReportProblem } from '@/lib/equipment-logs-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeCrewDay } from '@/lib/service-plans-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST /api/crew/day/[token]/fleet — public (the crew link is the key), sent through the crew page's outbox (offline-first):
 *   { action: 'all_good', readings?: { <pieceId>: miles | hours }, at } — the rig check (one Inspection per piece per day; replay = OK)
 *   { action: 'problem', tapId, equipmentId, canUse, note?, at } — "Something's wrong" (one problem + one Task per tap id; replay = OK)
 * Only pieces assigned to THIS crew. Never money.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  if (!(await isOrgFeatureOn(crew.orgId, 'equipment'))) return NextResponse.json({ error: 'Fleet is turned off for your company.', permanent: true }, { status: 404 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const day = crewTapDay(body, await loadOrgTimeZone(admin, crew.orgId))
  const link = { orgId: crew.orgId, subId: crew.subId, crewName: crew.crewName }
  const res = body?.action === 'all_good' ? await crewAllGood(admin, link, day, body.readings) : body?.action === 'problem' ? await crewReportProblem(admin, link, body, day) : { ok: false as const, status: 400, error: 'Unknown action' }
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json(res)
}
