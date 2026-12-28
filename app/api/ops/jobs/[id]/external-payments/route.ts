/**
 * Pay made outside the CRM on one job (owner only; lib/external-pay-records.ts is the one writer and decides who may).
 *   GET  → { records, people, ready, crmPaidCents }  the job's outside payments (voided ones included), who can be picked as
 *        the payee, and what the CRM itself already paid on the job.
 *   POST { userId, amount, paidOn, kind, note?, idempotencyKey, confirmCrmPaid? } → { record, repeated }  record one payment.
 *        Commission on a job the CRM already paid answers 409 { code: 'crm_already_paid', crmPaidCents } unless confirmCrmPaid.
 * Never CRM payroll: nothing here touches a pay week.
 */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { addExternalPayment, listExternalPayments, loadExternalPayPeople, type ExternalPayActor } from '@/lib/external-pay-records'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

async function caller(jobId: string): Promise<{ actor: ExternalPayActor } | { error: NextResponse }> {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  if (await jobHiddenFrom(createServiceClient(), profile, jobId)) return { error: NextResponse.json({ error: 'Job not found' }, { status: 404 }) }
  const planOff = await orgFeatureOffResponse(profile.org_id, 'payroll')
  if (planOff) return { error: planOff }
  return { actor: profile as unknown as ExternalPayActor }
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const c = await caller(params.id)
  if ('error' in c) return c.error
  const admin = createServiceClient()
  const res = await listExternalPayments(admin, c.actor, params.id)
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  const people = await loadExternalPayPeople(admin, c.actor.org_id)
  return NextResponse.json({ ...res.value, people })
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const c = await caller(params.id)
  if ('error' in c) return c.error
  if (!(request.headers.get('content-type') ?? '').includes('application/json')) return NextResponse.json({ error: 'Bad request' }, { status: 415 })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const res = await addExternalPayment(createServiceClient(), c.actor, {
    jobId: params.id,
    userId: typeof body.userId === 'string' ? body.userId : '',
    amount: body.amount,
    paidOn: body.paidOn,
    kind: body.kind,
    note: body.note,
    idempotencyKey: body.idempotencyKey,
    confirmCrmPaid: body.confirmCrmPaid === true,
  })
  if (!res.ok) return NextResponse.json({ error: res.error, ...(res.code ? { code: res.code, crmPaidCents: res.crmPaidCents } : {}) }, { status: res.status })
  return NextResponse.json(res.value, { status: res.value.repeated ? 200 : 201 })
}
