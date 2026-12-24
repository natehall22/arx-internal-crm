import { z } from 'zod'

import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import { loadCustomerForCaller } from '@/lib/customer-file/customer-read'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { loadCustomerProperties } from '@/lib/properties-db'
import { orgDb } from '@/lib/supabase/org-db'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { isFieldRole } from '@/lib/threads/visibility'
import { ownCustomerIds } from '@/lib/ai-connector/tools/contact-scope'
import { AGREEMENTS_NOTE, agreementsForAi, mayListAgreements } from '@/lib/ai-connector/tools/agreements'
import { loadDealContractUploads, loadDealSignedAgreements } from '@/lib/contracts/signed-agreements'
import { canOpenDeal } from '@/lib/threads/api'
import { dealRefsFor } from '@/lib/threads/get-thread'
import { ID, ToolError, type McpTool } from '@/lib/ai-connector/tools/types'
import { filterJobsForPerson, otherWorkLinesOn, ownScopeOfViewer } from '@/lib/closer-scope'

const schema = z.object({ customer_id: z.string().regex(ID) }).strict()

export const getCustomer: McpTool = {
  name: 'get_customer',
  title: 'Get a customer',
  description: `One customer: contact details, properties (addresses), their jobs and their signed agreements (installation / repair, with signer, signed date and a PDF link the person opens in the CRM). ${AGREEMENTS_NOTE} Gate codes and access notes are never included.`,
  inputSchema: { type: 'object', properties: { customer_id: { type: 'string', description: 'Customer id from find_customer' } }, required: ['customer_id'], additionalProperties: false },
  schema,
  readOnly: true,
  async run(ctx, args: z.infer<typeof schema>) {
    // Same rule as the customer page API: customer-records access, and reps only see customers they own a deal or project for.
    const read = await loadCustomerForCaller(ctx.admin, ctx.profile, args.customer_id)
    if (!read.ok) throw new ToolError('not_found')
    // Setters / canvassers read only customers that are their own work.
    const own = await ownCustomerIds(ctx, [args.customer_id])
    if (own && !own.has(args.customer_id)) throw new ToolError('not_found')
    const c = read.customer as Record<string, unknown>
    const viewer = await resolveThreadViewer(ctx.admin, ctx.profile)
    const access = await resolveCustomerAccess(ctx.admin, viewer, args.customer_id)
    const props = access?.read ? await loadCustomerProperties(ctx.admin, ctx.orgId, args.customer_id, { accessNotes: false }) : { ready: false, properties: [] }

    // Jobs are production data: job-board people only, never field roles (setters, canvassers, inside sales).
    let jobs: Array<Record<string, unknown>> = []
    if (viewer.jobBoard && !isFieldRole(viewer)) {
      const { data } = await orgDb(ctx.admin, ctx.orgId).from('production_jobs').select('id, customer_id, job_number, status, scheduled_date').eq('customer_id', args.customer_id).order('created_at', { ascending: false }).limit(20)
      // A job whose own category is outside the person's limit is left out even when its customer is inside it.
      jobs = (await filterJobsForPerson(ctx.admin, ctx.profile, (data ?? []) as Array<{ id: string; customer_id: string | null } & Record<string, unknown>>)).map(({ customer_id: _c, ...rest }) => rest)
    }
    const otherWork = await otherWorkLinesOn(ctx.admin, ownScopeOfViewer(viewer), args.customer_id)
    // Signed agreements: only for people the CRM lets open a signed contract (resolveSignedDocBarred, the PDF route's gate),
    // and only on deals of this customer they may open (canOpenDeal, the Customer File's deal rule). Barred → no key at all,
    // so the answer never reads as "this customer has no agreement". No money here (get_customer has no job-money rule).
    let agreements: Record<string, unknown> = {}
    const agreementIds: string[] = []
    if (await mayListAgreements(ctx)) {
      const { data: deals } = await orgDb(ctx.admin, ctx.orgId).from('opportunities').select('id, owner_user_id, setter_user_id').eq('customer_id', args.customer_id).limit(100)
      const dealRows = (deals ?? []) as Array<{ id: string; owner_user_id: string | null; setter_user_id: string | null }>
      const refs = await dealRefsFor(ctx.admin, ctx.orgId, dealRows.map((d) => d.id))
      const dealIds = dealRows.filter((d) => canOpenDeal(viewer, refs.get(d.id) ?? { owner_user_id: d.owner_user_id, setter_user_id: d.setter_user_id })).map((d) => d.id)
      const [signed, uploads] = await Promise.all([loadDealSignedAgreements(ctx.admin, ctx.orgId, dealIds), loadDealContractUploads(ctx.admin, ctx.orgId, dealIds)])
      if (signed && uploads) {
        agreements = await agreementsForAi(ctx, signed, uploads, { withMoney: false })
        agreementIds.push(...dealIds, ...signed.map((a) => a.id), ...uploads.map((u) => u.id))
      } else {
        agreements = { agreements_note: 'Signed agreements could not be loaded right now; this does not mean there are none.' }
      }
    }
    return {
      data: {
        customer: {
          id: c.id,
          name: wrapUntrusted(c.name, 200),
          email: c.email ?? null,
          phone: c.phone ?? null,
          address: wrapUntrusted(c.address_text, 300),
          created_at: c.created_at ?? null,
        },
        properties: props.properties.slice(0, 20).map((p) => ({ id: p.id, label: wrapUntrusted(p.label, 80), address: wrapUntrusted(p.address_text, 300) })),
        jobs,
        // Closers: other reps' work on this customer, exists only (kind of work; no id, amount, status or file).
        ...(otherWork.length ? { other_work: otherWork } : {}),
        ...agreements,
      },
      recordIds: [args.customer_id, ...jobs.map((j) => String(j.id)), ...agreementIds],
      customerRecords: [args.customer_id],
    }
  },
}
