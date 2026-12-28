import { hasFinancials } from '@/lib/financials-access'
import { loadBoardPayments } from '@/lib/ops-board-money'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { enrichJobsWithDevelopment } from '@/lib/lot-jobs-queue'
import { loadContractTaxByJob } from '@/lib/job-contract-tax'
import { collectionInvoiceFields, jobRevenueDollars, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { NextResponse } from 'next/server'
import { isUuid } from '@/lib/uuid'
import { createServiceClient } from '@/lib/supabase/service'
import { importProjectReviewNoteToJob } from '@/lib/project-review'
import {
  redactProductionJobFinancialSummaryFields,
  resolveJobMoneyGates,
  redactProductionJobsFinancialSummaryRows,
  resolveOpsAccess,
} from '@/lib/ops-access'
import { requireAuthApi } from '@/lib/auth'
import { opsBoardJobsSelectEmbedded } from '@/lib/ops-board-query'
import { enrichOpsJobsWithPayrollSentAt } from '@/lib/ops-payroll-enrich'
import { projectHiddenFrom } from '@/lib/category-scope'
import { enrichJobsWithCategory } from '@/lib/categories-db'
import { enrichJobsWithTrades } from '@/lib/job-trades-db'
import { enrichJobsWithCostLedger } from '@/lib/job-cost-ledger'
import { enrichJobsWithMaterialsNeed } from '@/lib/job-materials-need'
import { newestContractFile } from '@/lib/contracts/contract-file'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import {
  enrichOpsJobsWithMeasureSoldSquaresFallback,
  enrichOpsJobsWithSoldSquares,
} from '@/lib/ops-board-sold-squares'
import { syncJobSaleAndCommissionBase } from '@/lib/job-commission-base'
import { resolveProductionJobFinancials } from '@/lib/resolve-production-job-sale-from-project'
import { attachBoardCatchUps } from '@/lib/job-catch-up-db'
import { filterJobsForPerson } from '@/lib/closer-scope'
import { orgTodayYmd } from '@/lib/project-tools/org-today'

function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100
}

