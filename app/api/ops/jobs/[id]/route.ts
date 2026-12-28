import { jobHiddenFrom } from '@/lib/category-scope'
import { followJobPoOnDrafts } from '@/lib/lot-po-billing-db'
import { enrichJobsWithMaterialsNeed } from '@/lib/job-materials-need'
import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { isMissingTable } from '@/lib/supabase/errors'
import { getJobPaymentSummary } from '@/lib/job-payments'
import { requireAuthApi } from '@/lib/auth'
import { insuranceFieldsSetInPatch } from '@/lib/org-features'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { resolveOpsAccess, resolveJobMoneyGates, redactProductionJobFinancialSummaryFields } from '@/lib/ops-access'
import { CANCELLED_JOB_STATUS, projectStatusForJobStatus } from '@/lib/job-status'
import { normalizeCustomerPo } from '@/lib/invoice-batch'
import { collectIfPaid } from '@/lib/job-collect'
import { jobPatchChanges, recordJobChanges, splitStatusChange } from '@/lib/job-changes'

const jobSelectWithPaymentMethod = `
  *,
  assigned_crew:crews(id, name, color, phone),
  assigned_sub:sub_contractors(id, company_name, contact_name, phone),
  customer:customers(id, name, phone, email),
  salesperson:users!production_jobs_salesperson_id_fkey(id, full_name),
  project:projects(id, scope_of_work, product_summary, ops_notes, sold_roof_squares, permits_status, install_date, project_review, payment_method, customers(id, name, phone, email), leads(id, homeowner_name, phone, email))
`

const jobSelectWithoutPaymentMethod = `
  *,
  assigned_crew:crews(id, name, color, phone),
  assigned_sub:sub_contractors(id, company_name, contact_name, phone),
  customer:customers(id, name, phone, email),
  salesperson:users!production_jobs_salesperson_id_fkey(id, full_name),
  project:projects(id, scope_of_work, product_summary, ops_notes, sold_roof_squares, permits_status, install_date, project_review, customers(id, name, phone, email), leads(id, homeowner_name, phone, email))
`

