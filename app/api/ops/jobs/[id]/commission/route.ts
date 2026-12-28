import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { getOrgFeatures, orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { canSeeFinancials } from '@/lib/financials-access'
import { loadClosedShort } from '@/lib/job-collection-db'
import { jobRevenueDollars, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { CommissionUnavailableError, loadJobCommissions } from '@/lib/job-commission-actual'

// GET - what payroll paid / computes as commission on this job, and the price its profit is worked from: billed by the hour = what was
// invoiced, a lot = contract plus billed extras (the same figure as reports, the board and the profit tracker). `notCollectedCents` = the money given up on a job
// closed short (lib/job-collection.ts), which comes off profit; `noPayments` = closed short with nothing recorded, so unknown. Needs reports:financials.
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const admin = createServiceClient()
    if (!(await canSeeFinancials(admin, profile))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    // The figure is pay, and it is also what the job's profit takes off: either part of the plan reads it.
    const features = await getOrgFeatures(profile.org_id)
    const planOff = features.payroll || features.jobCosts ? null : await orgFeatureOffResponse(profile.org_id, 'payroll')
    if (planOff) return planOff
    const { data: job } = await admin.from('production_jobs').select('id, sale_amount').eq('id', params.id).eq('org_id', profile.org_id).maybeSingle()
    if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const [facts, closed] = await Promise.all([loadJobInvoiceFacts(admin, [params.id]), loadClosedShort(admin, profile.org_id, [params.id])])
    let map: Awaited<ReturnType<typeof loadJobCommissions>>
    try {
      map = await loadJobCommissions(admin, profile.org_id, [params.id])
    } catch (e) {
      if (e instanceof CommissionUnavailableError) return NextResponse.json({ error: 'Payroll could not price this job right now.', code: 'commission_unavailable' }, { status: 503 })
      throw e
    }
    return NextResponse.json({ commission: map.get(params.id) ?? null, price: jobRevenueDollars(job.sale_amount, facts.get(params.id)), notCollectedCents: closed.get(params.id)?.cents ?? 0, noPayments: closed.get(params.id)?.noPayments ?? false })
  } catch (error) {
    console.error('Error in GET /api/ops/jobs/[id]/commission:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