// POST - Create a production job from a project
export async function POST(request: Request) {
  try {
    let authUser: { id: string }
    let profile: {
      id: string
      org_id: string
      role: string
      custom_role_id?: string | null
    }
    try {
      const ctx = await requireAuthApi()
      authUser = ctx.authUser
      profile = ctx.profile as typeof profile
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()
    const ops = await resolveOpsAccess(adminClient, authUser.id, profile)
    if (!ops.canCreateProductionJob) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const body = await request.json()
    const { project_id, sale_amount } = body

    if (!project_id) {
      return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
    }

    // Get the project
    const { data: project, error: projectError } = await adminClient
      .from('projects')
      .select('*, customers(id, name)')
      .eq('id', project_id)
      .eq('org_id', profile.org_id)
      .single()

    if (projectError || !project) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }
    if (await projectHiddenFrom(adminClient, profile, project_id)) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    // Check if production job already exists for this project
    const { data: existingJob } = await adminClient
      .from('production_jobs')
      .select('id, job_number')
      .eq('project_id', project_id)
      .single()

    if (existingJob) {
      return NextResponse.json({ 
        error: 'Production job already exists for this project',
        job_id: existingJob.id,
        job_number: existingJob.job_number
      }, { status: 409 })
    }

    const { data: opportunityForSource } = project.opportunity_id
      ? await adminClient
          .from('opportunities')
          .select('job_source, insurance_stage, owner_user_id')
          .eq('id', project.opportunity_id)
          .eq('org_id', profile.org_id)
          .maybeSingle()
      : { data: null }

    let acceptedProposalId: string | null = (
      (
        await adminClient
          .from('proposals')
          .select('id')
          .eq('org_id', profile.org_id)
          .or(`project_id.eq.${project.id}${project.opportunity_id ? `,opportunity_id.eq.${project.opportunity_id}` : ''}`)
          .not('accepted_at', 'is', null)
          .order('accepted_at', { ascending: false })
          .limit(1)
          .maybeSingle()
      ).data?.id ?? null
    )

    const saleAgreementFilter =
      acceptedProposalId && project.opportunity_id
        ? `proposal_id.eq.${acceptedProposalId},opportunity_id.eq.${project.opportunity_id}`
        : acceptedProposalId
          ? `proposal_id.eq.${acceptedProposalId}`
          : project.opportunity_id
            ? `opportunity_id.eq.${project.opportunity_id}`
            : null

    const hasLegacySignedContract = Boolean(project.contract_uploaded_at || project.contract_pdf_path)

    let signedSaleAgreement: {
      id: string
      proposal_id: string | null
      project_cost: number | string | null
      payment_method: string | null
    } | null = null

    if (saleAgreementFilter) {
      const { data } = await adminClient
        .from('order_form_contracts')
        .select('id, proposal_id, project_cost, payment_method')
        .eq('org_id', profile.org_id)
        .in('agreement_type', SALE_AGREEMENT_TYPES)
        .eq('status', 'completed')
        .or(saleAgreementFilter)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      signedSaleAgreement = data ?? null
    }

    if (!signedSaleAgreement && project.address_text) {
      const { data } = await adminClient
        .from('order_form_contracts')
        .select('id, proposal_id, project_cost, payment_method')
        .eq('org_id', profile.org_id)
        .in('agreement_type', SALE_AGREEMENT_TYPES)
        .eq('status', 'completed')
        .eq('project_address', project.address_text)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      signedSaleAgreement = data ?? null
    }

    // A signed contract waiting on the deal: its price, tax and credit are confirmed there, once, before it becomes a sale.
    if (!signedSaleAgreement && project.opportunity_id && (await newestContractFile(adminClient, profile.org_id, project.opportunity_id))) {
      return NextResponse.json({ error: 'The signed contract is on the deal. Confirm its price and who closed it there, and the job is created.', code: 'finish_upload', opportunity_id: project.opportunity_id }, { status: 409 })
    }
    // The credit is the deal's closer: never whoever pressed the button, never the project's earlier owner.
    const closerId = opportunityForSource ? (opportunityForSource.owner_user_id as string | null) : (project.owner_user_id as string | null)
    if (opportunityForSource && !closerId) {
      return NextResponse.json({ error: 'Choose who closed this deal first, then send it to operations.', code: 'closer_needed', opportunity_id: project.opportunity_id }, { status: 409 })
    }

    if (!signedSaleAgreement && !hasLegacySignedContract) {
      return NextResponse.json(
        { error: 'This deal has no signed contract yet. Upload the signed contract on the deal, or get the quote approved, then try again.' },
        { status: 400 }
      )
    }

    const signedSaleAgreementProposalId = signedSaleAgreement?.proposal_id || null
    if (signedSaleAgreementProposalId) {
      acceptedProposalId = signedSaleAgreementProposalId
    }

    const saleAgreementSnapshot = signedSaleAgreement
      ? {
          project_cost: Number(signedSaleAgreement.project_cost) || 0,
          payment_method: signedSaleAgreement.payment_method ?? null,
          proposal_id: signedSaleAgreement.proposal_id ?? null,
        }
      : null

    const resolvedFinancials = await resolveProductionJobFinancials(adminClient, {
      orgId: profile.org_id,
      acceptedProposalId,
      installationContract: saleAgreementSnapshot,
    })

    const rawBodySale = sale_amount
    const clientProvidedSale =
      rawBodySale !== undefined &&
      rawBodySale !== null &&
      !(typeof rawBodySale === 'string' && rawBodySale.trim() === '') &&
      Number.isFinite(Number(rawBodySale))
    const finalSaleAmount = clientProvidedSale
      ? roundMoney(Number(rawBodySale))
      : resolvedFinancials.sale_amount

    // Create the production job
    const { data: newJob, error: createError } = await adminClient
      .from('production_jobs')
      .insert({
        org_id: profile.org_id,
        project_id: project.id,
        customer_id: project.customer_id,
        job_type: project.project_type || 'roofing',
        address_text: project.address_text || '',
        lat: project.lat,
        lng: project.lng,
        accepted_proposal_id: acceptedProposalId,
        salesperson_id: closerId,
        sale_date: await orgTodayYmd(adminClient, profile.org_id),
        sale_amount: finalSaleAmount,
        dealer_fee_amount: resolvedFinancials.dealer_fee_amount,
        dealer_fee_percent: resolvedFinancials.dealer_fee_percent,
        financing_program_id: resolvedFinancials.financing_program_id,
        created_by: authUser.id,
        job_source: opportunityForSource?.job_source || 'retail',
        insurance_stage: opportunityForSource?.job_source === 'insurance'
          ? (opportunityForSource.insurance_stage || 'contingency_signed')
          : null,
      })
      .select()
      .single()

    if (createError) {
      console.error('Error creating production job:', createError)
      return NextResponse.json({ error: 'Failed to create production job' }, { status: 500 })
    }

    // Sale amount + commission base come from the signed contract + signed change orders —
    // one writer (lib/job-commission-base.ts). Overrides any sale amount typed above whenever
    // a signed sale agreement is on file.
    const baseSync = await syncJobSaleAndCommissionBase(adminClient, { orgId: profile.org_id, jobId: newJob.id })
    if (baseSync.status === 'updated') {
      newJob.sale_amount = baseSync.totals.saleAmount
      newJob.commission_comp_base = baseSync.totals.commissionBase
      newJob.commission_pre_tax_subtotal = null
    }

    const importResult = await importProjectReviewNoteToJob(adminClient, {
      jobId: newJob.id,
      projectId: project_id,
      actorUserId: authUser.id,
    })
    if (!importResult.ok) {
      console.warn('Project review → job note import:', importResult.error)
    }

    // Optionally update project status
    await adminClient
      .from('projects')
      .update({ status: 'in_progress', owner_user_id: closerId })
      .eq('id', project_id)

    // Create activity log
    await adminClient.from('activities').insert({
      org_id: profile.org_id,
      project_id: project_id,
      user_id: authUser.id,
      type: 'status_change',
      body: `Project sent to Operations as Job ${newJob.job_number}`,
    })

    return NextResponse.json({
      success: true,
      job: redactProductionJobFinancialSummaryFields(
        { ...(newJob as Record<string, unknown>) },
        ops.canViewJobFinancials,
        await resolveJobMoneyGates(adminClient, profile, ops)
      ),
      message: `Production job ${newJob.job_number} created successfully`,
    })

  } catch (error) {
    console.error('Error in POST /api/ops/jobs:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// GET - List production jobs
export async function GET(request: Request) {
  try {
    const adminClient = createServiceClient()
    const { authUser, profile } = await requireAuthApi()
    const listAccess = await resolveOpsAccess(adminClient, authUser.id, profile)
    const { canJobBoard, canViewJobFinancials } = listAccess
    if (!canJobBoard) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const status = searchParams.get('status')
    const crew_id = searchParams.get('crew_id')
    const date_from = searchParams.get('date_from')
    const date_to = searchParams.get('date_to')
    // One job in the board's own shape (the Dispatch day view opens the board's side panel on it).
    const id = searchParams.get('id')
    if (id !== null && !isUuid(id)) return NextResponse.json({ error: 'Invalid job id' }, { status: 400 })

    const read = () => {
      let query = adminClient
        .from('production_jobs')
        .select(opsBoardJobsSelectEmbedded())
        .eq('org_id', profile.org_id)
        .order('created_at', { ascending: false })
        .order('id')

      if (id !== null) query = query.eq('id', id)
      if (status && status !== 'all') query = query.eq('status', status)
      if (crew_id) query = query.eq('assigned_crew_id', crew_id)
      if (date_from) query = query.gte('scheduled_date', date_from)
      if (date_to) query = query.lte('scheduled_date', date_to)
      return query
    }

    // Every job, past the database's 1,000-row stop: the Jobs page adds them up.
    let jobs: unknown[]
    try {
      jobs = await fetchSupabaseAllPages((from, to) => read().range(from, to))
    } catch (error) {
      console.error('Error fetching jobs:', error)
      return NextResponse.json({ error: 'Failed to fetch jobs' }, { status: 500 })
    }

    // Limited to some work categories: jobs outside them are not on the board (no-op for everyone else).
    const jobList = await filterJobsForPerson(adminClient, profile, jobs as unknown as Array<{ id: string; customer_id?: string | null } & Record<string, unknown>>)
    await enrichOpsJobsWithPayrollSentAt(adminClient, profile.org_id, jobList)
    await enrichOpsJobsWithSoldSquares(adminClient, profile.org_id, jobList)
    await enrichOpsJobsWithMeasureSoldSquaresFallback(adminClient, profile.org_id, jobList)
    await enrichJobsWithCategory(adminClient, profile.org_id, jobList)
    await enrichJobsWithTrades(adminClient, profile.org_id, jobList)
    await enrichJobsWithDevelopment(adminClient, profile.org_id, jobList)
    // Which jobs have a materials step (a lawn job only when what it sold needs an order; roofing: all). Sets `needs_materials` only for such companies.
    await enrichJobsWithMaterialsNeed(adminClient, profile.org_id, jobList)
    if (canViewJobFinancials) await enrichJobsWithCostLedger(adminClient, profile.org_id, jobList)
    // The board's refresh asks for catch-up (`?catch_up=1`); attached only when the org has it on. Other callers unchanged.
    // `catch_up_failed` lets the board show the same "couldn't load" notice as the first render.
    const catchUp = searchParams.get('catch_up') === '1' ? await attachBoardCatchUps(adminClient, profile.org_id, profile, jobList) : null
    const jobIds = jobList.map((j) => j.id)
    // Invoice sales tax owed on top of the sale amount (lib/job-invoice-tax.ts) — feeds the board's paid chip.
    const invoiceTaxByJob = jobIds.length > 0 ? await loadJobInvoiceFacts(adminClient, jobIds) : new Map<string, JobInvoiceFacts>()
    const taxByJob = canViewJobFinancials && jobIds.length > 0 ? await loadContractTaxByJob(adminClient, profile.org_id, jobIds).catch((e) => { console.error('[ops jobs] sales tax read failed', e); return null }) : null
    // null = the payments read failed: the money fields are left out so the page keeps what it had, and says so.
    const payments = await loadBoardPayments(adminClient, jobIds)

    const withPayments = jobList.map((j) => ({
      ...j,
      ...(payments ? { collected_cents: payments.collected[j.id] || 0 } : {}),
      invoice_tax_cents: invoiceTaxByJob.get(j.id)?.taxCents ?? 0,
      job_price: taxByJob === null ? null : jobRevenueDollars(j.sale_amount as number | null, invoiceTaxByJob.get(j.id), taxByJob.get(j.id)),
      tm_invoiced_cents: collectionInvoiceFields(invoiceTaxByJob.get(j.id)).timeAndMaterialsInvoicedCents, tm_pending: collectionInvoiceFields(invoiceTaxByJob.get(j.id)).timeAndMaterialsPending,
    }))

    const safeJobs = redactProductionJobsFinancialSummaryRows(
      withPayments as Array<Record<string, unknown>>,
      canViewJobFinancials,
      // books stays true: the board's paid chip reads collected_cents (TODO: server-side paid flag, then gate on money:record).
      { financials: hasFinancials(listAccess.permissions), books: true }
    )
    return NextResponse.json({ jobs: safeJobs, ...(catchUp?.failed ? { catch_up_failed: true } : {}), ...(payments ? {} : { payments_failed: true }) })

  } catch (error) {
    console.error('Error in GET /api/ops/jobs:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
