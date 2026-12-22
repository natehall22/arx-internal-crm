import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { parseCrewDayHours } from '@/lib/crew-day'
import { loadCrewDayHours } from '@/lib/crew-day-db'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { SCHEDULING_SETTINGS_KEY } from '@/lib/schedule-nightly'
import { SUBS_ADMIN_ROLES } from '@/lib/subs-access'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Everyone who sees Crews & subcontractors reads it; only owners change it. */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!(SUBS_ADMIN_ROLES as readonly string[]).includes(profile.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  return NextResponse.json({ hours: await loadCrewDayHours(createServiceClient(), profile.org_id), canChange: isSuperAdmin(profile) })
}

/** PUT { hours } — owners. */
export async function PUT(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change this.' }, { status: 403 })
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const hours = parseCrewDayHours(((await request.json().catch(() => null)) as { hours?: unknown } | null)?.hours)
  if (hours === null) return NextResponse.json({ error: 'Enter hours from 1 to 24' }, { status: 400 })
  const { error } = await mergeOrgSettings(createServiceClient(), profile.org_id, { crewDayHours: hours }, { path: [SCHEDULING_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true, hours })
}
