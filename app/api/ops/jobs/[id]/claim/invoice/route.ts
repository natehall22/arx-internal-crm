import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createStageInvoice } from '@/lib/insurance-claims/db'
import { dollarsToCents, isClaimInvoiceKind } from '@/lib/insurance-claims/rules'

export const dynamic = 'force-dynamic'

/** One tap on the claim card: the ACV / deductible / supplement / final invoice, as a normal DRAFT job invoice (billing of the contract). */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (crossSiteWrite(req)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { profile } = ctx
  const admin = createServiceClient()
  const off = await orgFeatureOffResponse(profile.org_id, 'insurance')
  if (off) return off
  if (await jobHiddenFrom(admin, profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  if (!(await callerCanAccessJobBilling(admin, profile))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const access = await resolveOpsAccess(admin, ctx.authUser.id, profile)
  if (!access.canEditJobs && !access.canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = (await req.json().catch(() => null)) as { kind?: unknown; amount?: unknown; confirmOver?: unknown } | null
  if (!body || !isClaimInvoiceKind(body.kind)) return NextResponse.json({ error: 'Pick which invoice to make' }, { status: 400 })
  let amountCents: number | null = null
  if (body.amount !== undefined && body.amount !== null && body.amount !== '') {
    amountCents = dollarsToCents(body.amount)
    if (amountCents === null || amountCents <= 0) return NextResponse.json({ error: 'Use a dollar amount above zero' }, { status: 400 })
  }
  const res = await createStageInvoice(admin, profile.org_id, profile.id, params.id, body.kind, amountCents, { confirmOver: body.confirmOver === true })
  if (!res.ok) return NextResponse.json({ error: res.error, ...(res.needsConfirm ? { needsConfirm: true } : {}) }, { status: res.status })
  return NextResponse.json({ success: true, invoiceId: res.invoiceId, number: res.number, amountCents: res.amountCents })
}
