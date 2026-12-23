import { loadOrgSalesTax } from '@/lib/sales-tax-server'
import { NextResponse } from 'next/server'

import { activeTrades, loadOrgTrades } from '@/lib/org-trades'
import { STARTER_TEMPLATES } from '@/lib/service-plan-starters'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { SERVICE_PLANS_NOT_READY, loadTemplates, saveTemplate } from '@/lib/service-plans-db'
import { planPhotosReady } from '@/lib/entity-photo'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

/**
 * GET — the company's plan templates (anyone who works plans sees them to sell from; prices only for those who may see
 * prices), plus what the owner's editor needs (starters, trades, crews, people). POST — a new template (admin or owner).
 */
export async function GET() {
  const ctx = await servicePlanRouteAuth('view')
  if (ctx instanceof Response) return ctx
  const { ready, templates } = await loadTemplates(ctx.admin, ctx.orgId, { activeOnly: !ctx.templates })
  const hidePrices = !ctx.access.prices && !ctx.templates
  const db = orgDb(ctx.admin, ctx.orgId)
  const [trades, subs, users, items] = ctx.templates
    ? await Promise.all([
        loadOrgTrades(ctx.admin, ctx.orgId),
        db.from('sub_contractors').select('id, company_name').eq('active', true).order('company_name'),
        db.from('users').select('id, full_name').eq('active', true).order('full_name'),
        // Names only (no prices): the package editor picks an included service from the price book or types one.
        db.from('pricebook_items').select('id, name').eq('active', true).order('name').limit(400),
      ])
    : [[], { data: [] }, { data: [] }, { data: [] }]
  return NextResponse.json({
    ready,
    canEdit: ctx.templates,
    /** False = the company switched sales tax off: no screen says "+ tax". */
    chargesTax: (await loadOrgSalesTax(ctx.admin, ctx.orgId))?.enabled !== false,
    // False only when the photo column is not there yet (the editors then hide the photo control).
    photos: ctx.templates ? await planPhotosReady(ctx.admin, ctx.orgId) : true,
    templates: hidePrices ? templates.map((t) => ({ ...t, pricing: { ...t.pricing, tiers: t.pricing.tiers.map((x) => ({ ...x, price: null })) } })) : templates,
    starters: ctx.templates ? STARTER_TEMPLATES : [],
    trades: activeTrades(trades).map((t) => ({ slug: t.slug, label: t.label })),
    crews: ((subs.data ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => ({ id: s.id, name: s.company_name ?? 'Crew' })),
    items: ((items.data ?? []) as Array<{ id: string; name: string | null }>).filter((i) => i.name).map((i) => ({ id: i.id, name: i.name as string })),
    people: ((users.data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => ({ id: u.id, name: u.full_name || 'Unnamed user' })),
  })
}

export async function POST(request: Request) {
  const ctx = await servicePlanRouteAuth('templates')
  if (ctx instanceof Response) return ctx
  const r = await saveTemplate(ctx.admin, ctx.orgId, ctx.userId, null, await request.json().catch(() => null))
  if (!r.ok) return NextResponse.json({ error: r.status === 503 ? SERVICE_PLANS_NOT_READY : r.error }, { status: r.status })
  return NextResponse.json({ template: r.template }, { status: 201 })
}
