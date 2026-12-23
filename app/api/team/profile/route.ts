import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { loadTeamProfile } from '@/lib/team-profile'

export const dynamic = 'force-dynamic'

/** One Team page card, opened. `id` is the card's `<kind>:<record id>`; anything this person's own list does not hold = 404. */
export async function GET(request: NextRequest) {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const profile = await loadTeamProfile(createServiceClient(), auth, request.nextUrl.searchParams.get('id') ?? '')
    if (!profile) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(profile, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    console.error('team profile failed', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