// PATCH - Update a production job
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { authUser, profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const adminClient = createServiceClient()

    const patchAccess = await resolveOpsAccess(
      adminClient,
      authUser.id,
      profile
    )
    const { canEditJobs, canViewJobFinancials } = patchAccess
    if (!canEditJobs) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Verify job exists and belongs to user's org (do not select payroll_sent_at here — if migration
    // 124 is not applied, referencing that column makes the whole query fail with a false "not found".)
    const { data: existingJob, error: fetchError } = await adminClient
      .from('production_jobs')
      .select('id, org_id, project_id, status')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (fetchError || !existingJob) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const body = await request.json()

    // Whitelist updateable fields to prevent mass-assignment
    // Scheduling fields are deliberately NOT here. `scheduled_date`,
    // `scheduled_time_start`, `estimated_duration_hours`, `assigned_sub_id` and
    // `assigned_crew_id` are written only by POST /api/ops/install-schedule/assign,
    // which also syncs the sub's Google invite and guards the status transition —
    // neither of which this route does. Writing them here would schedule a job
    // and never tell the crew. Verified 2026-09-06: no caller in the app or the
    // iOS client sends them to this route.
    const ALLOWED_FIELDS = new Set([
      'status',
      'started_at', 'completed_at',
      // labor_cost removed 2026-10-21: labor is a job cost line (lib/job-cost-ledger.ts).
      'internal_notes',
      // The customer's PO number (migration 202611300180): printed on this job's invoices.
      'customer_po',
      'deposit_required_percent', 'finance_submitted_at',
      // `allow_close_with_balance` / `close_balance_reason` are deliberately NOT here: forcing a
      // job "paid in full" with a balance is a super-admin action with a required reason, written
      // only by POST /api/ops/jobs/[id]/force-paid (lib/job-collection.ts).
      // Insurance / job source (migration 099)
      'job_source', 'insurance_stage',
      'acv_amount', 'depreciation_amount', 'supplement_amount',
      'claim_number', 'insurance_company',
      // `payroll_sent_at` is history only: the "Ready for payroll" step was deleted (payroll computes eligibility itself).
    ])
    const updateData: Record<string, unknown> = {}
    for (const key of Object.keys(body)) {
      if (ALLOWED_FIELDS.has(key)) updateData[key] = body[key]
    }
    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }
    // PO number: one reading (trim, blank = none). Draft invoices that still carry the OLD value (or none) follow the job after the save.
    let oldPo: string | null | undefined
    if ('customer_po' in updateData) {
      const po = normalizeCustomerPo(updateData.customer_po)
      if (!po.ok) return NextResponse.json({ error: po.error }, { status: 400 })
      updateData.customer_po = po.value
      const { data: before } = await adminClient.from('production_jobs').select('customer_po').eq('id', params.id).eq('org_id', profile.org_id).maybeSingle()
      oldPo = (before as { customer_po?: string | null } | null)?.customer_po ?? null
    }
    // Insurance switched off for the company (Settings → Features): no new claim data (clearing is still fine).
    if (insuranceFieldsSetInPatch(updateData).length > 0) {
      const featureOff = await orgFeatureOffResponse(profile.org_id, 'insurance')
      if (featureOff) return featureOff
    }


    // Cancelling also voids the sale agreement and cancels the project, all
    // atomically (the opportunity is deliberately left alone) — a bare status
    // write here would do none of that.
    if (updateData.status === CANCELLED_JOB_STATUS) {
      return NextResponse.json(
        { error: 'Use Cancel Job so the sale agreement is voided too' },
        { status: 400 }
      )
    }
    if (existingJob.status === CANCELLED_JOB_STATUS && 'status' in updateData) {
      return NextResponse.json(
        { error: 'This job is cancelled. Signing a new agreement reinstates it.' },
        { status: 409 }
      )
    }

    // "Collected" is calculated (lib/job-collection.ts): payments within $0.05 of the sale
    // amount, or a super admin forced it with a reason. Nothing else may mark a job collected.
    if (updateData.status === 'collected') {
      const summary = await getJobPaymentSummary(adminClient, params.id)
      if (!summary) {
        return NextResponse.json({ error: 'Could not verify payments for this job' }, { status: 400 })
      }
      if (!summary.paid_in_full) {
        return NextResponse.json(
          {
            error:
              summary.sale_amount_cents <= 0
                ? 'This job has no sale amount yet, so it cannot be marked collected.'
                : 'Cannot mark as collected until the job is paid in full. An owner can close it with a balance (reason required).',
            remaining_cents: summary.remaining_cents,
          },
          { status: 400 }
        )
      }
    }

    // What the patched columns and the status say now, for the job's history (a failed read just means no history line).
    const { data: beforeRow } = await adminClient
      .from('production_jobs')
      .select(Array.from(new Set([...Object.keys(updateData), 'status'])).join(','))
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    // Update the job. "Complete" never takes a job out of Collected by accident (a second tap, a stale page): that is a
    // reopen, and says so (`reopen: true`). The condition is on the write itself, so a collection in between holds too.
    const keepsCollected = updateData.status === 'complete' && body.reopen !== true
    const alreadyCollected = () => NextResponse.json({ error: 'This job is already collected.' }, { status: 409 })
    if (keepsCollected && existingJob.status === 'collected') return alreadyCollected()
    let write = adminClient
      .from('production_jobs')
      .update(updateData)
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
    if (keepsCollected) write = write.neq('status', 'collected')
    const { data: updatedJob, error: updateError } = await write.select().maybeSingle()

    if (!updateError && !updatedJob && keepsCollected) return alreadyCollected()
    if (updateError || !updatedJob) {
      console.error('Error updating job:', updateError)
      return NextResponse.json({ error: 'Failed to update job' }, { status: 500 })
    }

    if (beforeRow && updatedJob) {
      const { status, rest } = splitStatusChange(jobPatchChanges(beforeRow as unknown as Record<string, unknown>, updatedJob as Record<string, unknown>))
      await recordJobChanges(adminClient, profile.org_id, params.id, profile.id, 'status', status)
      await recordJobChanges(adminClient, profile.org_id, params.id, profile.id, 'job_edit', rest)
    }

    if (oldPo !== undefined && (updatedJob?.customer_po ?? null) !== oldPo) {
      // Only drafts, only where the invoice still says what the job used to say: a PO typed on the invoice itself is never overwritten, and a sent invoice never changes.
      // Drafts billed on ANOTHER lot's PO keep that PO; drafts of other lots billed on THIS lot's PO follow it (lib/lot-po-billing-db.ts).
      await followJobPoOnDrafts(adminClient, profile.org_id, [params.id], oldPo, updatedJob?.customer_po ?? null)
    }

    // Keep linked project status aligned with job lifecycle status.
    if (updatedJob?.project_id && updatedJob?.status) {
      const mappedProjectStatus = projectStatusForJobStatus(updatedJob.status)
      const { error: projectStatusError } = await adminClient
        .from('projects')
        .update({ status: mappedProjectStatus })
        .eq('id', updatedJob.project_id)
        .eq('org_id', profile.org_id)

      if (projectStatusError) {
        console.error('Error syncing project status from job:', projectStatusError)
      }
    }

    // Just became Complete and already paid: straight on to Collected. Not a job sent back from Collected (that is a person reopening it).
    if (updateData.status === 'complete' && existingJob.status !== 'complete' && existingJob.status !== 'collected' && updatedJob) {
      if (await collectIfPaid(adminClient, profile.org_id, params.id, profile.id)) updatedJob.status = 'collected'
    }

    return NextResponse.json({
      success: true,
      job: updatedJob
        ? redactProductionJobFinancialSummaryFields(
            updatedJob as Record<string, unknown>,
            canViewJobFinancials,
            await resolveJobMoneyGates(adminClient, profile, patchAccess)
          )
        : updatedJob,
    })

  } catch (error) {
    console.error('Error in PATCH /api/ops/jobs/[id]:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// GET - Get a single production job
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { authUser, profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const adminClient = createServiceClient()
    const getAccess = await resolveOpsAccess(
      adminClient,
      authUser.id,
      profile
    )
    const { canJobBoard, canViewJobFinancials } = getAccess
    if (!canJobBoard) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const jobResWithPaymentMethod = await adminClient
      .from('production_jobs')
      .select(jobSelectWithPaymentMethod)
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    const shouldFallbackToLegacyProjectShape = !!jobResWithPaymentMethod.error

    const jobRes = shouldFallbackToLegacyProjectShape
      ? await adminClient
          .from('production_jobs')
          .select(jobSelectWithoutPaymentMethod)
          .eq('id', params.id)
          .eq('org_id', profile.org_id)
          .single()
      : jobResWithPaymentMethod

    const job = jobRes.data
    const error = jobRes.error

    if (error || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    // Does this job have a materials step? (A lawn job only when what it sold needs an order, or a purchase order exists; roofing: always.)
    await enrichJobsWithMaterialsNeed(adminClient, profile.org_id, [job as unknown as { id: string } & Record<string, unknown>])

    return NextResponse.json({
      job: redactProductionJobFinancialSummaryFields(
        job as Record<string, unknown>,
        canViewJobFinancials,
        await resolveJobMoneyGates(adminClient, profile, getAccess)
      ),
    })

  } catch (error) {
    console.error('Error in GET /api/ops/jobs/[id]:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE - Delete a production job
export async function DELETE(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { authUser, profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const adminClient = createServiceClient()

    const { canDeleteProductionJob } = await resolveOpsAccess(adminClient, authUser.id, profile)
    if (!canDeleteProductionJob) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Verify job exists and belongs to user's org
    const { data: existingJob, error: fetchError } = await adminClient
      .from('production_jobs')
      .select('id, org_id, job_number, status, payroll_sent_at')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (fetchError || !existingJob) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    // Deleting is permanent, so it takes two deliberate steps: pause, then delete
    // (Nathan, 2026-09-26). A dead deal should be cancelled instead, which keeps the
    // record. Installed and cancelled jobs can't be paused, so they can't be deleted.
    if (existingJob.status !== 'on_hold') {
      return NextResponse.json(
        { error: 'Pause the job before deleting it. If the deal fell through, use Cancel Job instead — it keeps the record.' },
        { status: 409 }
      )
    }

    // Deleting a job CASCADES to its payments, invoices and payroll rows. Never let a
    // delete take money records with it — a job that has any must be cancelled instead.
    const moneyChecks = await Promise.all(
      ['job_payments', 'job_invoices', 'payroll_payout_lines', 'payroll_job_snapshots'].map((table) =>
        adminClient.from(table).select('id', { count: 'exact', head: true }).eq('job_id', params.id)
      )
    )
    // Pay recorded outside the CRM (voided rows too: they stay on record, and the table refuses to lose them). Before its
    // migration the table is missing = none.
    const outsidePay = await adminClient.from('external_pay_records').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id).eq('job_id', params.id)
    const outsidePayFailed = !!outsidePay.error && !isMissingTable(outsidePay.error)
    const moneyCheckFailed = moneyChecks.some((r) => r.error) || outsidePayFailed
    const hasMoneyRecords = moneyChecks.some((r) => (r.count ?? 0) > 0)
    if (!outsidePay.error && (outsidePay.count ?? 0) > 0) {
      return NextResponse.json(
        { error: 'This job has payments recorded as made outside the CRM, so it cannot be deleted. Use Cancel Job instead — it keeps the record.' },
        { status: 409 }
      )
    }
    if (moneyCheckFailed || hasMoneyRecords || existingJob.payroll_sent_at) {
      if (moneyCheckFailed) console.error('DELETE job: money-record check failed', moneyChecks.map((r) => r.error))
      return NextResponse.json(
        {
          error: moneyCheckFailed
            ? 'Could not confirm this job has no payments or payroll records, so it was not deleted.'
            : 'This job has payments or payroll records, so it cannot be deleted. Use Cancel Job instead — it keeps the record.',
        },
        { status: 409 }
      )
    }

    // Delete the job
    const { error: deleteError } = await adminClient
      .from('production_jobs')
      .delete()
      .eq('id', params.id)
      .eq('org_id', profile.org_id)

    if (deleteError) {
      console.error('Error deleting job:', deleteError)
      return NextResponse.json({ error: 'Failed to delete job' }, { status: 500 })
    }

    return NextResponse.json({ success: true, message: `Job ${existingJob.job_number} deleted` })

  } catch (error) {
    console.error('Error in DELETE /api/ops/jobs/[id]:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
