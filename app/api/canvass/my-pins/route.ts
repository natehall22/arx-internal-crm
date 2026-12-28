import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Widest window the stats page asks for (this week from Sunday) plus a day of slack. */
const MAX_WINDOW_MS = 8 * 24 * 60 * 60 * 1000

/**
 * GET /api/canvass/my-pins?since=ISO — the signed-in person's OWN map pins (leads they own, with a map point) since a time,
 * disposition and time only, for /canvass/stats. Moved off the browser 2026-12-23 (the browser holds no database session, so
 * the page bounced everyone to sign-in).
 */
export async function GET(req: Request) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const featureOff = await orgFeatureOffResponse(profile.org_id, 'canvassing')
  if (featureOff) return featureOff
  const sinceRaw = new URL(req.url).searchParams.get('since') ?? ''
  const since = new Date(sinceRaw)
  if (!sinceRaw || Number.isNaN(since.getTime()) || Date.now() - since.getTime() > MAX_WINDOW_MS) {
    return NextResponse.json({ error: 'since must be a time within the last 8 days' }, { status: 400 })
  }
  try {
    const data = await fetchSupabaseAllPages<unknown>((from, to) =>
      orgDb(createServiceClient(), profile.org_id)
        .from('leads')
        .select('canvass_disposition, created_at')
        .eq('owner_user_id', profile.id)
        .gte('created_at', since.toISOString())
        .not('lat', 'is', null)
        .order('id')
        .range(from, to)
    )
    return NextResponse.json({ fullName: profile.full_name ?? null, pins: data })
  } catch (e) {
    console.error('GET /api/canvass/my-pins', e)
    return NextResponse.json({ error: 'Could not load your pins' }, { status: 500 })
  }
}
