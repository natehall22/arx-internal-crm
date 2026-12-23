/**
 * GET /api/calendar/team-lanes?date=ISO&regionId=&teamId=&memberId= — the calendar's Team view for one day (`loadTeamLanes`).
 * Same shape as GET /api/calendar/data: the person's own token on the server (row-level security unchanged), the calendar level
 * derived here from their profile, nothing for people without team calendar access, no token to page JavaScript.
 */
import { NextRequest, NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { loadCalendarProfile } from '@/lib/calendar-profile'
import { loadTeamLanes } from '@/lib/calendar-team-lanes'
import { deriveCalendarAccess } from '@/lib/permissions'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createRequestScopedClient, getRequestAccessToken } from '@/lib/supabase/request-client'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const idParam = (v: string | null) => (v && UUID_RE.test(v) ? v : '')

export async function GET(req: NextRequest) {
  let authUserId: string
  try {
    const ctx = await requireAuthApi()
    if (ctx.support) return NextResponse.json({ error: 'Not available in support access' }, { status: 403 })
    authUserId = ctx.authUser.id
  } catch (err) {
    if (err instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const token = getRequestAccessToken()
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const sp = req.nextUrl.searchParams
  const date = new Date(sp.get('date') || '')
  if (Number.isNaN(date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 })

  try {
    const loaded = await loadCalendarProfile(createServiceClient(), authUserId)
    if ('error' in loaded) return NextResponse.json({ error: loaded.error }, { status: 404 })
    const profile = loaded.profile
    const calendarAccess = deriveCalendarAccess(profile)
    if (calendarAccess === 'none') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const result = await loadTeamLanes(createRequestScopedClient(token), profile, calendarAccess, {
      date,
      regionId: idParam(sp.get('regionId')),
      teamId: idParam(sp.get('teamId')),
      memberId: idParam(sp.get('memberId')),
    })
    return NextResponse.json(result)
  } catch (err) {
    console.error('GET /api/calendar/team-lanes error:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
