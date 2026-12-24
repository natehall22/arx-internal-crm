import { z } from 'zod'

import { jobHiddenFrom } from '@/lib/category-scope'
import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import { resolveOpsAccess } from '@/lib/ops-access'
import { orgDb } from '@/lib/supabase/org-db'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { isFieldRole } from '@/lib/threads/visibility'
import { ID, ToolError, type McpTool, type ToolContext } from '@/lib/ai-connector/tools/types'
import { AGREEMENTS_NOTE, agreementsForAi, mayListAgreements } from '@/lib/ai-connector/tools/agreements'
import { loadDealContractUploads } from '@/lib/contracts/signed-agreements'
import { findJobSignedAgreementRows } from '@/lib/job-contract'
import { resolveJobOpportunityId, resolveJobProposalId } from '@/lib/job-sold-scope'
import { canOpenDeal } from '@/lib/threads/api'
import { loadDeal } from '@/lib/threads/get-thread'
import { filterJobsForPerson } from '@/lib/closer-scope'

/** Job board access, never for field roles — the same doors as the Jobs pages. */
async function jobAccess(ctx: ToolContext) {
  const [ops, viewer] = await Promise.all([resolveOpsAccess(ctx.admin, ctx.userId, ctx.profile), resolveThreadViewer(ctx.admin, ctx.profile)])
  if (!ops.canJobBoard || isFieldRole(viewer)) throw new ToolError('denied')
  return { ops, viewer }
}

const summarySchema = z.object({ job_id: z.string().regex(ID) }).strict()

export const getJobSummary: McpTool = {
  name: 'get_job_summary',
  title: 'Get a job summary',
  description: `One job: number, status, address, customer, dates, crews and its signed agreements (installation / repair, with signer, signed date and a PDF link the person opens in the CRM). ${AGREEMENTS_NOTE} The sale amount and agreement prices are included only for people who may see job money.`,
  inputSchema: { type: 'object', properties: { job_id: { type: 'string', description: 'Job id from find_job' } }, required: ['job_id'], additionalProperties: false },
  schema: summarySchema,
  readOnly: true,
  async run(ctx, args: z.infer<typeof summarySchema>) {
    const { ops, viewer } = await jobAccess(ctx)
    const db = orgDb(ctx.admin, ctx.orgId)
    const { data: job } = await db.from('production_jobs').select('id, job_number, status, customer_id, address_text, scheduled_date, sale_date, completed_at, materials_status, sale_amount, project_id, linked_proposal_id, accepted_proposal_id').eq('id', args.job_id).maybeSingle()
    if (!job) throw new ToolError('not_found')
    // Outside the person's work categories answers exactly like a job that does not exist.
    if (await jobHiddenFrom(ctx.admin, ctx.profile, args.job_id)) throw new ToolError('not_found')
    const j = job as Record<string, unknown>
    let customerName: string | null = null
    if (typeof j.customer_id === 'string') {
      const { data: c } = await db.from('customers').select('name').eq('id', j.customer_id).maybeSingle()
      customerName = (c as { name?: string | null } | null)?.name ?? null
    }
    // No materials step on this job (switch off, or nothing sold needs ordering): say so instead of a misleading "not_ordered".
    const { loadMaterialsNeedByIds } = await import('@/lib/job-materials-need')
    const { jobHasMaterialsStep } = await import('@/lib/job-materials-state')
    const materialsStep = jobHasMaterialsStep(await loadMaterialsNeedByIds(ctx.admin, ctx.orgId, [args.job_id]), args.job_id)
    const { data: wos } = await db.from('work_orders').select('id, trade, status, scheduled_date, work_order_type').eq('job_id', args.job_id).neq('work_order_type', 'service_visit').order('scheduled_date').limit(20)
    // Signed agreements: the job page's rule (proposal → opportunity → completed contracts, lib/job-contract.ts), only for
    // people the CRM lets open a signed contract PDF (resolveSignedDocBarred). Barred → no key at all. Prices follow sale_amount.
    // The job door above already refuses sales-doc-barred people (isFieldRole counts pricingBarred), so this gate is
    // defence-in-depth here; it is unit-tested directly.
    let agreements: Record<string, unknown> = {}
    const agreementIds: string[] = []
    if (await mayListAgreements(ctx)) {
      const anchors = j as { customer_id?: string | null; project_id?: string | null; linked_proposal_id?: string | null; accepted_proposal_id?: string | null; address_text?: string | null }
      const proposalId = await resolveJobProposalId(ctx.admin, ctx.orgId, anchors)
      // The resolver's last leg is an address match, which can land on ANOTHER customer's deal at the same address. Resolve
      // without it first; take the address leg only when the job has a customer to match against.
      let opportunityId = await resolveJobOpportunityId(ctx.admin, ctx.orgId, proposalId, anchors.project_id ?? null, null)
      if (!opportunityId && anchors.customer_id) opportunityId = await resolveJobOpportunityId(ctx.admin, ctx.orgId, proposalId, anchors.project_id ?? null, anchors.address_text ?? null)
      let dealOk = true
      if (opportunityId) {
        // The deal must belong to this job's customer, and pass the person's own deal + category scope (loadDeal / canOpenDeal).
        const deal = await loadDeal(ctx.admin, ctx.orgId, opportunityId, viewer.categoryScope)
        dealOk = !!deal && canOpenDeal(viewer, deal) && (!anchors.customer_id || deal.customer_id === anchors.customer_id)
      }
      if (!dealOk) {
        agreements = { agreements_note: 'No signed agreement could be matched to this job and its customer here; look the customer up with get_customer.' }
      } else {
        const [signed, uploads] = await Promise.all([
          findJobSignedAgreementRows(ctx.admin, ctx.orgId, { proposalId, opportunityId }),
          loadDealContractUploads(ctx.admin, ctx.orgId, opportunityId ? [opportunityId] : []),
        ])
        if (signed && uploads) {
          agreements = await agreementsForAi(ctx, signed, uploads, { withMoney: ops.canViewJobFinancials })
          agreementIds.push(...(opportunityId ? [opportunityId] : []), ...signed.map((a) => a.id), ...uploads.map((u) => u.id))
        } else {
          agreements = { agreements_note: 'Signed agreements could not be loaded right now; this does not mean there are none.' }
        }
      }
    }
    return {
      data: {
        job: {
          id: j.id,
          job_number: j.job_number,
          status: j.status,
          customer_id: j.customer_id ?? null,
          customer_name: wrapUntrusted(customerName, 200),
          address: wrapUntrusted(j.address_text, 300),
          scheduled_date: j.scheduled_date ?? null,
          sale_date: j.sale_date ?? null,
          completed_at: j.completed_at ?? null,
          materials_status: materialsStep ? j.materials_status ?? null : 'none_needed',
          ...(ops.canViewJobFinancials ? { sale_amount: j.sale_amount ?? null } : {}),
        },
        crews: ((wos ?? []) as Array<Record<string, unknown>>).map((w) => ({ id: w.id, trade: w.trade, status: w.status, scheduled_date: w.scheduled_date })),
        ...agreements,
      },
      recordIds: [args.job_id, ...agreementIds],
      customerRecords: [typeof j.customer_id === 'string' ? j.customer_id : `job:${args.job_id}`],
    }
  },
}

