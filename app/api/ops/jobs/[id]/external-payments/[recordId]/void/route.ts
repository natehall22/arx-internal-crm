/** POST { reason } — void one payment made outside the CRM (owner only; lib/external-pay-records.ts decides). Kept on record. */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { voidExternalPayment, type ExternalPayActor } from '@/lib/external-pay-records'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: { id: string; recordId: string } }) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const planOff = await orgFeatureOffResponse(profile.org_id, 'payroll')
  if (planOff) return planOff
  if (!(request.headers.get('content-type') ?? '').includes('application/json')) return NextResponse.json({ error: 'Bad request' }, { status: 415 })
  const body = (await request.json().catch(() => ({}))) as { reason?: unknown }
  const res = await voidExternalPayment(createServiceClient(), profile as unknown as ExternalPayActor, { recordId: params.recordId, jobId: params.id, reason: body.reason })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json(res.value)
}
