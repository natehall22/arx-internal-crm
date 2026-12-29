import { outsidePayerOf } from '@/lib/funding/invoice-payer'
import { invoiceInScope, recordHiddenFrom } from '@/lib/category-scope'
import { isTimeAndMaterialsJob, syncTimeAndMaterialsCommissionBase } from '@/lib/job-commission-base'
import { invoiceHasBilledHours } from '@/lib/hourly-billing-db'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import {
  findOrgInvoice,
  getInvoiceWithDetails,
  addInvoiceItem,
  updateInvoiceItem,
  deleteInvoiceItem,
  voidInvoice,
  voidLeftovers,
  InvoiceMoneyConfirm,
  InvoiceRefusal,
  duplicateInvoiceAsDraft,
  recordCustomerInvoicePayment,
  CUSTOMER_PAYMENT_METHODS,
  type CustomerPaymentMethod,
} from '@/lib/invoices'
import { sendCustomerInvoiceOnline } from '@/lib/online-payments/autopay'
import { recordJobInvoicePayment } from '@/lib/job-invoice-payment'
import { loadInvoicePayers } from '@/lib/job-open-invoices'
import { loadPaymentOptions } from '@/lib/payment-options-server'
import type { PaymentPayer } from '@/lib/types/job-payments'
import { loadInvoiceOnlineSummary } from '@/lib/online-payments/summary'
import type { JobInvoice } from '@/lib/types/invoices'
import { normalizeCustomerPo } from '@/lib/invoice-batch'
import { defaultTaxRates } from '@/lib/sales-tax'
import { loadOrgSalesTax } from '@/lib/sales-tax-server'

