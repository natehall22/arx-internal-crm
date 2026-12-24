import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { loadWeatherCompany } from '@/lib/weather-access'
import { outdoorTrades, parseLimits } from '@/lib/weather-work'

export const dynamic = 'force-dynamic'

/** Weather warning limits: company owners and admins only, for their own company. */
async function gate() {
  try {
    const { profile } = await requireAuthApi()
    if (!(profile.role === 'admin' || profile.role === 'owner' || isSuperAdmin(profile))) return NextResponse.json({ error: 'Only an owner or admin can change this.' }, { status: 403 })
    return profile
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}

export async function GET() {
  const profile = await gate()
  if (profile instanceof NextResponse) return profile
  try {
    const { limits, trades } = await loadWeatherCompany(createServiceClient(), profile.org_id)
    return NextResponse.json({ limits, trades: outdoorTrades(trades).map((t) => ({ slug: t.slug, label: t.label })) })
  } catch (e) {
    console.error('[weather-limits GET]', e)
    return NextResponse.json({ error: 'Couldn’t load' }, { status: 500 })
  }
}

/** PUT { rain, wind, cold, hours } — the whole set. */
export async function PUT(request: NextRequest) {
  const profile = await gate()
  if (profile instanceof NextResponse) return profile
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await request.json().catch(() => null)
  const admin = createServiceClient()
  try {
    const { trades } = await loadWeatherCompany(admin, profile.org_id)
    const parsed = parseLimits(body, trades)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { error } = await mergeOrgSettings(admin, profile.org_id, { weather: parsed.limits }, { path: [SCHEDULING_SETTINGS_KEY] })
    if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
    return NextResponse.json({ ok: true, limits: parsed.limits })
  } catch (e) {
    console.error('[weather-limits PUT]', e)
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }
}
