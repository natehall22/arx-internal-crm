import { ALL_PAYMENT_PAYERS, ALL_PAYMENT_TYPES } from '@/lib/payment-options'
import { loadPaymentOptions } from '@/lib/payment-options-server'
import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import type { JobPayment, JobPaymentSummary } from '@/lib/types/job-payments'
import { JOB_COLLECTION_COLUMNS } from '@/lib/job-collection'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { buildJobPaymentSummary } from '@/lib/job-payments'
import { recordJobPayment } from '@/lib/job-payment-record'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { loadInvoiceDue } from '@/lib/invoice-balance'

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
      .select(`id, ${JOB_COLLECTION_COLUMNS}`)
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
      // Per form opening (AddPaymentModal), namespaced to this job: a double tap or retry records once.
      idempotencyKey: typeof body.idempotency_key === 'string' && body.idempotency_key.trim() ? `office-pay:${params.id}:${body.idempotency_key.trim()}`.slice(0, 120) : null,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    const payment = result.payment

    return NextResponse.json({ success: true, payment })

  } catch (error) {
    console.error('Error in POST /api/ops/jobs/[id]/payments:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
