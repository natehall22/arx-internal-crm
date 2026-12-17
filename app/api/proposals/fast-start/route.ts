import { NextResponse } from 'next/server'

import { crossSiteWrite } from '@/lib/online-payments/access'
import { fastStartQuote, fastStartRefusal, readFastStartInput } from '@/lib/fast-start'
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
 * POST { kind: 'existing', customerId, propertyId?, startKey } | { kind: 'new', name, address, phone?, email?, startKey }
 * → { opportunityId, customer } — a deal to open the proposal builder on (lib/fast-start.ts; no quote is written here).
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
  const [{ data: c }, { data: o }] = await Promise.all([
    db.from('customers').select('name, phone, email, address_text').eq('id', r.customerId).maybeSingle(),
    db.from('opportunities').select('address_text').eq('id', r.opportunityId).maybeSingle(),
  ])
  const cust = (c ?? {}) as { name?: string | null; phone?: string | null; email?: string | null; address_text?: string | null }
  return NextResponse.json({
    opportunityId: r.opportunityId,
    reused: r.reused,
    matchedExisting: r.matchedExisting,
    customer: { name: cust.name ?? '', phone: cust.phone ?? '', email: cust.email ?? '', address: (o as { address_text?: string | null } | null)?.address_text ?? cust.address_text ?? '' },
  }, { status: r.reused ? 200 : 201 })
}
