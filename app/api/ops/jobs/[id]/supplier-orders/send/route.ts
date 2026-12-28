/**
 * POST — send ONE supplier's order (or cancellation). The only route that places an order:
 * nothing else (status change, cron, background job) may call sendOrderToSupplier.
 *   { vendorId, kind: 'order'|'cancellation', deliveryDate, deliveryAddress, note, previewToken, confirmResend, manual? }
 * `manual: true` = "I sent this to the supplier myself": recorded in the same log and roll-up, nothing is emailed.
 * `previewToken` must match what the server would preview right now, so a person always sends
 * exactly what they just looked at.
 */
import { jobHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { formatInTimeZone } from 'date-fns-tz'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { resolveJobMeasureContext } from '@/lib/exterior-measure-api'
import { recordSidingOrderReference } from '@/lib/siding-order-reference'
import { markMaterialsOrdered, unmarkMaterialsOrdered } from '@/lib/job-status-events'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { makeAuditedTransmit } from '@/lib/suppliers/abc/audited-transmit'
import { makeApiBeforeTransmit } from '@/lib/suppliers/abc/send-gate'
import {
  executeSupplierOrderSend,
  loadSupplierOrderContext,
  resolveSupplierOrderAccess,
  syncMaterialsMirror,
  supabaseSupplierOrderStore,
  contextLoadError,
} from '@/lib/supplier-orders'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  let auth
  try {
    const { authUser, profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const admin = createServiceClient()
    const access = await resolveSupplierOrderAccess(admin, authUser.id, profile)
    auth = { admin, authUser, profile, ...access }
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!auth.canSend) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const planOff = await orgFeatureOffResponse(auth.profile.org_id, 'jobCosts')
  if (planOff) return planOff

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null)
  const vendorId = str(body?.vendorId)
  if (!vendorId) return NextResponse.json({ error: 'vendorId is required' }, { status: 400 })

  try {
    const loaded = await loadSupplierOrderContext(auth.admin, auth.profile.org_id, params.id)
    if (!loaded.ok) {
      const e = contextLoadError(loaded.reason, 'Emailing orders is not switched on yet.')
      return NextResponse.json({ error: e.error }, { status: e.status })
    }
    const result = await executeSupplierOrderSend(
      loaded.ctx,
      {
        vendorId,
        requested: body?.kind === 'cancellation' ? 'cancellation' : 'order',
        deliveryDate: str(body?.deliveryDate),
        deliveryAddress: str(body?.deliveryAddress),
        note: str(body?.note),
        previewToken: str(body?.previewToken) ?? '',
        confirmResend: body?.confirmResend === true,
        manual: body?.manual === true,
      },
      {
        id: auth.authUser.id,
        name: auth.profile.full_name ?? null,
        email: auth.profile.email ?? null,
        canSend: auth.canSend,
      },
      {
        store: supabaseSupplierOrderStore(auth.admin),
        transmit: makeAuditedTransmit(auth.admin, { orgId: auth.profile.org_id, jobId: params.id, userId: auth.authUser.id }),
        beforeTransmit: makeApiBeforeTransmit(auth.admin, auth.profile),
        markMaterialsOrdered: ({ orgId, jobId }) =>
          markMaterialsOrdered(auth.admin, { orgId, jobId, source: 'one_tap' }),
        unmarkMaterialsOrdered: ({ orgId, jobId }) => unmarkMaterialsOrdered(auth.admin, { orgId, jobId }),
        recordOrderReference: async ({ orgId, jobId, poLabel, lines, sentAt, cancelled }) =>
          recordSidingOrderReference(auth.admin, {
            orgId,
            jobId,
            opportunityId: (await resolveJobMeasureContext(auth.admin, orgId, jobId).catch(() => null))?.opportunityId ?? null,
            lines,
            poLabel,
            cancelled,
            today: formatInTimeZone(new Date(sentAt), await loadOrgTimeZone(auth.admin, orgId), 'yyyy-MM-dd'),
          }),
      }
    )
    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, needsConfirm: result.needsConfirm ?? false, confirmMessage: result.confirmMessage ?? null },
        { status: result.status }
      )
    }
    // Keep the stored materials status (board, reports, Needs-you) in step with the supplier orders: partly / fully ordered.
    await syncMaterialsMirror(auth.admin, auth.profile.org_id, params.id).catch((e) => console.error('[supplier-orders/send] mirror failed', e))
    return NextResponse.json(result)
  } catch (error) {
    console.error('[supplier-orders/send] failed', error)
    return NextResponse.json({ error: 'Not sent. Try again or download and email it yourself.' }, { status: 500 })
  }
}