const scheduleSchema = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict()

export const listSchedule: McpTool = {
  name: 'list_schedule',
  title: 'List the install schedule',
  description: 'Jobs scheduled for install between two dates (YYYY-MM-DD, at most 62 days apart), earliest first. Up to 100 jobs.',
  inputSchema: {
    type: 'object',
    properties: { from: { type: 'string', description: 'First day, YYYY-MM-DD' }, to: { type: 'string', description: 'Last day, YYYY-MM-DD' } },
    required: ['from', 'to'],
    additionalProperties: false,
  },
  schema: scheduleSchema,
  readOnly: true,
  async run(ctx, args: z.infer<typeof scheduleSchema>) {
    await jobAccess(ctx)
    const days = (Date.parse(args.to) - Date.parse(args.from)) / 86_400_000
    if (!Number.isFinite(days) || days < 0 || days > 62) throw new ToolError('bad_input', 'Pick a range of up to 62 days.')
    const { data } = await orgDb(ctx.admin, ctx.orgId)
      .from('production_jobs')
      .select('id, customer_id, job_number, status, address_text, scheduled_date')
      .gte('scheduled_date', args.from)
      .lte('scheduled_date', args.to)
      .neq('status', 'cancelled')
      .order('scheduled_date')
      .limit(100)
    const rows = await filterJobsForPerson(ctx.admin, ctx.profile, (data ?? []) as Array<{ id: string; customer_id: string | null } & Record<string, unknown>>)
    return { data: { jobs: rows.map((r) => ({ id: r.id, job_number: r.job_number, status: r.status, scheduled_date: r.scheduled_date, address: wrapUntrusted(r.address_text, 300) })) }, recordIds: rows.map((r) => String(r.id)), customerRecords: rows.map((r) => r.customer_id ?? `job:${r.id}`) }
  },
}
