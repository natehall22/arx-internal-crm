import { NextResponse } from 'next/server'

import { clientIpFromRequest } from '@/lib/public-estimate-rate-limit'
import { takePortalAttempt } from '@/lib/portal/server'
import { loadApproval } from '@/lib/quotes/approve'
import { QUOTE_HOLD_WORDS, quoteOpenState } from '@/lib/quotes/customer-wording'
import { openCustomerQuote } from '@/lib/quotes/customer-quote'
import { customerPrice, fingerprintOf } from '@/lib/quotes/load'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * What the ticked options cost, for `/q/<token>` when the company shows no line prices (the page is given none to add up).
 * Body: { selectedIds }. Answers the total, discount, tax rows and the NAMES of any small-order charge — never a line or unit
 * price. Reads only; the approval re-prices on its own.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  try {
    const admin = createServiceClient()
    if (!(await takePortalAttempt(admin, `q-price:${clientIpFromRequest(request)}`, { limit: 120, windowSeconds: 600 }))) return NextResponse.json({ error: 'Too many tries. Please wait a few minutes.' }, { status: 429, headers: { 'Retry-After': '600' } })
    const opened = await openCustomerQuote(admin, params.token)
    if (!opened) return NextResponse.json({ error: 'This link is not active' }, { status: 404 })
    if (opened.hold) return NextResponse.json({ error: QUOTE_HOLD_WORDS[opened.hold] }, { status: 409 })
    // Only a quote still open for signing is priced: not an expired, closed or approved one.
    const { proposal } = opened.ctx
    if (quoteOpenState(proposal) !== 'open' || (await loadApproval(admin, opened.link.org_id, proposal.id))) return NextResponse.json({ error: 'This quote is no longer open.' }, { status: 409 })
    const raw = (await request.json().catch(() => null)) as { selectedIds?: unknown } | null
    const ids = Array.isArray(raw?.selectedIds) ? raw.selectedIds.filter((v): v is string => typeof v === 'string').slice(0, 200) : []
    return NextResponse.json({ price: customerPrice(opened.ctx, ids), fingerprint: fingerprintOf(opened.ctx) })
  } catch (e) {
    console.error('POST /api/q/[token]/price failed', e)
    return NextResponse.json({ error: 'We could not update the total.' }, { status: 500 })
  }
}
