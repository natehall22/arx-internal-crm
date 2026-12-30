import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { previewPackage, previewPackageInvoice, sendPackage } from '@/lib/insurance-claims/package'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

async function gate(req: Request, jobId: string, write: boolean) {
  if (write && crossSiteWrite(req)) return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return { res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  const admin = createServiceClient()
  const off = await orgFeatureOffResponse(ctx.profile.org_id, 'insurance')
  if (off) return { res: off } as const
  if (await jobHiddenFrom(admin, ctx.profile, jobId)) return { res: NextResponse.json({ error: 'Job not found' }, { status: 404 }) } as const
  const access = await resolveOpsAccess(admin, ctx.authUser.id, ctx.profile)
  // The package carries the final invoice (money): sending needs job editing AND billing access.
  if (!access.canEditJobs || !(await callerCanAccessJobBilling(admin, ctx.profile))) return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  return { admin, profile: ctx.profile } as const
}

/** The preview: what would go, to whom, with a fingerprint. Sends nothing. `?linePrices=0` = the invoice without a price per line; `&invoice=1` = that invoice itself, as a PDF. */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const g = await gate(req, params.id, false)
  if ('res' in g) return g.res
  const query = new URL(req.url).searchParams
  const linePrices = query.get('linePrices') !== '0'
  if (query.get('invoice') === '1') {
    const pdf = await previewPackageInvoice(g.admin, g.profile.org_id, params.id, linePrices)
    if (!pdf) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    return new NextResponse(new Uint8Array(pdf.content), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${pdf.filename.replace(/[^\w.-]/g, '_')}"`, 'Cache-Control': 'no-store' } })
  }
  const preview = await previewPackage(g.admin, g.profile.org_id, params.id, g.profile.full_name ?? null, linePrices)
  if (!preview) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  return NextResponse.json({ preview })
}

/** The explicit send, for the fingerprint the person saw. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await gate(req, params.id, true)
  if ('res' in g) return g.res
  const b = (await req.json().catch(() => null)) as { fingerprint?: unknown; resend?: unknown; linePrices?: unknown } | null
  if (!b || typeof b.fingerprint !== 'string' || !b.fingerprint) return NextResponse.json({ error: 'Review the package first' }, { status: 400 })
  // A choice that cannot be read is never guessed: guessing "on" would send prices somebody turned off.
  if (b.linePrices !== undefined && typeof b.linePrices !== 'boolean') return NextResponse.json({ error: 'Review the package first' }, { status: 400 })
  const res = await sendPackage(g.admin, g.profile.org_id, { id: g.profile.id, full_name: g.profile.full_name }, params.id, { fingerprint: b.fingerprint, resend: b.resend === true, linePrices: b.linePrices ?? true })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ success: true, to: res.to })
}
