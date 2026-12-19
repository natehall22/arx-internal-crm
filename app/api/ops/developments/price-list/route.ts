import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { canSetDevelopmentPriceList } from '@/lib/price-list-access'
import { setDevelopmentPriceList } from '@/lib/price-list-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * PUT { customerId, development, pricebookId | null } — the price list a builder's lots in one development price from (null = the
 * builder's own list). Owners and admins only (`canSetDevelopmentPriceList`); the writer checks the builder has lots there and the
 * list is this company's own (setDevelopmentPriceList).
 */
export async function PUT(req: NextRequest) {
  if (crossSiteWrite(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (categoryScopeOf(profile).limited) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!canSetDevelopmentPriceList(profile as never)) return NextResponse.json({ error: 'Only owners and admins can set a development’s price list' }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof b.customerId !== 'string' || typeof b.development !== 'string' || !(b.pricebookId === null || typeof b.pricebookId === 'string')) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const r = await setDevelopmentPriceList(createServiceClient(), profile.org_id, authUser.id, { customerId: b.customerId, development: b.development, pricebookId: b.pricebookId ? (b.pricebookId as string) : null })
  return r.ok ? NextResponse.json({ pricebookId: r.pricebookId }) : NextResponse.json({ error: r.error }, { status: r.status })
}
