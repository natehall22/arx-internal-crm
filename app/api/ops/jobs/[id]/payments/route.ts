import { ALL_PAYMENT_PAYERS, ALL_PAYMENT_TYPES } from '@/lib/payment-options'
import { loadPaymentOptions } from '@/lib/payment-options-server'
import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import type { JobPayment, JobPaymentSummary } from '@/lib/types/job-payments'
import { JOB_COLLECTION_COLUMNS } from '@/lib/job-collection'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { buildJobPaymentSummary, formatCurrency } from '@/lib/job-payments'
import { recordJobPayment } from '@/lib/job-payment-record'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { loadInvoiceDue } from '@/lib/invoice-balance'
import { jobDefaultPayer, loadOpenJobInvoices } from '@/lib/job-open-invoices'

// GET - Get all payments for a job with summary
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
    const { data: job, error: jobError } = await adminClient
      .from('production_jobs')
      .select(`id, job_source, ${JOB_COLLECTION_COLUMNS}`)
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (jobError || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    // Fetch payments
    const { data: payments, error: paymentsError } = await adminClient
      .from('job_payments')
      .select('*')
      .eq('job_id', params.id)
      .order('paid_at', { ascending: true })

    if (paymentsError) {
      console.error('Error fetching payments:', paymentsError)
      return NextResponse.json({ error: 'Failed to fetch payments' }, { status: 500 })
    }

    const invoiceTax = await loadJobInvoiceFacts(adminClient, [params.id])
    const summary: JobPaymentSummary = buildJobPaymentSummary(
      { ...(job as unknown as Parameters<typeof buildJobPaymentSummary>[0]), invoice_tax_cents: invoiceTax.get(params.id)?.taxCents ?? 0, tm_invoiced_cents: collectionInvoiceFields(invoiceTax.get(params.id)).timeAndMaterialsInvoicedCents, tm_pending: collectionInvoiceFields(invoiceTax.get(params.id)).timeAndMaterialsPending },
      (payments || []) as JobPayment[]
    )

    summary.payment_options = await loadPaymentOptions(adminClient, profile.org_id)
    summary.invoice_due = await loadInvoiceDue(adminClient, profile.org_id, params.id)
    // Left out when it can't be read: the form then asks nothing, and saving a payment (below) asks when there are two or more.
    summary.default_payer = jobDefaultPayer((job as unknown as { job_source?: string | null }).job_source)
    summary.open_invoices = await loadOpenJobInvoices(adminClient, profile.org_id, params.id).catch((e) => {
      console.error('open invoices not read', params.id, (e as Error).message)
      return undefined
    })
    return NextResponse.json(summary)

  } catch (error) {
    console.error('Error in GET /api/ops/jobs/[id]/payments:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST - Add a new payment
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

    const body = await request.json()
    const { paid_at, amount_cents, payment_type, method, payer, note } = body

    // Validate required fields
    if (!paid_at || amount_cents === undefined || !payment_type || !method || !payer) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }
    if (!ALL_PAYMENT_TYPES.includes(payment_type) || !ALL_PAYMENT_PAYERS.includes(payer)) {
      return NextResponse.json({ error: 'Pick a payment type and payer from the list' }, { status: 400 })
    }
    // Only what this company is offered (its industry, the Insurance feature, and whether the database takes the newer values).
    const offered = await loadPaymentOptions(adminClient, profile.org_id)
    if (!offered.types.includes(payment_type) || !offered.payers.includes(payer)) {
      return NextResponse.json({ error: 'That payment type or payer is not available for this company' }, { status: 400 })
    }

    // Per form opening (AddPaymentModal), namespaced to this job: a double tap or retry records once.
    const idempotencyKey = typeof body.idempotency_key === 'string' && body.idempotency_key.trim() ? `office-pay:${params.id}:${body.idempotency_key.trim()}`.slice(0, 120) : null

    // Where the money goes. One open invoice (or none): it goes there, as always. Two or more: the person picks, never the app.
    // `invoice_ids` = their pick; an empty list = no invoice yet, the money stays on the job.
    if (body.invoice_ids !== undefined && !(Array.isArray(body.invoice_ids) && body.invoice_ids.every((x: unknown) => typeof x === 'string'))) {
      return NextResponse.json({ error: 'Pick which invoice this payment goes to' }, { status: 400 })
    }
    const picked: string[] | undefined = body.invoice_ids
    // What this payment should put on invoices, from what they could take just before it was saved. Null on a retry.
    let expected: number | null = null
    if (Number(amount_cents) > 0) {
      // A retry of a payment already saved skips the check: its own invoices may be paid by now. The writer only finishes it.
      // org-scope-ok: jobHiddenFrom checked the job above and recordJobPayment refuses another company's; this only looks for this job's own key
      const { data: saved } = idempotencyKey ? await adminClient.from('job_payments').select('id').eq('job_id', params.id).eq('idempotency_key', idempotencyKey).maybeSingle() : { data: null }
      if (!saved) {
        const open = await loadOpenJobInvoices(adminClient, profile.org_id, params.id)
        if (!picked && open.length > 1) {
          return NextResponse.json({ error: 'This job has more than one open invoice. Refresh the page, then pick which one this payment goes to.', open_invoices: open }, { status: 409 })
        }
        if (picked?.some((x) => !open.some((o) => o.id === x))) {
          return NextResponse.json({ error: 'One of those invoices was just paid or changed. Nothing was saved. Pick again.', open_invoices: open }, { status: 409 })
        }
        const room = open.filter((o) => !picked || picked.includes(o.id)).reduce((t, o) => t + o.openCents, 0)
        expected = Math.min(Number(amount_cents), room)
      }
    }

    // The one job payment writer (append-only; outbox, payment email and the time & materials commission sync inside). It checks the job is this company's.
    const result = await recordJobPayment(adminClient, {
      orgId: profile.org_id,
      jobId: params.id,
      paidAt: paid_at,
      amountCents: amount_cents,
      paymentType: payment_type,
      method,
      payer,
      note: note || null,
      createdBy: profile.id,
      idempotencyKey,
      ...(picked ? { applyToInvoiceIds: picked } : {}),
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    const payment = result.payment

    // The payment is saved even when an invoice could not take all of it (someone else paid it a moment ago): say so.
    const notice = expected ? await lessThanExpected(adminClient, payment.id, expected) : null
    return NextResponse.json({ success: true, payment, ...(notice ? { notice } : {}) })

  } catch (error) {
    console.error('Error in POST /api/ops/jobs/[id]/payments:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Less of the payment reached its invoice than there was room for when it was saved. */
async function lessThanExpected(admin: ReturnType<typeof createServiceClient>, paymentId: string, expected: number): Promise<string | null> {
  const { data, error } = await admin.from('invoice_payments').select('applied_cents').eq('job_payment_id', paymentId)
  if (error) return 'The payment is saved on the job. Refresh the page and check the invoice it was for.'
  const got = ((data ?? []) as Array<{ applied_cents: number }>).reduce((t, a) => t + a.applied_cents, 0)
  if (got >= expected) return null
  return `The payment is saved, but only ${formatCurrency(got)} of it went on an invoice, not ${formatCurrency(expected)}. The rest is on the job. Refresh the page and check the invoice.`
}
