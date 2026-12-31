import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { JOB_COLLECTION_COLUMNS, evaluateJobCollection } from '@/lib/job-collection'
import { collectionInvoiceFields, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { requireAuthApi } from '@/lib/auth'
import { loadRecentJobCostLines } from '@/lib/job-cost-ledger'
import { SERVICE_VISIT_TYPE } from '@/lib/service-plans'
import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { resolveOpsAccess } from '@/lib/ops-access'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isOrgFeatureOn } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'

export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const supabase = createServiceClient()

    // Field roles never see production or money (CLAUDE.md): explicit deny by role slug / custom-role NAME first, then the same
    // ops-dashboard permission the Operations dashboard is built on. Money (balance owed, material costs, "payment needed") only
    // with job financials — the same gate as the job page.
    if (await resolveIsFieldRole(supabase, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // No materials-ordering step (lawn, cleaning): no pending-materials count and no "material ordered 3+ days" flag.
    const materialsStep = await isOrgFeatureOn(profile.org_id, 'materialOrdering')
    const access = await resolveOpsAccess(supabase, profile.id, profile)
    if (!access.canOpsDashboard) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // Company-wide totals and lists: not for a closer (own records only, whatever they were granted) or a person limited to some categories.
    if (!seesEveryRecord(recordScopeOf(profile))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const showMoney = access.canViewJobFinancials

    // Get active jobs count
    const { count: activeJobsCount } = await supabase
      .from('production_jobs')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', profile.org_id)
      .in('status', ['sold', 'materials', 'scheduled', 'in_progress'])

    // Get open work orders count
    const { count: openWorkOrdersCount } = await supabase
      .from('work_orders')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', profile.org_id)
      // Job crews (trades) are install scheduling, not service work orders.
      .is('trade', null)
      .not('status', 'in', '("completed","cancelled")')

    // Pending materials = active jobs whose material delivery is ordered but not fully in.
    // (This used to count job_product_orders rows with a per-line "ordered" status that nobody
    // updated — 26-0011 and 26-0024 still read "ordered" after being collected. Costs now live in
    // the job cost ledger, which has no per-line order status; delivery is tracked per job.)
    const { count: pendingMaterialsCount, error: pendingMaterialsError } = await supabase
      .from('production_jobs')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', profile.org_id)
      .in('status', ['sold', 'materials', 'scheduled', 'in_progress'])
      .in('materials_status', ['ordered', 'partial'])
    if (pendingMaterialsError) throw pendingMaterialsError
    // No materials-ordering step for this company (switch off): nothing is pending. A job that is ordered / received always has the
    // step (lib/job-materials-need.ts), so this count needs no per-job narrowing.
    const materialsPolicy = await (await import('@/lib/job-materials-need')).loadMaterialsPolicy(supabase, profile.org_id).catch(() => 'always' as const)
    const resolvedPendingMaterialsCount = materialsPolicy === 'off' ? 0 : pendingMaterialsCount || 0

    // Get outstanding payments (sum of remaining balances on active jobs)
    const activeJobsPage = (from: number, to: number) => supabase
      .from('production_jobs')
      .select(`id, ${JOB_COLLECTION_COLUMNS}`)
      .eq('org_id', profile.org_id)
      .in('status', ['sold', 'materials', 'scheduled', 'in_progress', 'complete'])
      .order('id')
      .range(from, to)
    const activeJobs = showMoney ? await fetchSupabaseAllPages<NonNullable<Awaited<ReturnType<typeof activeJobsPage>>['data']>[number]>(activeJobsPage) : []

    let outstandingPayments: number | null = showMoney ? 0 : null
    if (activeJobs.length > 0) {
      const jobIds = activeJobs.map(j => j.id)
      
      // Get all payments for these jobs
      const [payments, invoiceTaxByJob] = await Promise.all([
        selectIn<{ job_id: string; amount_cents: number | null; funding_status: string | null }>(jobIds, (ids, from, to) =>
          // org-scope-ok: the job ids were read for this company just above; older payments have no org_id
          supabase.from('job_payments').select('job_id, amount_cents, funding_status').in('job_id', ids).order('id').range(from, to)),
        loadJobInvoiceFacts(supabase, jobIds),
      ])

      // Outstanding per job comes from the one paid-in-full rule (lib/job-collection.ts)
      const paymentsByJob: Record<string, { amount_cents: number | null; funding_status: string | null }[]> = {}
      payments.forEach(p => {
        ;(paymentsByJob[p.job_id] ||= []).push(p)
      })

      activeJobs.forEach(job => {
        const c = evaluateJobCollection({
          saleAmount: job.sale_amount,
          ...collectionInvoiceFields(invoiceTaxByJob.get(job.id)),
          payments: paymentsByJob[job.id] || [],
          allowCloseWithBalance: job.allow_close_with_balance,
          closeBalanceBy: job.close_balance_by,
        })
        if (!c.paidInFull && c.remainingCents > 0) {
          outstandingPayments = (outstandingPayments ?? 0) + c.remainingCents / 100
        }
      })
    }

    // Get jobs needing attention
    const today = await orgTodayYmd(supabase, profile.org_id)
    const threeDaysAgo = new Date()
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3)

    const { data: jobsWithIssues, error: attentionError } = await supabase
      .from('production_jobs')
      .select(`
        id,
        job_number,
        address_text,
        sale_amount,
        materials_status,
        materials_ordered_at,
        customer:customers(name)
      `)
      .eq('org_id', profile.org_id)
      .in('status', ['sold', 'materials', 'scheduled', 'in_progress'])
      .limit(20)

    // Get work orders for these jobs
    const jobIds = jobsWithIssues?.map(j => j.id) || []
    
    const { data: workOrders, error: workOrderError } = await supabase
      .from('work_orders')
      .select('job_id, status, scheduled_date')
      .in('job_id', jobIds)
      .not('status', 'in', '("completed","cancelled")')
    if (attentionError || workOrderError) throw new Error(`jobs needing attention: ${(attentionError || workOrderError)!.message}`)

    // Materials ordered 3+ days ago and still not delivered (job-level delivery status).
    const resolvedOldOrders = (materialsPolicy === 'off' ? [] : jobsWithIssues || [])
      .filter(
        (job: any) =>
          job.materials_status === 'ordered' &&
          job.materials_ordered_at &&
          new Date(job.materials_ordered_at).getTime() < threeDaysAgo.getTime()
      )
      .map((job: any) => ({ job_id: job.id as string }))

    // Get payments for these jobs (money: only for viewers with job financials)
    const { data: jobPayments } = showMoney
      ? await supabase.from('job_payments').select('job_id, amount_cents').in('job_id', jobIds)
      : { data: [] as { job_id: string; amount_cents: number | null }[] }

    const paymentsByJob: Record<string, number> = {}
    jobPayments?.forEach(p => {
      paymentsByJob[p.job_id] = (paymentsByJob[p.job_id] || 0) + (p.amount_cents || 0)
    })

    const workOrdersByJob: Record<string, any[]> = {}
    workOrders?.forEach(wo => {
      if (!workOrdersByJob[wo.job_id]) workOrdersByJob[wo.job_id] = []
      workOrdersByJob[wo.job_id].push(wo)
    })

    const oldOrdersByJob = new Set(resolvedOldOrders?.map(o => o.job_id) || [])

    const jobsNeedingAttention = (jobsWithIssues || [])
      .map(job => {
        const issues: string[] = []
        const customer = Array.isArray(job.customer) ? job.customer[0] : job.customer

        // Check for overdue work orders
        const jobWOs = workOrdersByJob[job.id] || []
        // A work order's due date is the day it is scheduled (as in the open list below), by the company's calendar.
        const hasOverdueWO = jobWOs.some(wo => wo.scheduled_date && wo.scheduled_date < today)
        if (hasOverdueWO) issues.push('Overdue work order')
        else if (jobWOs.length > 0) issues.push('Open work order')

        // Check for old material orders
        if (materialsStep && oldOrdersByJob.has(job.id)) {
          issues.push('Material ordered 3+ days')
        }

        // Check for overdue payments (if job is complete but not fully paid)
        const saleAmountCents = Math.round((job.sale_amount || 0) * 100)
        const paidCents = paymentsByJob[job.id] || 0
        if (showMoney && saleAmountCents > 0 && paidCents < saleAmountCents * 0.5) {
          issues.push('Payment needed')
        }

        return {
          id: job.id,
          job_number: job.job_number,
          address_text: job.address_text,
          customer_name: customer?.name || 'Unknown',
          issues,
        }
      })
      .filter(job => job.issues.length > 0)
      .slice(0, 5)

    // Recent material costs from the job cost ledger (only for a company that has job costs; null = the card is not drawn).
    const formattedRecentOrders = !(await isOrgFeatureOn(profile.org_id, 'jobCosts')) ? null : (
      await loadRecentJobCostLines(supabase, profile.org_id, { costType: 'material', limit: 10 })
    ).map((line) => ({
      id: line.id,
      job_id: line.job_id,
      job_number: line.job?.job_number || 'Unknown',
      customer_name: line.job?.customer_name || '',
      description: line.description,
      supplier: null,
      amount: showMoney ? line.amount : null,
      created_at: line.created_at,
    }))

    // Get open work orders
    const { data: openWOs } = await supabase
      .from('work_orders')
      .select(`
        id,
        job_id,
        work_type:work_order_type,
        assigned_at:created_at,
        due_date:scheduled_date,
        job:production_jobs(job_number),
        sub:sub_contractors!work_orders_assigned_sub_id_fkey(company_name)
      `)
      .eq('org_id', profile.org_id)
      // Service-plan visits are a schedule, not open work orders (they have their own Visits list).
      .neq('work_order_type', SERVICE_VISIT_TYPE)
      .not('status', 'in', '("completed","cancelled")')
      .order('created_at', { ascending: false })
      .limit(8)

    const formattedWorkOrders = (openWOs || []).map(wo => {
      const job = Array.isArray(wo.job) ? wo.job[0] : wo.job
      const sub = Array.isArray(wo.sub) ? wo.sub[0] : wo.sub
      return {
        id: wo.id,
        job_id: wo.job_id,
        job_number: job?.job_number || 'Unknown',
        sub_name: sub?.company_name || null,
        work_type: wo.work_type || 'Work Order',
        assigned_at: wo.assigned_at,
        // Same rule as the job issues above: past the company's today.
        is_overdue: wo.due_date ? wo.due_date < today : false,
      }
    })

    return NextResponse.json({
      stats: {
        activeJobs: activeJobsCount || 0,
        openWorkOrders: openWorkOrdersCount || 0,
        pendingMaterials: materialsStep ? resolvedPendingMaterialsCount : 0,
        materialsStep,
        outstandingPayments,
      },
      jobsNeedingAttention,
      recentOrders: formattedRecentOrders,
      openWorkOrders: formattedWorkOrders,
    })
  } catch (error: any) {
    console.error('Ops dashboard error:', error)
    return NextResponse.json({ error: error?.message || 'Failed to load dashboard' }, { status: 500 })
  }
}
