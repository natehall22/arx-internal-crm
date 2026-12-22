import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isPerfMetric, isPerfPeriod } from '@/lib/financial-performance'
import { createServiceClient } from '@/lib/supabase/service'
import { loadPerformancePick } from '@/lib/today-pulse-server'

export const dynamic = 'force-dynamic'

/** Financial performance for one period and measure (the card draws Month / Revenue sold with the page). lib/today-pulse-server.ts gates it. */
export async function GET(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const period = request.nextUrl.searchParams.get('period')
  const metric = request.nextUrl.searchParams.get('metric')
  if (!isPerfPeriod(period) || !isPerfMetric(metric)) return NextResponse.json({ error: 'Pick a period and a measure' }, { status: 400 })
  try {
    const view = await loadPerformancePick(createServiceClient(), profile as never, { period, metric })
    if (!view) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(view)
  } catch (e) {
    console.error('today performance pick failed', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
