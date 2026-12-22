import { NextResponse } from 'next/server'

import { crewLinkGone } from '@/lib/crew-link-gone'
import { crewHasPiece, registerProblemPhoto } from '@/lib/equipment-logs-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeCrewDay } from '@/lib/service-plans-access'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'

/**
 * POST { filename, photo_tag: <problem tap id> } — the crew photo queue's register step for a "Something's wrong" picture. Public; the
 * crew link authorizes, and only for a piece assigned to this crew. The path is fixed by the problem id (either can arrive first).
 */
export async function POST(request: Request, { params }: { params: { token: string; equipmentId: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  if (!(await isOrgFeatureOn(crew.orgId, 'equipment'))) return NextResponse.json({ error: 'Fleet is turned off for your company.' }, { status: 404 })
  if (!(await crewHasPiece(admin, { orgId: crew.orgId, subId: crew.subId, crewName: crew.crewName }, params.equipmentId))) return NextResponse.json({ error: 'That isn’t assigned to your crew any more.' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { photo_tag?: unknown } | null
  const res = await registerProblemPhoto(admin, crew.orgId, params.equipmentId, body?.photo_tag, { crewSubId: crew.subId, userId: null })
  return 'ok' in res ? NextResponse.json({ error: res.error }, { status: res.status }) : NextResponse.json(res)
}
