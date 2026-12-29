import { outsidePayers } from '@/lib/funding/invoice-payer'
import { jobHiddenFrom } from '@/lib/category-scope'
import { isTimeAndMaterialsJob, syncTimeAndMaterialsCommissionBase } from '@/lib/job-commission-base'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { 
  createInvoiceForJob, 
  getInvoicesForJob,
  createDepositInvoiceV2,
  createFinalInvoice,
  createCustomAmountInvoice,
  getDepositInfo,
  canVoidPaidInvoices,
  InvoiceCoverError,
} from '@/lib/invoices'
import { loadBatchNumbers } from '@/lib/service-billing-db'
import { loadInvoiceOwed } from '@/lib/invoice-balance'
import type { JobInvoice } from '@/lib/types/invoices'
import { LotPoRequiredError } from '@/lib/lot-jobs'
import { BILL_FROM_PLAN, jobsWithFundingPlan } from '@/lib/funding/plan-db'
import { checkLeftoverPick, invoiceLotWork, type LeftoverPick } from '@/lib/lot-work-db'

// GET - List all invoices for a job
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })

    const adminClient = createServiceClient()

    if (!(await callerCanAccessJobBilling(adminClient, profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Verify job exists and belongs to user's org
    const { data: job } = await adminClient
      .from('production_jobs')
      .select('id')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (!job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const invoices = await getInvoicesForJob(adminClient, params.id)
    // The ones a bank or investor pays: whose name and email the card uses instead of the client's.
    const billedTo = Object.fromEntries(Array.from(await outsidePayers(adminClient, profile.org_id, invoices.map((i: { id: string }) => i.id)), ([id, p]) => [id, { name: p.name, email: p.email }]))
    const depositInfo = await getDepositInfo(adminClient, params.id)
    // The job's customer PO (editable on the card) and the master invoice each invoice is grouped under, if any.
    const { data: poRow } = await adminClient.from('production_jobs').select('customer_po').eq('id', params.id).eq('org_id', profile.org_id).maybeSingle()
    const batchNumbers = Object.fromEntries(await loadBatchNumbers(adminClient, profile.org_id, invoices.map((i: { batch_id?: string | null }) => i.batch_id)))
    // What each owes by THE balance rule (lib/invoice-balance.ts): the card shows "Paid (job collected)" instead of "Sent" at $0.
    const owedMap = await loadInvoiceOwed(adminClient, profile.org_id, invoices as JobInvoice[])
    const owed = Object.fromEntries(Array.from(owedMap).map(([id, o]) => [id, o.balanceCents]))
    return NextResponse.json({ invoices, billedTo, depositInfo, customerPo: (poRow as { customer_po?: string | null } | null)?.customer_po ?? null, batchNumbers, owed, canVoidPaid: await canVoidPaidInvoices(adminClient, params.id), ...((await jobsWithFundingPlan(adminClient, profile.org_id, [params.id])).size > 0 ? { fundingPlan: true } : {}) })

  } catch (error) {
    console.error('Error in GET /api/ops/jobs/[id]/invoices:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST - Create a new invoice for a job
export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })

    const adminClient = createServiceClient()

    if (!(await callerCanAccessJobBilling(adminClient, profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Verify job exists and belongs to user's org
    const { data: job } = await adminClient
      .from('production_jobs')
      .select('id')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (!job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const body = await request.json()
    const { invoice_kind = 'standard', amount_cents: rawAmountCents, line_description: rawLineDescription } = body

    // A job billed by the hour owes its hours (Hours to bill), not the estimate: deposit / final / "job total" invoices
    // would bill the estimate on top of the hours. Extras (materials, a dump fee) go on a custom-amount invoice.
    const hourly = await isTimeAndMaterialsJob(adminClient, profile.org_id, params.id)
    if (hourly && invoice_kind !== 'custom') {
      return NextResponse.json({ error: 'This job is billed by the hour — bill hours from Hours to bill; use a custom amount for extras' }, { status: 409 })
    }

    // A job with a funding plan is billed line by line from it: "Final" would bill the money the bank still holds.
    if (['deposit', 'final', 'standard'].includes(invoice_kind) && (await jobsWithFundingPlan(adminClient, profile.org_id, [params.id])).size > 0) {
      return NextResponse.json({ error: BILL_FROM_PLAN, code: 'funding_plan' }, { status: 409 })
    }

    // A builder's lot: bill every un-invoiced work line as ONE invoice (needs the builder's PO # first).
    if (invoice_kind === 'lot_work') {
      // "Bill leftover from PO": only the picked lines, at the billed quantity, with a required staff-only note.
      let pick: LeftoverPick | null = null
      if (body.line_ids !== undefined) {
        const parsed = checkLeftoverPick(body)
        if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
        pick = parsed.value
      }
      const made = await invoiceLotWork(adminClient, profile.org_id, profile.id, params.id, pick)
      return made.ok ? NextResponse.json({ success: true, invoice: made.invoice }) : NextResponse.json({ error: made.error }, { status: made.status })
    }

    let invoice
    // One key per opening of the Create invoice sheet (a double click makes one invoice) and, to bill a job whose invoices
    // already cover its contract, the reason ("Bill again anyway"; kept on the invoice and in the job's history).
    const createOpts = {
      requestKey: typeof body.request_key === 'string' && body.request_key.trim() ? `create-inv:${params.id}:${body.request_key.trim()}`.slice(0, 120) : null,
      billAgainReason: typeof body.bill_again_reason === 'string' ? body.bill_again_reason.trim().slice(0, 500) || null : null,
    }

    switch (invoice_kind) {
      case 'deposit':
        invoice = await createDepositInvoiceV2(adminClient, params.id, profile.id, createOpts)
        break

      case 'final':
        invoice = await createFinalInvoice(adminClient, params.id, profile.id, createOpts)
        break

      case 'custom': {
        const amountCents =
          typeof rawAmountCents === 'number'
            ? Math.round(rawAmountCents)
            : Math.round(parseFloat(String(rawAmountCents ?? '')))
        const lineDescription =
          typeof rawLineDescription === 'string' ? rawLineDescription : undefined
        if (!Number.isFinite(amountCents) || amountCents <= 0) {
          return NextResponse.json(
            { error: 'Valid amount_cents greater than zero is required' },
            { status: 400 }
          )
        }
        invoice = await createCustomAmountInvoice(
          adminClient,
          params.id,
          profile.id,
          amountCents,
          lineDescription,
          // The estimate is not a cap on a job billed by the hour.
          hourly ? { noContractCap: true } : undefined
        )
        break
      }

      case 'standard':
      default:
        invoice = await createInvoiceForJob(adminClient, params.id, profile.id, true /* default from job total */, createOpts)
        break
    }

    if (hourly) await syncTimeAndMaterialsCommissionBase(adminClient, profile.org_id, params.id)
    return NextResponse.json({ success: true, invoice })

  } catch (error) {
    if (error instanceof LotPoRequiredError) return NextResponse.json({ error: error.message }, { status: 409 })
    // A covered job / a second deposit invoice: a normal answer, not a 500. `code` lets the sheet offer "Bill again anyway".
    if (error instanceof InvoiceCoverError) return NextResponse.json({ error: error.message, code: error.code, covered_cents: error.coveredCents, sale_cents: error.saleCents }, { status: 409 })
    console.error('Error in POST /api/ops/jobs/[id]/invoices:', error)
    const message = error instanceof Error ? error.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
