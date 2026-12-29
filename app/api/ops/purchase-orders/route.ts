/**
 * Purchase orders on a job or a service visit.
 *   GET  ?jobId=… | ?workOrderId=…  — this job's POs (roofing material orders included, read-only here) + the vendor list
 *   POST { jobId | workOrderId, id?, vendorId, lines[], date, dateKind, address, note, title } — save a DRAFT (one PO per vendor
 *        per job: the same vendor edits that PO). Sends nothing; sending is POST /api/ops/purchase-orders/[id]/send.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'

import { recordScopeOf, refInScope, seesEveryRecord } from '@/lib/category-scope'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { isUuid, parsePoDraft } from '@/lib/purchase-orders'
import { listPurchaseOrders, loadPoTarget, loadVendorDirectory, savePoDraft, isPurchaseOrdersNotReady } from '@/lib/purchase-orders-db'
import { authorizePo } from '@/lib/purchase-orders-route'
import { billCodes, tradeBillsReady } from '@/lib/trade-bills-ready'
import { loadFlaggedSoldLines } from '@/lib/job-materials-need'

export const dynamic = 'force-dynamic'

type GateProfileLike = Parameters<typeof recordScopeOf>[0] & object

function scopeOf(src: { get(k: string): unknown }): { jobId: string } | { workOrderId: string } | null {
  const jobId = src.get('jobId')
  const workOrderId = src.get('workOrderId')
  if (isUuid(jobId)) return { jobId }
  if (isUuid(workOrderId)) return { workOrderId }
  return null
}

/** A person limited to some work categories reaches only the orders of a job / visit inside them (no limit: no query). */
async function refHidden(ctx: { admin: SupabaseClient; orgId: string; profile: GateProfileLike }, scope: { jobId: string } | { workOrderId: string }): Promise<boolean> {
  const limit = recordScopeOf(ctx.profile)
  if (seesEveryRecord(limit)) return false
  try {
    return !(await refInScope(ctx.admin, ctx.orgId, limit, 'jobId' in scope ? { jobId: scope.jobId } : { workOrderId: scope.workOrderId }))
  } catch (e) {
    console.error('[purchase-orders] scope failed closed', e)
    return true
  }
}

export async function GET(request: NextRequest) {
  const a = await authorizePo('canView')
  if ('error' in a) return a.error
  const { admin, orgId, access } = a.ctx
  const scope = scopeOf(request.nextUrl.searchParams)
  if (!scope) return NextResponse.json({ error: 'jobId or workOrderId is required' }, { status: 400 })
  if (await refHidden(a.ctx, scope)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const target = await loadPoTarget(admin, orgId, scope)
    if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const [orders, vendors] = await Promise.all([
      listPurchaseOrders(admin, orgId, scope, { showMoney: access.canSeeMoney }),
      access.canEdit ? loadVendorDirectory(admin, orgId) : Promise.resolve([]),
    ])
    // A lawn job: the sold lines on "Needs ordering" items, to start an order from (nothing for roofing / a visit).
    const suggestedLines = 'jobId' in scope && access.canEdit && !target.cancelled ? await loadFlaggedSoldLines(admin, orgId, scope.jobId, { withCost: access.canSeePricebookCost }).catch(() => []) : []
    // Trade bills on: a new bill can have a due date. With Project tools too: the company's cost codes, so an order and its bill carry the budget's own code.
    const tradeBills = 'jobId' in scope && (access.canEdit || access.canBill) && (await tradeBillsReady(admin, orgId))
    const costCodes = tradeBills ? await billCodes(admin, orgId) : []
    return NextResponse.json({
      ...(tradeBills ? { tradeBills } : {}),
      ...(costCodes.length ? { costCodes } : {}),
      orders,
      vendors,
      suggestedLines,
      canEdit: access.canEdit,
      canBill: access.canBill,
      showMoney: access.canSeeMoney,
      target: { reference: target.reference, address: target.address, scheduledDate: target.scheduledDate, cancelled: target.cancelled, jobId: target.jobId, workOrderId: target.workOrderId },
    })
  } catch (error) {
    console.error('[purchase-orders GET]', error)
    return NextResponse.json({ error: isPurchaseOrdersNotReady(error as never) ? 'Purchase orders are not switched on yet.' : 'Could not load orders.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const a = await authorizePo('canEdit')
  if ('error' in a) return a.error
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { admin, orgId, authUser } = a.ctx
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const scope = scopeOf({ get: (k) => body?.[k] })
  if (!scope) return NextResponse.json({ error: 'jobId or workOrderId is required' }, { status: 400 })
  if (await refHidden(a.ctx, scope)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = parsePoDraft(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const target = await loadPoTarget(admin, orgId, scope)
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const existingId = isUuid(body?.id) ? (body?.id as string) : null
  const result = await savePoDraft(admin, target, authUser.id, parsed.value, existingId)
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status })
  return NextResponse.json({ id: result.id, created: result.created })
}
