import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { ROOF_MEASURE_LIDAR_V2 } from '@/lib/roof-measure-flags'
import { readRoofMeasureSettings, ROOF_MEASURE_SETTINGS_KEY } from '@/lib/roof-measure-lidar-version'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Owners (super admins) only, and only for a company with the roof measure tool on. */
async function owner() {
  let profile: { org_id: string }
  try {
    profile = (await requireAuthApi()).profile as { org_id: string }
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) as Response
  }
  if (!isSuperAdmin(profile as never)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 }) as Response
  const off = await orgFeatureOffResponse(profile.org_id, 'roofMeasure')
  if (off) return off as Response
  return { orgId: profile.org_id }
}

/** GET — { lidarV2, killSwitchOff } (killSwitchOff = the server's emergency switch has everyone on v1 whatever is saved). */
export async function GET() {
  const ctx = await owner()
  if (ctx instanceof Response) return ctx
  const { data, error } = await createServiceClient().from('orgs').select('settings').eq('id', ctx.orgId).maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  return NextResponse.json({ ...readRoofMeasureSettings((data as { settings?: unknown } | null)?.settings), killSwitchOff: !ROOF_MEASURE_LIDAR_V2 })
}

/** PATCH { lidarV2: boolean } — the company's Load roof version, saved per key at path ['roofMeasure']. */
export async function PATCH(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const ctx = await owner()
  if (ctx instanceof Response) return ctx
  const body = (await request.json().catch(() => null)) as { lidarV2?: unknown } | null
  if (typeof body?.lidarV2 !== 'boolean') return NextResponse.json({ error: 'Choose on or off' }, { status: 400 })
  const { error } = await mergeOrgSettings(createServiceClient(), ctx.orgId, { lidarV2: body.lidarV2 }, { path: [ROOF_MEASURE_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ ok: true, lidarV2: body.lidarV2 })
}
