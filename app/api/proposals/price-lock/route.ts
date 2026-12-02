import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadQuotePricing, mayPriceFreely, PRICE_CHECK_UNKNOWN, priceLockReady } from '@/lib/quote-pricing-db'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** What the builder needs to know about the price lock for the signed-in person: on or off, the band, may they price freely. */
export async function GET() {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  if (await resolveSalesDocAccessBarred(admin, auth.authUser.id, auth.profile)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let settings: Awaited<ReturnType<typeof loadQuotePricing>>
  try {
    settings = await loadQuotePricing(admin, auth.profile.org_id)
  } catch {
    return NextResponse.json({ error: PRICE_CHECK_UNKNOWN }, { status: 503 })
  }
  if (!settings.lockPrices || !(await priceLockReady(admin, auth.profile.org_id))) return NextResponse.json({ on: false, bandPercent: 0, free: false })
  return NextResponse.json({ on: true, bandPercent: settings.repBandPercent, free: await mayPriceFreely(admin, { ...auth.profile, id: auth.authUser.id }) })
}
