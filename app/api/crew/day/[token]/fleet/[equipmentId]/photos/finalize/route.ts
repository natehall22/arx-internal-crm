import { NextResponse } from 'next/server'

import { crewLinkGone } from '@/lib/crew-link-gone'
import { activeCrewDay } from '@/lib/service-plans-access'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'

/** POST — the photo queue's last step. The problem row already names the picture's fixed path, so nothing more to record. */
export async function POST(_request: Request, { params }: { params: { token: string; equipmentId: string } }) {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, params.token)
  if (!crew) return NextResponse.json(await crewLinkGone(params.token), { status: 404 })
  return NextResponse.json({ photo: { id: null } })
}
