import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { CLAIM_MONEY_PATCH_KEYS, loadClaimView, parseClaimPatch, saveClaimPatch } from '@/lib/insurance-claims/db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: { id: string } }) {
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
  const access = await resolveOpsAccess(admin, ctx.authUser.id, profile)
  if (!access.canJobBoard && !access.canEditJobs) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const canBill = await callerCanAccessJobBilling(admin, profile)
  const view = await loadClaimView(admin, profile.org_id, params.id, { canBill })
  if (!view) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  return NextResponse.json({ claim: view })
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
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
  const access = await resolveOpsAccess(admin, ctx.authUser.id, profile)
  if (!access.canEditJobs) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const parsed = parseClaimPatch(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const canBill = await callerCanAccessJobBilling(admin, profile)
  if (!canBill && CLAIM_MONEY_PATCH_KEYS.some((k) => k in parsed.patch)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  // The job must be this company's insurance job.
  const view = await loadClaimView(admin, profile.org_id, params.id, { canBill: false })
  if (!view) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const tz = await loadOrgTimeZone(admin, profile.org_id)
  const res = await saveClaimPatch(admin, profile.org_id, profile.id, params.id, parsed.patch, parsed.version, tz)
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  const fresh = await loadClaimView(admin, profile.org_id, params.id, { canBill })
  return NextResponse.json({ claim: fresh })
}
