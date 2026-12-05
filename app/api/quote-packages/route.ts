import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadOrgFeatures } from '@/lib/org-features'
import { packageQuotable, packageTileOf, type PackageTileData } from '@/lib/quotes/package-quote'
import { isPackageTemplate } from '@/lib/quotes/recurring'
import { loadTemplates } from '@/lib/service-plans-db'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'

export const dynamic = 'force-dynamic'

/**
 * GET — the membership packages THIS person may start a quote with, as cards (`PackageTileData`), for the New customer sheet and
 * the Customer File's "Quote a package". A reader only: the list is the builder's own offer filtered by `packageQuotable`, and the
 * person must pass `quoteHrefFor`'s rule (not barred from pricing / sales documents, not a setter or canvasser). Anyone else, and
 * any company without plans + online quote approval (or priced from a roof), gets an empty list, never an error.
 */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const none = NextResponse.json({ packages: [] as PackageTileData[] })
  const admin = createServiceClient()
  const features = await loadOrgFeatures(admin, profile.org_id)
  if (!features.servicePlans || !features.quoteApproval || features.squaresPricing) return none
  const viewer = await resolveThreadViewer(admin, profile)
  if (viewer.pricingBarred || viewer.setterLike) return none
  try {
    const { templates } = await loadTemplates(admin, profile.org_id, { activeOnly: true })
    const packages = templates.filter((t) => isPackageTemplate(t) && packageQuotable(t, features)).map(packageTileOf)
    return NextResponse.json({ packages })
  } catch (e) {
    console.error('[quote-packages] load failed', e)
    return NextResponse.json({ error: 'Packages could not load' }, { status: 500 })
  }
}
