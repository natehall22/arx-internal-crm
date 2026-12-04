import { recordHiddenFrom, servicePlanInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { changePackage } from '@/lib/service-package-change'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { redactPlanPrices } from '@/lib/service-plans'

export const dynamic = 'force-dynamic'

/**
 * POST — change a sold membership package to another one: `{ templateId, effectiveMonth?: 'YYYY-MM', preview?: true, expectedUpdatedAt? }`.
 * The plan edit gate (jobs:edit), like every other plan edit. One locked save through `updateServicePlan`; the term end date does not
 * move, months before the effective month keep the old price, visits before it are untouched. `preview: true` writes nothing.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const ctx = await servicePlanRouteAuth('edit')
  if (ctx instanceof Response) return ctx
  if (await recordHiddenFrom(ctx.admin, ctx.profile, params.id, servicePlanInScope)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || typeof body.templateId !== 'string' || !body.templateId) return NextResponse.json({ error: 'Pick the package to change to' }, { status: 400 })
  const result = await changePackage(ctx.admin, ctx.orgId, ctx.userId, params.id, {
    templateId: body.templateId,
    effectiveMonth: typeof body.effectiveMonth === 'string' ? body.effectiveMonth : null,
    preview: body.preview === true,
    expectedUpdatedAt: typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : null,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  if ('preview' in result) {
    const prices = ctx.access.prices
    return NextResponse.json({ ...result, oldPrice: prices ? result.oldPrice : null, newPrice: prices ? result.newPrice : null })
  }
  return NextResponse.json({ plan: redactPlanPrices(result.plan, ctx.access.prices), effect: result.effect, ...(result.warning ? { warning: result.warning } : {}) })
}
