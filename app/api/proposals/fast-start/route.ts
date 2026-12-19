import { NextResponse } from 'next/server'

import { crossSiteWrite } from '@/lib/online-payments/access'
import { fastStartQuote, fastStartRefusal, readFastStartInput } from '@/lib/fast-start'
import { resolveQuotePriceList } from '@/lib/price-list-server'
import { orgDb } from '@/lib/supabase/org-db'
import { threadAuth } from '@/lib/threads/api'

export const dynamic = 'force-dynamic'

/** GET — may this person use Fast start / Scratch pad here (the builder's quote gate + the company switch)? Drives the buttons. */
export async function GET() {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const refused = await fastStartRefusal(ctx.admin, ctx.profile as never, ctx.viewer)
  return NextResponse.json({ enabled: !refused })
}

/**
 * POST { kind: 'existing', customerId, propertyId? } | { kind: 'new', name, address, phone?, email? }
 * → { opportunityId, customer, priceListId } — a deal to open the proposal builder on (lib/fast-start.ts; no quote is written here).
 * `priceListId` is the list a quote for this customer is priced from (the builder's own rule); Scratch pad moves its lines to it.
 */
export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const input = readFastStartInput(await request.json().catch(() => null))
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  const r = await fastStartQuote(ctx.admin, { profile: ctx.profile as never, viewer: ctx.viewer }, input)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  // What the builder fills in when Scratch pad saves (the deal's own address, the customer's contact).
  const db = orgDb(ctx.admin, ctx.profile.org_id)
  const [{ data: c }, { data: o }, list] = await Promise.all([
    db.from('customers').select('name, phone, email, address_text').eq('id', r.customerId).maybeSingle(),
    db.from('opportunities').select('address_text').eq('id', r.opportunityId).maybeSingle(),
    // The deal's lot (when one was picked): its development list wins over the customer's.
    resolveQuotePriceList(ctx.admin, ctx.profile.org_id, { customerId: r.customerId, propertyId: input.kind === 'existing' ? input.propertyId : null }).catch(() => null),
  ])
  const cust = (c ?? {}) as { name?: string | null; phone?: string | null; email?: string | null; address_text?: string | null }
  return NextResponse.json({
    opportunityId: r.opportunityId,
    reused: r.reused,
    matchedExisting: r.matchedExisting,
    // undefined = could not be read: the builder then opens the deal to check prices instead of saving blind.
    priceListId: list ? list.id ?? null : undefined,
    customer: { name: cust.name ?? '', phone: cust.phone ?? '', email: cust.email ?? '', address: (o as { address_text?: string | null } | null)?.address_text ?? cust.address_text ?? '' },
  }, { status: r.reused ? 200 : 201 })
}
