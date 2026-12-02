import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { proposalHiddenFrom } from '@/lib/category-scope'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { approvePrice, loadPriceStatus, mayPriceFreely, PRICE_CHECK_UNKNOWN, requestPriceApproval, sendPriceBack } from '@/lib/quote-pricing-db'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function caller(request: Request | null, id: string) {
  if (request && request.method !== 'GET' && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  const admin = createServiceClient()
  // Field roles (setters, canvassers, inside sales, field techs) never see quote prices.
  if (await resolveSalesDocAccessBarred(admin, auth.authUser.id, auth.profile)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  // An id that is not a UUID, another company's quote and one the person may not open are all the same answer.
  if (!UUID.test(id) || (await proposalHiddenFrom(admin, auth.profile, id))) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) } as const
  return { admin, actor: { ...auth.profile, id: auth.authUser.id }, orgId: auth.profile.org_id } as const
}

/** The approve sheet / builder banner: state, the whole-quote numbers, each price change with its reason, and the log. */
export async function GET(_request: Request, { params }: { params: { id: string } }): Promise<Response> {
  const c = await caller(null, params.id)
  if (c.error) return c.error
  let status: Awaited<ReturnType<typeof loadPriceStatus>>
  try {
    status = await loadPriceStatus(c.admin, c.orgId, params.id)
  } catch (e) {
    console.error('[price-approval] status unreadable', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: PRICE_CHECK_UNKNOWN }, { status: 503 })
  }
  if (!status) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ...status, mayApprove: await mayPriceFreely(c.admin, c.actor) })
}

/** POST { action: 'request' | 'approve' | 'send_back', note?, fingerprint? } — approve carries the fingerprint of the content the approver was looking at. */
export async function POST(request: Request, { params }: { params: { id: string } }): Promise<Response> {
  const c = await caller(request, params.id)
  if (c.error) return c.error
  const body = (await request.json().catch(() => ({}))) as { action?: string; note?: unknown; fingerprint?: unknown }
  let result: { ok: true } | { ok: false; status: number; error: string }
  if (body.action === 'request') result = await requestPriceApproval(c.admin, c.orgId, params.id, c.actor)
  else if (body.action === 'approve') result = await approvePrice(c.admin, c.orgId, params.id, c.actor, typeof body.fingerprint === 'string' ? body.fingerprint : null)
  else if (body.action === 'send_back') result = await sendPriceBack(c.admin, c.orgId, params.id, c.actor, typeof body.note === 'string' ? body.note : '')
  else return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  const status = await loadPriceStatus(c.admin, c.orgId, params.id).catch(() => null)
  return NextResponse.json({ ...result, status, mayApprove: await mayPriceFreely(c.admin, c.actor) })
}
