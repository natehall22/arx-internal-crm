import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { loadPulseRange } from '@/lib/today-pulse-server'
import { isTodayRange } from '@/lib/today-ranges'

export const dynamic = 'force-dynamic'

/** Operations pulse for Week / Month / Quarter / Year (Today is drawn by the page). Owners and office only (lib/today-pulse-server.ts). */
export async function GET(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const range = request.nextUrl.searchParams.get('range')
  if (!isTodayRange(range) || range === 'today') return NextResponse.json({ error: 'Pick week, month, quarter or year' }, { status: 400 })
  try {
    const data = await loadPulseRange(createServiceClient(), profile as never, range)
    if (!data) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(data)
  } catch (e) {
    console.error('today pulse range failed', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