// GET - Get invoice with all details
export async function GET(
  request: Request,
  { params }: { params: { invoiceId: string } }
) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    if (!(await callerCanAccessJobBilling(adminClient, profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (await recordHiddenFrom(adminClient, profile, params.invoiceId, invoiceInScope)) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    const invoiceCheck = await findOrgInvoice(adminClient, params.invoiceId, profile.org_id)
    if (!invoiceCheck) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    }

    const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId)
    // Taxable box on lines only when this company charges sales tax with rates (lib/sales-tax.ts).
    const salesTax = await loadOrgSalesTax(adminClient, profile.org_id)
    // canMarkPaid: every invoice is paid right on the invoice (record_payment); a job invoice also records the job payment.
    const online = await loadInvoiceOnlineSummary(adminClient, profile.org_id, params.invoiceId)
    const outside = await outsidePayerOf(adminClient, profile.org_id, params.invoiceId)
    return NextResponse.json({ invoice, billedTo: outside?.name ?? null, salesTaxOn: !!salesTax?.enabled && defaultTaxRates(salesTax).length > 0, canMarkPaid: true, online })

  } catch (error) {
    console.error('Error in GET /api/invoices/[invoiceId]:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH - Update invoice (add item, send, void, etc.)
export async function PATCH(
  request: Request,
  { params }: { params: { invoiceId: string } }
) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    if (!(await callerCanAccessJobBilling(adminClient, profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (await recordHiddenFrom(adminClient, profile, params.invoiceId, invoiceInScope)) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    const invoiceCheck = await findOrgInvoice(adminClient, params.invoiceId, profile.org_id)
    if (!invoiceCheck) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    }

    const body = await request.json()
    const { action } = body
    // A job billed by the hour: its commission base is what it was invoiced (lib/job-commission-base.ts) — re-sync after
    // any change to one of its invoices. Fixed-price jobs are left alone (the helper checks).
    const resyncBase = () => syncTimeAndMaterialsCommissionBase(adminClient, profile.org_id, invoiceCheck.job_id)
    // Hours on a job billed by the hour come only from Hours to bill (one approval per day) — never typed onto an invoice.
    const hoursOnHourlyJob = async (unit: unknown) =>
      unit === 'hour' && !!invoiceCheck.job_id && (await isTimeAndMaterialsJob(adminClient, profile.org_id, invoiceCheck.job_id))

    switch (action) {
      case 'add_item': {
        const { description, qty, unit_price_cents, sort_order, taxable, unit, service_date } = body
        if (!description || unit_price_cents === undefined) {
          return NextResponse.json({ error: 'description and unit_price_cents required' }, { status: 400 })
        }
        if (await hoursOnHourlyJob(unit)) {
          return NextResponse.json({ error: 'This job is billed by the hour — bill hours from Hours to bill' }, { status: 409 })
        }
        const item = await addInvoiceItem(adminClient, params.invoiceId, {
          description,
          qty,
          unit_price_cents,
          sort_order,
          taxable: taxable === true,
          // Hours (time & materials): qty = hours, unit_price_cents = rate; service_date = the day worked.
          ...(unit === 'hour' ? { unit: 'hour' as const } : {}),
          ...(typeof service_date === 'string' && service_date ? { service_date } : {}),
        })
        await resyncBase()
        const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId)
        return NextResponse.json({ success: true, item, invoice })
      }

      case 'update_item': {
        const { item_id, description, qty, unit_price_cents, sort_order, taxable } = body
        if (!item_id) {
          return NextResponse.json({ error: 'item_id required' }, { status: 400 })
        }
        const item = await updateInvoiceItem(adminClient, params.invoiceId, item_id, {
          description,
          qty,
          unit_price_cents,
          sort_order,
          ...(typeof taxable === 'boolean' ? { taxable } : {}),
        })
        await resyncBase()
        const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId)
        return NextResponse.json({ success: true, item, invoice })
      }

      case 'delete_item': {
        const { item_id } = body
        if (!item_id) {
          return NextResponse.json({ error: 'item_id required' }, { status: 400 })
        }
        await deleteInvoiceItem(adminClient, params.invoiceId, item_id)
        await resyncBase()
        const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId)
        return NextResponse.json({ success: true, invoice })
      }

      case 'send': {
        const { email } = body
        // Really emailed to the customer (lib/invoice-email.ts, the company's own From), for a job invoice and a service
        // invoice alike. With online payments on the email carries a pay link (and a card on file is charged first for an
        // invoice without a job). Email first, status second: a failed send leaves the invoice as it was.
        const current = await getInvoiceWithDetails(adminClient, params.invoiceId)
        if (!current) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
        // One document per master invoice: a house on a master invoice goes out with it (refused in sendCustomerInvoice / sendCustomerInvoiceOnline, on the row itself).
        const sent = await sendCustomerInvoiceOnline(adminClient, profile.org_id, current as JobInvoice, typeof email === 'string' ? email : null, profile.id)
        if (!sent.ok) return NextResponse.json({ error: sent.error }, { status: sent.status })
        // Issued now: a time & materials job's commission base counts it (drafts don't).
        if (invoiceCheck.job_id) await resyncBase()
        return NextResponse.json({ success: true, invoice: sent.invoice })
      }

      case 'record_payment': {
        // "Mark paid": a job invoice records the job payment AND applies it here in one step; an invoice without a job uses the customer-invoice writer.
        const { amount_cents, paid_at, method, note } = body
        if (invoiceCheck.job_id) {
          // Who paid: what the person said, else what the invoice knows (lib/job-open-invoices.ts). Unknown = refused, never assumed.
          const offered = (await loadPaymentOptions(adminClient, profile.org_id)).payers
          const payer = (body.payer ?? (await loadInvoicePayers(adminClient, profile.org_id, invoiceCheck.job_id, [params.invoiceId])).get(params.invoiceId)?.payer) as PaymentPayer | null
          if (!payer || !offered.includes(payer)) return NextResponse.json({ error: 'Pick who paid. Refresh the page if it does not ask you.' }, { status: 400 })
          const done = await recordJobInvoicePayment(adminClient, profile.org_id, { id: params.invoiceId, job_id: invoiceCheck.job_id, status: invoiceCheck.status }, {
            amountCents: Number(amount_cents),
            paidAt: typeof paid_at === 'string' ? paid_at : '',
            method: ((CUSTOMER_PAYMENT_METHODS as readonly string[]).includes(method) ? method : '') as CustomerPaymentMethod,
            payer,
            note: typeof note === 'string' ? note : null,
            createdBy: profile.id,
            idempotencyKey: typeof body.idempotency_key === 'string' && body.idempotency_key ? `invoice-pay:${params.invoiceId}:${body.idempotency_key}`.slice(0, 120) : null,
          })
          if (!done.ok) return NextResponse.json({ error: done.error }, { status: done.status })
          const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId) // recordJobPayment already re-syncs a time & materials commission base
          return NextResponse.json({ success: true, invoice })
        }
        const result = await recordCustomerInvoicePayment(adminClient, profile.org_id, params.invoiceId, {
          amountCents: Number(amount_cents),
          paidAt: typeof paid_at === 'string' ? paid_at : '',
          method: ((CUSTOMER_PAYMENT_METHODS as readonly string[]).includes(method) ? method : '') as CustomerPaymentMethod,
          note: typeof note === 'string' ? note : null,
          createdBy: profile.id,
        })
        if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
        const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId)
        return NextResponse.json({ success: true, invoice })
      }

      case 'void': {
        const { reason } = body
        if (!reason) {
          return NextResponse.json({ error: 'reason required' }, { status: 400 })
        }
        // Money on the invoice: the first call answers how much and asks; the confirmed one sends that amount back.
        const release = body.release_cents
        if (release !== undefined && !(Number.isInteger(release) && release > 0)) return NextResponse.json({ error: 'Refresh the page and try again.' }, { status: 400 })
        // Void already: a tap again. Finish only what a cut-off server may have left; an old one writes nothing.
        const finish = invoiceCheck.status === 'void' ? await voidLeftovers(adminClient, profile.org_id, params.invoiceId) : undefined
        if (finish === 'nothing') return NextResponse.json({ success: true, invoice: invoiceCheck })
        const invoice = await voidInvoice(adminClient, params.invoiceId, reason, { releaseCents: release, userId: profile.id, finish })
        if (finish !== 'records') await resyncBase()
        return NextResponse.json({ success: true, invoice })
      }

      case 'duplicate': {
        // Hours approved on Hours to bill are billed once: a copy would bill them again. Void, un-approve, approve again.
        if (await invoiceHasBilledHours(adminClient, profile.org_id, params.invoiceId)) {
          return NextResponse.json({ error: 'This invoice carries approved hours — void it, un-approve the days on Hours to bill, then bill them again there' }, { status: 409 })
        }
        const invoice = await duplicateInvoiceAsDraft(adminClient, params.invoiceId, profile.id)
        await resyncBase()
        // A copy that could not keep another lot's PO says so (lib/lot-po-billing-db.ts carryBilledToLot).
        return NextResponse.json({ success: true, invoice, notice: (invoice as { billedToNotice?: string }).billedToNotice ?? null })
      }

      case 'update_notes': {
        const { notes, due_at, public_note, internal_note } = body
        if (invoiceCheck.status !== 'draft') {
          return NextResponse.json({ error: 'Can only update notes on draft invoices' }, { status: 400 })
        }
        const updateData: Record<string, any> = {}
        if (notes !== undefined) updateData.notes = notes
        if (due_at !== undefined) updateData.due_at = due_at
        if (public_note !== undefined) updateData.public_note = public_note
        if (internal_note !== undefined) updateData.internal_note = internal_note
        if (body.customer_po !== undefined) {
          const po = normalizeCustomerPo(body.customer_po)
          if (!po.ok) return NextResponse.json({ error: po.error }, { status: 400 })
          updateData.customer_po = po.value
        }
        
        // org-scope-ok: params.invoiceId was verified in the caller's company by findOrgInvoice above; job_invoices.org_id filter after migration 202611100040
        const { data: updated, error } = await adminClient
          .from('job_invoices')
          .update(updateData)
          .eq('id', params.invoiceId)
          .select()
          .single()
        if (error) {
          return NextResponse.json({ error: error.message }, { status: 500 })
        }
        const invoice = await getInvoiceWithDetails(adminClient, params.invoiceId)
        return NextResponse.json({ success: true, invoice })
      }

      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }

  } catch (error) {
    if (error instanceof InvoiceMoneyConfirm) return NextResponse.json({ error: error.message, confirm_release_cents: error.onInvoiceCents }, { status: 409 })
    if (error instanceof InvoiceRefusal) return NextResponse.json({ error: error.message }, { status: 409 })
    console.error('Error in PATCH /api/invoices/[invoiceId]:', error)
    const message = error instanceof Error ? error.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
