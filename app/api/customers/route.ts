import { NextResponse } from 'next/server'

import { createCustomerOnly } from '@/lib/customer-file/create-customer'
import { threadAuth } from '@/lib/threads/api'

export const dynamic = 'force-dynamic'

/**
 * POST { name, phone?, email?, address_text?, category? } — a customer and nothing else: no lead, no deal, no plan, no property
 * ("Save builder" on the New customer sheet; the builder's lots come next on their file). Everything (who may, what a match is,
 * what this person may see, the write) is `createCustomerOnly`, the same door the AI connector's create_customer uses.
 * A refusal, a hidden match and a category outside the person's limit all answer the same plain 403.
 */
export async function POST(request: Request) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const body = await request.json().catch(() => null)
  const r = await createCustomerOnly(ctx.admin, { orgId: ctx.viewer.orgId, userId: ctx.profile.id, profile: ctx.profile as never, viewer: ctx.viewer }, body, { viewerMustOpen: true })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ customerId: r.customerId, name: r.name, matchedExisting: r.matchedExisting }, { status: r.matchedExisting ? 200 : 201 })
}
