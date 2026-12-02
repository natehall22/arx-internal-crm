import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { parseQuotePricingPatch, QUOTE_PRICING_SETTINGS_KEY } from '@/lib/quote-pricing'
import { loadQuotePricing, logQuotePricingChange, PRICE_CHECK_UNKNOWN, priceLockReady } from '@/lib/quote-pricing-db'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

async function owner(request: Request | null) {
  if (request && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let profile
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
    profile = auth.profile
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  if (!isSuperAdmin(profile as never)) return { error: NextResponse.json({ error: 'Only owners can change price rules' }, { status: 403 }) } as const
  return { admin: createServiceClient(), orgId: profile.org_id, userId: (auth.authUser as { id: string }).id } as const
}

/** Settings → Quotes → Price lock (owners): reps quote at the price book price or inside a band; beyond it an owner approves. */
export async function GET() {
  const o = await owner(null)
  if (o.error) return o.error
  try {
    return NextResponse.json({ settings: await loadQuotePricing(o.admin, o.orgId), ready: await priceLockReady(o.admin, o.orgId) })
  } catch {
    return NextResponse.json({ error: PRICE_CHECK_UNKNOWN }, { status: 503 })
  }
}

export async function PATCH(request: Request) {
  const o = await owner(request)
  if (o.error) return o.error
  const parsed = parseQuotePricingPatch(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  // The lock can't hold without the database columns: never turn it on (or tune it) until they are there.
  if (!(await priceLockReady(o.admin, o.orgId))) return NextResponse.json({ error: 'Price lock needs a database update first (migration 202612030020). Nothing was saved.', code: 'price_lock_not_ready' }, { status: 409 })
  let before
  try {
    before = await loadQuotePricing(o.admin, o.orgId)
  } catch {
    return NextResponse.json({ error: PRICE_CHECK_UNKNOWN }, { status: 503 })
  }
  const { error } = await mergeOrgSettings(o.admin, o.orgId, { ...parsed.set }, { path: [QUOTE_PRICING_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  // Who changed the price rules, and when (the log is only ever added to).
  await logQuotePricingChange(o.admin, o.orgId, { id: o.userId }, before, parsed.set)
  return NextResponse.json({ settings: await loadQuotePricing(o.admin, o.orgId), ready: true })
}
