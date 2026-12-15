import { NextResponse } from 'next/server'

import { mayAddCustomer } from '@/lib/customer-file/may-start-deal'
import { createCustomerOnly } from '@/lib/customer-file/create-customer'
import { categoryAllowed, customerInScope, UNLIMITED_SCOPE } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { threadAuth } from '@/lib/threads/api'
import { isFieldRole } from '@/lib/threads/visibility'

export const dynamic = 'force-dynamic'

/**
 * POST { name, phone?, email?, address_text?, category? } — a customer and nothing else: no lead, no deal, no plan, no property
 * ("Save builder" on the New customer sheet; the builder's lots come next on their file). The one writer is `createCustomerOnly`
 * (`upsertCustomer` matching + `setCustomerCategory`), so a phone / email / name + address already on file, or the same builder name,
 * reuses that customer (`matchedExisting`). Allowed for the people who may start a deal (`mayAddCustomer`) with customers:edit.
 */
export async function POST(request: Request) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const perms = await resolveEffectivePermissionNames(ctx.admin, ctx.profile.id, ctx.profile)
  if (isFieldRole(ctx.viewer) || !mayAddCustomer(ctx.viewer, canEditCustomerRecordsFromPermissionNames(perms), ctx.profile.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await request.json().catch(() => null)
  // A person limited to some work categories adds only inside them (a customer outside would be "not found" to them right after).
  const category = body && typeof body === 'object' ? (body as { category?: unknown }).category : null
  const scope = ctx.viewer.categoryScope ?? UNLIMITED_SCOPE
  if (!categoryAllowed(scope, typeof category === 'string' ? category : null)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const r = await createCustomerOnly(ctx.admin, ctx.viewer.orgId, body)
  if (!r.ok) return NextResponse.json({ error: r.error, customerId: r.customerId ?? null }, { status: r.status })
  // A match that is outside a limited person's categories is never named to them.
  if (r.matchedExisting && scope.limited && !(await customerInScope(ctx.admin, ctx.viewer.orgId, scope, r.customerId))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  return NextResponse.json({ customerId: r.customerId, matchedExisting: r.matchedExisting }, { status: r.matchedExisting ? 200 : 201 })
}
