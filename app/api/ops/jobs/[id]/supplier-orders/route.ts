/**
 * GET   — the job's supplier orders: one card per supplier, what's not on any PO and why,
 *         "N of M suppliers ordered", warnings. Read-only.
 * PATCH — where a TRADE's materials come from on this job: { trade, material_source, vendor_id }; or where ONE line comes
 *         from: { item_key, material_source, vendor_id } (setOrderLineSupplier). Changes what the next preview shows; never sends.
 */
import { jobHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isMaterialSource, lineHasOwnSupplier } from '@/lib/material-sourcing'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { buildSupplierOrdersView, contextLoadError, PRICEBOOK_UNAVAILABLE_MESSAGE, loadSupplierOrderContext, materialsStateForContext, resolveSupplierOrderAccess, setOrderLineSupplier, sourcingFor, vendorHasLiveOrder } from '@/lib/supplier-orders'
import { loadOrgTimeZone } from '@/lib/org-time-zone'

export const dynamic = 'force-dynamic'

async function authorize() {
  try {
    const { authUser, profile } = await requireAuthApi()
    const admin = createServiceClient()
    const access = await resolveSupplierOrderAccess(admin, authUser.id, profile)
    return { admin, authUser, profile, ...access }
  } catch {
    return null
  }
}

export async function GET(_request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await authorize()
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (await jobHiddenFrom(auth.admin, auth.profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  if (!auth.canView) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const planOff = await orgFeatureOffResponse(auth.profile.org_id, 'jobCosts')
  if (planOff) return planOff

  try {
    const loaded = await loadSupplierOrderContext(auth.admin, auth.profile.org_id, params.id)
    if (!loaded.ok && loaded.reason === 'not_found') return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    if (!loaded.ok) {
      return NextResponse.json({ setupMissing: true, message: 'Emailing orders is not switched on yet (database update pending).' })
    }
    const { data: stored } = await auth.admin.from('production_jobs').select('materials_status').eq('id', params.id).eq('org_id', auth.profile.org_id).maybeSingle()
    return NextResponse.json({
      ...buildSupplierOrdersView(loaded.ctx, new Date(), await loadOrgTimeZone(auth.admin, auth.profile.org_id)),
      // The ONE materials answer (derived from the supplier orders; the stored status is only the fallback).
      materialsState: materialsStateForContext(loaded.ctx, (stored as { materials_status: string | null } | null)?.materials_status ?? null),
      canSend: auth.canSend,
    })
  } catch (error) {
    console.error('[supplier-orders] GET failed', error)
    return NextResponse.json({ error: 'Could not load supplier orders' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await authorize()
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (await jobHiddenFrom(auth.admin, auth.profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  if (!auth.canSend) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const planOff = await orgFeatureOffResponse(auth.profile.org_id, 'jobCosts')
  if (planOff) return planOff

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (typeof body?.item_key === 'string') return patchLine(auth, params.id, body)
  const trade = typeof body?.trade === 'string' ? body.trade.trim().toLowerCase() : ''
  if (!trade || trade.length > 40) return NextResponse.json({ error: 'trade is required' }, { status: 400 })
  const source = body?.material_source == null || body.material_source === '' ? null : body.material_source
  if (source !== null && !isMaterialSource(source)) return NextResponse.json({ error: 'Unknown material source' }, { status: 400 })
  const vendorId = typeof body?.vendor_id === 'string' && body.vendor_id ? body.vendor_id : null

  const admin = auth.admin
  const orgId = auth.profile.org_id
  const { data: job } = await admin.from('production_jobs').select('id').eq('id', params.id).eq('org_id', orgId).maybeSingle()
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  if (vendorId) {
    const { data: vendor } = await admin.from('vendors').select('id, active, vendor_type').eq('id', vendorId).eq('org_id', orgId).is('deleted_at', null).maybeSingle()
    const v = vendor as { active?: boolean | null; vendor_type?: string | null } | null
    if (!v || v.active === false || v.vendor_type === 'sub') return NextResponse.json({ error: 'Supplier not found' }, { status: 400 })
  }

  // Where this trade is bought now, and where it would go: a supplier that may already hold an order is a
  // cancellation flow, never a switch (same rule that hides the dropdown).
  const loaded = await loadSupplierOrderContext(admin, orgId, params.id)
  // Without the price book the job's lines are not known for sure: refuse rather than switch blind.
  if (loaded.ok && loaded.ctx.pricebookUnavailable) return NextResponse.json({ error: PRICEBOOK_UNAVAILABLE_MESSAGE }, { status: 503 })
  if (loaded.ok) {
    const nameOf = (id: string) => loaded.ctx.suppliers.find((s) => s.id === id)?.name ?? 'the supplier'
    const current = Array.from(new Set(sourcingFor(loaded.ctx).lines.filter((l) => l.trade === trade && l.vendorId && !lineHasOwnSupplier(l)).map((l) => l.vendorId as string)))
    const blocked = [...current, ...(vendorId ? [vendorId] : [])].find((id) => vendorHasLiveOrder(loaded.ctx, id))
    if (blocked) return NextResponse.json({ error: `This order already went to ${nameOf(blocked)} — cancel it first` }, { status: 409 })
  }

  if (source === null && vendorId === null) {
    const { error } = await admin.from('job_trade_material_sources').delete().eq('org_id', orgId).eq('job_id', params.id).eq('trade', trade)
    if (error) return NextResponse.json({ error: 'Could not save. Try again.' }, { status: 500 })
    return NextResponse.json({ ok: true })
  }
  const { error } = await admin.from('job_trade_material_sources').upsert(
    {
      org_id: orgId,
      job_id: params.id,
      trade,
      material_source: source,
      vendor_id: source === null || source === 'supplier' ? vendorId : null,
      updated_by: auth.authUser.id,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'job_id,trade' }
  )
  if (error) return NextResponse.json({ error: 'Could not save. Try again.' }, { status: 500 })
  return NextResponse.json({ ok: true })
}

/** One line's supplier or source (the per-line picker). Same gate as the trade switch: canSend, job visible, company's own supplier. */
async function patchLine(auth: NonNullable<Awaited<ReturnType<typeof authorize>>>, jobId: string, body: Record<string, unknown>) {
  const itemKey = String(body.item_key).trim()
  if (!itemKey || itemKey.length > 200) return NextResponse.json({ error: 'item_key is required' }, { status: 400 })
  const source = body.material_source == null || body.material_source === '' ? null : body.material_source
  if (source !== null && !isMaterialSource(source)) return NextResponse.json({ error: 'Unknown material source' }, { status: 400 })
  const vendorId = typeof body.vendor_id === 'string' && body.vendor_id ? body.vendor_id : null
  const loaded = await loadSupplierOrderContext(auth.admin, auth.profile.org_id, jobId)
  if (!loaded.ok) {
    const e = contextLoadError(loaded.reason, 'Emailing orders is not switched on yet (database update pending).')
    return NextResponse.json({ error: e.error }, { status: e.status })
  }
  const saved = await setOrderLineSupplier(auth.admin, { ctx: loaded.ctx, itemKey, source, vendorId, userId: auth.authUser.id })
  if (!saved.ok) return NextResponse.json({ error: saved.message }, { status: saved.status })
  return NextResponse.json({ ok: true })
}
