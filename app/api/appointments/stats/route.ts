import { NextResponse } from 'next/server'

import { appointmentVisibility } from '@/lib/appointments-scope'
import { APPT_LIST_CAP, computeApptStats, needsFeedback, type ApptRow } from '@/lib/appointment-tiles'
import { requireAuthApi } from '@/lib/auth'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { createServiceClient } from '@/lib/supabase/service'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { tickerWindows } from '@/lib/ticker-windows'

export const dynamic = 'force-dynamic'

/** Counts behind the Appointments ticker. Same visibility as the list (lib/appointments-scope.ts). */
export async function GET() {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const { authUser, profile } = ctx
    const admin = createServiceClient()
    const orgId = profile.org_id
    const windows = tickerWindows(await loadOrgTimeZone(admin, orgId))
    const vis = await appointmentVisibility(admin, authUser.id, profile as never)
    type Row = ApptRow & { id: string; lead_id: string | null }
    const cols = 'id, lead_id, status, scheduled_for, appointment_type'
    const read = (build: (q: any) => any) =>
      fetchSupabaseAllPages<Row>(async (from, to) =>
        vis.apply(build(admin.from('scheduled_appointments').select(cols).eq('org_id', orgId)).order('scheduled_for').order('id').range(from, to)) as never
      )
    const [inWeeks, pastScheduled] = await Promise.all([
      read((q) => q.gte('scheduled_for', windows.prevWeekStart).lt('scheduled_for', windows.weekEnd)),
      read((q) => q.eq('status', 'scheduled').lt('scheduled_for', new Date().toISOString())).catch(() => null),
    ])
    const [weekRows, pastRows] = await Promise.all([vis.scopeRows(inWeeks), pastScheduled ? vis.scopeRows(pastScheduled) : Promise.resolve(null)])
    const now = Date.now()
    // The list holds at most APPT_LIST_CAP of these (newest first), so the tile says "100+" past that instead of a number the list cannot show.
    const feedbackAll = pastRows ? pastRows.filter((a) => needsFeedback(a, now)).length : null
    const feedback = feedbackAll === null ? null : { count: Math.min(feedbackAll, APPT_LIST_CAP), capped: feedbackAll > APPT_LIST_CAP }
    return NextResponse.json({ stats: computeApptStats(weekRows, windows, feedback), windows })
  } catch (error) {
    console.error('Appointments stats error:', error)
    return NextResponse.json({ error: 'Failed to load appointment numbers' }, { status: 500 })
  }
}
