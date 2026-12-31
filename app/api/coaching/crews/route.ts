import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crewCoachingAccess } from '@/lib/crew-coaching-access'
import { loadCrewCoaching } from '@/lib/crew-coaching-db'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Team Coaching → Crews. The server decides whose crews (lib/crew-coaching-access.ts). Read-only; no dollars. */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const planOff = await orgFeatureOffResponse(profile.org_id as string, 'fullReports')
    if (planOff) return planOff
    const admin = createServiceClient()
    const access = await crewCoachingAccess(admin, profile)
    if (!access) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(await loadCrewCoaching(admin, profile.org_id as string, access))
  } catch (e) {
    console.error('[coaching crews]', e)
    return NextResponse.json({ error: 'The crews could not be loaded. Try again.' }, { status: 500 })
  }
}
