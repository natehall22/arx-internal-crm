import { NextResponse } from 'next/server'

import { loadGutterSettings, saveGutterSettings } from '@/lib/area-measure-db'
import { requireAuthApi } from '@/lib/auth'
import { DOWNSPOUT_SPACING, type GutterSettings } from '@/lib/gutter-measure'
import { loadGutterItems } from '@/lib/gutter-measure-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { isSuperAdmin } from '@/lib/super-admin'

export const dynamic = 'force-dynamic'

/** PATCH (owners): { priceItemId?: string | null, downspoutSpacingFt?: number }. The item must be this company's, priced by the foot. */
export async function PATCH(request: Request): Promise<NextResponse> {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let orgId: string
  let owner: boolean
  try {
    const { profile } = await requireAuthApi()
    orgId = profile.org_id
    owner = isSuperAdmin(profile as never)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!(await isOrgFeatureOn(orgId, 'gutterMeasure'))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!owner) return NextResponse.json({ error: 'Only owners can change these' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const admin = createServiceClient()
  const set: Partial<GutterSettings> = {}
  if (body && 'priceItemId' in body) {
    const id = body.priceItemId
    if (id !== null && !(typeof id === 'string' && (await loadGutterItems(admin, orgId)).some((i) => i.id === id))) {
      return NextResponse.json({ error: 'Pick an item from your price list that is priced by the foot' }, { status: 400 })
    }
    set.priceItemId = id
  }
  if (body && 'downspoutSpacingFt' in body) {
    const n = body.downspoutSpacingFt
    if (typeof n !== 'number' || !Number.isFinite(n) || n < DOWNSPOUT_SPACING.min || n > DOWNSPOUT_SPACING.max) {
      return NextResponse.json({ error: `Feet per downspout must be from ${DOWNSPOUT_SPACING.min} to ${DOWNSPOUT_SPACING.max}` }, { status: 400 })
    }
    set.downspoutSpacingFt = n
  }
  if (Object.keys(set).length === 0) return NextResponse.json({ error: 'Nothing to save' }, { status: 400 })
  const { error } = await saveGutterSettings(admin, orgId, set)
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ settings: await loadGutterSettings(admin, orgId) })
}
