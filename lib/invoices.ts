import { clearShortMark } from '@/lib/funding/invoice-payer'
import { assertLotPo, freeLotWorkLines } from '@/lib/lot-jobs'
import { syncLotExtrasCommissionBase } from '@/lib/job-commission-base'
import { isMissingFunction } from './org-settings'
import { SupabaseClient } from '@supabase/supabase-js'
import {
  JobInvoice,
  JobInvoiceItem,
  InvoicePayment,
  InvoiceWithItems,
  InvoiceItemInput,
  InvoiceBalance,
  InvoiceStatus,
  InvoiceKind,
  DepositInfo,
} from './types/invoices'
import { formatCurrency } from './job-payments'
import { isMissingColumn } from '@/lib/supabase/errors'
import { invoicedPreTaxCents } from './job-invoice-tax'
import { computeCustomerSalesTax } from './sales-tax-server'
import { normalizeDepositFraction } from './job-pipeline'
import { invoiceOwed, oldestDueFirst, OPEN_INVOICE_STATUSES } from './invoice-balance'
import { PAID_IN_FULL_TOLERANCE_CENTS } from './job-collection'
import { recordJobChanges } from './job-changes'
import { leftToApply, loadGivenBackCents } from './payment-left'
import { contractLineForJob, INVOICE_LINE_JOB_COLUMNS, type InvoiceLineJob } from './invoice-line-words'
import { invoiceItemLineFields, invoicePaidCents, lineTotalCents, CUSTOMER_PAYMENT_METHODS, type CustomerPaymentMethod } from './invoice-lines'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { dueDayFor, loadPaymentTerms } from '@/lib/payment-terms'
import { ymdInZone } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { enqueuePaymentApplied, enqueuePaymentRecorded, enqueueRecordEvent } from './integrations'
export { CUSTOMER_PAYMENT_METHODS, CUSTOMER_PAYMENT_METHOD_LABELS, type CustomerPaymentMethod } from './invoice-lines'

/**
 * The ONE org check for an invoice id: returns the invoice only when it belongs to `orgId`.
 * Job invoices scope through the parent job (production_jobs.org_id, the tenant anchor that job_invoices.org_id mirrors),
 * so that works with or without migration 202611100040. Invoices without a job (recurring service, migration
 * 202611110060) carry their own org_id, set by their writer and checked by trigger against the customer; they come back
 * with `job_id: null` and their `customer_id`. Use it before any other lib/invoices call that takes an invoice id.
 */
export async function findOrgInvoice(
  supabase: SupabaseClient,
  invoiceId: string,
  orgId: string
): Promise<{ id: string; job_id: string | null; status: InvoiceStatus; customer_id?: string | null } | null> {
  if (!invoiceId || !orgId) return null
  // org-scope-ok: company filter is .eq('production_jobs.org_id', orgId) on the !inner parent-job join (works before migration 202611100040)
  const { data, error: readError } = await supabase
    .from('job_invoices')
    .select('id, job_id, status, production_jobs!job_invoices_job_id_fkey!inner(org_id)')
    .eq('id', invoiceId)
    .eq('production_jobs.org_id', orgId)
    .maybeSingle()
  // Never read a failed lookup as "no such invoice". 22P02 = the id in the URL is not a uuid.
  if (readError && readError.code !== '22P02') throw new Error(`invoice lookup: ${readError.message}`)
  const row = data as { id: string; job_id: string; status: InvoiceStatus; production_jobs?: { org_id?: string } | null } | null
  // Re-check in code too: the embedded filter is the guard, this keeps a mis-shaped response from passing.
  if (row && row.production_jobs?.org_id === orgId) return { id: row.id, job_id: row.job_id, status: row.status }
  if (row) return null
  // An invoice without a job. Before migration 202611110060 none exist (and customer_id is not a column): the read errors → null.
  const { data: own, error } = await supabase
    .from('job_invoices')
    .select('id, job_id, status, org_id, customer_id')
    .eq('id', invoiceId)
    .eq('org_id', orgId)
    .is('job_id', null)
    .maybeSingle()
  const o = own as { id: string; job_id: string | null; status: InvoiceStatus; org_id?: string; customer_id?: string | null } | null
  if (error || !o || o.job_id != null || o.org_id !== orgId || !o.customer_id) return null
  return { id: o.id, job_id: null, status: o.status, customer_id: o.customer_id }
}

/**
 * Get all active (non-void) invoices for a job
 */
export async function getActiveInvoices(
  supabase: SupabaseClient,
  jobId: string
): Promise<JobInvoice[]> {
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const { data, error } = await supabase
    .from('job_invoices')
    .select('*')
    .eq('job_id', jobId)
    .neq('status', 'void')
    .order('created_at', { ascending: true })

  if (error) {
    throw new Error(`Failed to get invoices: ${error.message}`)
  }

  return (data || []) as JobInvoice[]
}

/**
 * Check if an active deposit invoice exists for a job
 */
export async function hasActiveDepositInvoice(
  supabase: SupabaseClient,
  jobId: string
): Promise<boolean> {
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const { data, error } = await supabase
    .from('job_invoices')
    .select('id')
    .eq('job_id', jobId)
    .eq('invoice_kind', 'deposit')
    .neq('status', 'void')
    .limit(1)

  if (error) {
    console.error('Error checking deposit invoice:', error)
    return false
  }

  return (data?.length || 0) > 0
}

/**
 * Get deposit information for a job including payments and invoice status
 */
export async function getDepositInfo(
  supabase: SupabaseClient,
  jobId: string
): Promise<DepositInfo> {
  // Get job sale amount and deposit percent
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const { data: job } = await supabase
    .from('production_jobs')
    .select('sale_amount, deposit_required_percent')
    .eq('id', jobId)
    .single()

  const saleAmountCents = Math.round((job?.sale_amount || 0) * 100)
  const depositPercent = normalizeDepositFraction(job?.deposit_required_percent) ?? 0.5
  const requiredDepositCents = Math.round(saleAmountCents * depositPercent)

  // Get all deposit payments
  // org-scope-ok: job_payments gained org_id only for payments without a job (202611110060); jobId was verified in the caller's company
  const { data: payments } = await supabase
    .from('job_payments')
    .select('id, amount_cents')
    .eq('job_id', jobId)
    .eq('payment_type', 'deposit')

  // Only money still here: a deposit that was undone or refunded is not one (its row keeps the amount it came in with).
  const received = (payments || []).filter(p => p.amount_cents > 0)
  const givenBack = await loadGivenBackCents(supabase, jobId, received.map(p => p.id))
  const depositPayments = received.map(p => ({ ...p, amount_cents: leftToApply(p.amount_cents, 0, givenBack.get(p.id) ?? 0) })).filter(p => p.amount_cents > 0)
  const totalDepositCents = depositPayments.reduce((sum, p) => sum + p.amount_cents, 0)

  // Check for active deposit invoice
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const { data: depositInvoices } = await supabase
    .from('job_invoices')
    .select('id, total_cents')
    .eq('job_id', jobId)
    .eq('invoice_kind', 'deposit')
    .neq('status', 'void')

  const hasActiveDepositInvoice = (depositInvoices?.length || 0) > 0

  // Get total applied to deposit invoices
  let appliedDepositCents = 0
  if (depositInvoices && depositInvoices.length > 0) {
    const invoiceIds = depositInvoices.map(i => i.id)
    const { data: appliedPayments } = await supabase
      .from('invoice_payments')
      .select('applied_cents')
      .in('invoice_id', invoiceIds)

    appliedDepositCents = (appliedPayments || []).reduce((sum, p) => sum + p.applied_cents, 0)
  }

  return {
    hasDeposit: depositPayments.length > 0,
    depositPayments,
    totalDepositCents,
    saleAmountCents,
    requiredDepositCents,
    hasActiveDepositInvoice,
    appliedDepositCents,
  }
}

/** What the Create invoice sheet sends with a request: one key per sheet opening (double click = one invoice) and, to bill a covered job again, the reason. */
export type InvoiceCreateOptions = {
  requestKey?: string | null
  billAgainReason?: string | null
}

/** A refusal from the one checked writer. `code` lets the screen offer "Bill again anyway" (already_invoiced / over_contract). */
export class InvoiceCoverError extends Error {
  constructor(
    public code: 'already_invoiced' | 'over_contract' | 'deposit_exists',
    message: string,
    public coveredCents: number | null = null,
    public saleCents: number | null = null
  ) {
    super(message)
    this.name = 'InvoiceCoverError'
  }
}

function coverRefusal(code: InvoiceCoverError['code'], covered: number | null, sale: number | null): InvoiceCoverError {
  if (code === 'deposit_exists') return new InvoiceCoverError(code, 'An active deposit invoice already exists for this job')
  const money = covered != null && sale != null ? ` (${formatCurrency(covered)} of the ${formatCurrency(sale)} contract)` : ''
  return code === 'already_invoiced'
    ? new InvoiceCoverError(code, `This job is already invoiced for its contract${money}. Void the extra invoice, or bill again with a reason.`, covered, sale)
    : new InvoiceCoverError(code, `That is more than the contract has left to invoice${money}.`, covered, sale)
}

type CheckedInvoiceInput = {
  kind: 'standard' | 'deposit' | 'final'
  amountCents: number
  description: string
  publicNote?: string | null
  issuedAt?: string | null
  createdBy: string
  /** Refuse when the job's live invoices already cover its contract (off only for a time & materials job / sample data). */
  checkCover: boolean
  /** Refuse when this amount would take the job's invoices past its contract (custom amounts on a non-insurance job, deposits). */
  capTotal: boolean
  /** A full-contract / final invoice: bill only what the contract has left (sale amount − already invoiced), never more. */
  fillRemaining?: boolean
} & InvoiceCreateOptions

/**
 * THE writer of a job invoice made from the Create invoice sheet (full, deposit, final, custom amount): SQL
 * `create_job_invoice_checked` (migration 202612230010) — job row locked, a repeat of the same request returns the first
 * invoice, refuses a job whose live invoices already cover its contract (sale amount, before invoice tax, lot-work extras
 * aside) unless "Bill again anyway" carries a reason (kept on the invoice + one job history row), invoice and line in one go.
 * Before that migration: the same checks in the app (not locked), so only a true race slips through.
 */
async function createCheckedJobInvoice(supabase: SupabaseClient, jobId: string, input: CheckedInvoiceInput): Promise<{ invoice: JobInvoice; duplicate: boolean }> {
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices and the other creators); the org is read off the job itself
  const { data: job } = await supabase.from('production_jobs').select('org_id, sale_amount').eq('id', jobId).maybeSingle()
  const orgId = (job as { org_id?: string } | null)?.org_id
  if (!orgId) throw new Error('Job not found')
  const reason = input.billAgainReason?.trim().slice(0, 500) || null
  const key = input.requestKey?.trim().slice(0, 120) || null
  const { data, error } = await supabase.rpc('create_job_invoice_checked', {
    p_org: orgId,
    p_job: jobId,
    p_kind: input.kind,
    p_amount_cents: input.amountCents,
    p_description: input.description,
    p_public_note: input.publicNote ?? null,
    p_issued_at: input.issuedAt ?? null,
    p_created_by: input.createdBy,
    p_request_key: key,
    p_bill_again_reason: reason,
    p_check_cover: input.checkCover,
    p_cap_total: input.capTotal,
    p_fill_remaining: input.fillRemaining === true,
  })
  if (!error) {
    const r = data as { invoice?: JobInvoice; duplicate?: boolean } | null
    if (!r?.invoice) throw new Error('Failed to create invoice')
    return { invoice: r.invoice, duplicate: r.duplicate === true }
  }
  if (!isMissingFunction(error)) {
    const code = String(error.message ?? '').trim()
    if (code === 'already_invoiced' || code === 'over_contract' || code === 'deposit_exists') {
      const [covered, sale] = String((error as { details?: string }).details ?? '').split('|').map((n) => Number(n))
      throw coverRefusal(code, Number.isFinite(covered) ? covered : null, Number.isFinite(sale) ? sale : null)
    }
    if (error.code === 'P0002') throw new Error('Job not found')
    throw new Error(`Failed to create invoice: ${error.message}`)
  }
  // Before migration 202612230010: the same rules, checked here (not under a lock), no request key, no stored reason.
  const saleCents = Math.round(Number((job as { sale_amount?: number | null }).sale_amount || 0) * 100)
  if (input.kind === 'deposit' && (await hasActiveDepositInvoice(supabase, jobId))) throw coverRefusal('deposit_exists', null, null)
  let amountCents = input.amountCents
  let description = input.description
  if (!reason && saleCents > 0 && (input.checkCover || input.capTotal || input.fillRemaining)) {
    const covered = await coveredContractCents(supabase, jobId)
    if (input.checkCover && covered >= saleCents - PAID_IN_FULL_TOLERANCE_CENTS) throw coverRefusal('already_invoiced', covered, saleCents)
    if (input.fillRemaining && saleCents - covered < amountCents) {
      amountCents = saleCents - covered
      if (amountCents <= PAID_IN_FULL_TOLERANCE_CENTS) throw coverRefusal('already_invoiced', covered, saleCents)
      description = `${description.slice(0, 440)} (balance after earlier invoices)`
    }
    if (input.capTotal && covered + amountCents > saleCents) throw coverRefusal('over_contract', covered, saleCents)
  }
  const { data: invoice, error: invoiceError } = await supabase
    .from('job_invoices')
    .insert({
      job_id: jobId,
      created_by: input.createdBy,
      status: 'draft',
      invoice_kind: input.kind,
      subtotal_cents: amountCents,
      total_cents: amountCents,
      public_note: input.publicNote ?? null,
      issued_at: input.issuedAt ?? null,
    })
    .select()
    .single()
  if (invoiceError || !invoice) throw new Error(`Failed to create invoice: ${invoiceError?.message || 'Unknown error'}`)
  const { error: itemError } = await supabase.from('job_invoice_items').insert({
    invoice_id: invoice.id,
    description,
    qty: 1,
    unit_price_cents: amountCents,
    line_total_cents: amountCents,
    sort_order: 0,
  })
  if (itemError) {
    // Never leave an empty draft behind (nothing refers to a draft with no items yet).
    // org-scope-ok: invoice.id was just inserted above for this job
    await supabase.from('job_invoices').delete().eq('id', invoice.id).eq('status', 'draft')
    throw new Error(`Failed to add line item: ${itemError.message}`)
  }
  if (reason) await recordJobChanges(supabase, orgId, jobId, input.createdBy, 'billing', [{ field: 'billed_again', label: 'Billed again', old: null, new: `${invoice.invoice_number} for ${formatCurrency(amountCents)}` }], reason)
  return { invoice: invoice as JobInvoice, duplicate: false }
}

/**
 * What a job's live invoices already bill of its contract: non-void, before invoice sales tax (the
 * getTotalInvoicedCentsForJob rule), lot-work extras aside (they are billed on top of the contract). Mirrors the SQL in
 * create_job_invoice_checked (migration 202612230010).
 */
export async function coveredContractCents(supabase: SupabaseClient, jobId: string): Promise<number> {
  // org-scope-ok: jobId was verified in the caller's company
  const { data, error } = await supabase.from('job_invoices').select('id, total_cents, tax_cents').eq('job_id', jobId).neq('status', 'void')
  if (error) throw new Error(`Failed to read invoices: ${error.message}`)
  const rows = (data ?? []) as Array<{ id: string; total_cents: number | null; tax_cents?: number | null }>
  if (rows.length === 0) return 0
  const lot = await supabase.from('job_invoice_items').select('invoice_id').in('invoice_id', rows.map((r) => r.id)).not('lot_work_line_id', 'is', null)
  const lotInvoices = new Set(lot.error ? [] : ((lot.data ?? []) as Array<{ invoice_id: string }>).map((r) => r.invoice_id))
  return invoicedPreTaxCents(rows.filter((r) => !lotInvoices.has(r.id)))
}

/**
 * Create a new invoice for a job.
 * defaultFromJobTotal = the full contract (one line from the job's sale amount), through the one checked writer: refused
 * when the job's live invoices already cover the contract, unless `opts.billAgainReason` is given. Without it: a blank
 * draft (lot work fills its lines).
 */
export async function createInvoiceForJob(
  supabase: SupabaseClient,
  jobId: string,
  createdBy: string,
  defaultFromJobTotal: boolean = false,
  opts: InvoiceCreateOptions = {}
): Promise<JobInvoice> {
  await assertLotPo(supabase, jobId)
  if (defaultFromJobTotal) {
    // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id)
    const { data: job } = await supabase.from('production_jobs').select(`sale_amount, ${INVOICE_LINE_JOB_COLUMNS}`).eq('id', jobId).single<InvoiceLineJob & { sale_amount: number | null }>()
    if (job?.sale_amount) {
      const { invoice, duplicate } = await createCheckedJobInvoice(supabase, jobId, {
        kind: 'standard',
        amountCents: Math.round(job.sale_amount * 100),
        description: await contractLineForJob(supabase, job),
        createdBy,
        checkCover: true,
        capTotal: false,
        // Only what the contract has left: a deposit invoice or a change order since never leads to deposit + 100%.
        fillRemaining: true,
        ...opts,
      })
      // Tax snapshot fields (contract lines are untaxed, so the total is unchanged). A repeat returns the first as it is.
      if (duplicate) return invoice
      await recalculateInvoiceTotals(supabase, invoice.id)
      // org-scope-ok: just created for this job
      const { data: refreshed } = await supabase.from('job_invoices').select().eq('id', invoice.id).single()
      return (refreshed || invoice) as JobInvoice
    }
  }
  // A blank draft (no sale amount, or lot work fills it): nothing billed yet, so nothing to check.
  const { data: invoice, error: invoiceError } = await supabase
    .from('job_invoices')
    .insert({
      job_id: jobId,
      created_by: createdBy,
      status: 'draft',
    })
    .select()
    .single()

  if (invoiceError || !invoice) {
    throw new Error(`Failed to create invoice: ${invoiceError?.message || 'Unknown error'}`)
  }
  return invoice as JobInvoice
}

/**
 * Sum of non-void invoices for a job, BEFORE invoice sales tax (used for remaining-balance checks).
 * Rule (lib/sales-tax.ts): `sale_amount` is the signed contract (+ COs) and never includes tax an invoice adds on
 * taxable lines; that tax is billed on top. So contract-balance checks compare pre-tax amounts: a taxed invoice uses
 * up only its pre-tax amount of the contract. Companies with no invoice tax get the old total sum.
 */
export async function getTotalInvoicedCentsForJob(
  supabase: SupabaseClient,
  jobId: string
): Promise<number> {
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const first = await supabase
    .from('job_invoices')
    .select('total_cents, tax_cents')
    .eq('job_id', jobId)
    .neq('status', 'void')
  let rows = first.data as Array<{ total_cents: number | null; tax_cents?: number | null }> | null
  if (isMissingColumn(first.error, 'tax_cents')) {
    // org-scope-ok: same job as above; before migration 202611110040 there is no invoice tax
    const { data } = await supabase.from('job_invoices').select('total_cents').eq('job_id', jobId).neq('status', 'void')
    rows = data as Array<{ total_cents: number | null }> | null
  }
  return invoicedPreTaxCents(rows || [])
}

/** Pre-tax invoiced cents (total − invoice tax): the one rule lives in lib/job-invoice-tax.ts. */
export { invoicedPreTaxCents }

/**
 * Create a standard invoice with a single line at a custom amount (e.g. progress billing).
 * Amount cannot exceed remaining contract balance when the job has a positive sale amount.
 */
export async function createCustomAmountInvoice(
  supabase: SupabaseClient,
  jobId: string,
  createdBy: string,
  amountCents: number,
  lineDescription?: string | null,
  opts: { noContractCap?: boolean } & InvoiceCreateOptions = {}
): Promise<JobInvoice> {
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    throw new Error('Amount must be greater than zero')
  }
  await assertLotPo(supabase, jobId)

  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const { data: job } = await supabase
    .from('production_jobs')
    .select(`sale_amount, ${INVOICE_LINE_JOB_COLUMNS}`)
    .eq('id', jobId)
    .single<InvoiceLineJob & { sale_amount: number | null }>()

  const saleAmountCents = Math.round((job?.sale_amount || 0) * 100)
  const isInsuranceJob = job?.job_source === 'insurance'

  // An insurance job may bill any amount up to the full contract (carrier + homeowner pieces overlap); every other job
  // only what the contract has left. Both refuse once live invoices already cover the contract (checked under the lock).
  if (saleAmountCents > 0 && !opts.noContractCap && isInsuranceJob && amountCents > saleAmountCents) {
    throw new Error(`Amount exceeds full contract amount (${formatCurrency(saleAmountCents)})`)
  }

  const typed = lineDescription?.trim()
  const { invoice, duplicate } = await createCheckedJobInvoice(supabase, jobId, {
    kind: 'standard',
    amountCents,
    description: typed || (job ? await contractLineForJob(supabase, job) : 'Contract'),
    createdBy,
    checkCover: !opts.noContractCap,
    capTotal: !opts.noContractCap && !isInsuranceJob,
    requestKey: opts.requestKey,
    billAgainReason: opts.billAgainReason,
  })
  // Tax snapshot fields (a contract line is untaxed, so the total is unchanged). A repeat returns the first as it is.
  if (duplicate) return invoice
  await recalculateInvoiceTotals(supabase, invoice.id)

  // org-scope-ok: just created for this job (verified in the caller's company)
  const { data: refreshed } = await supabase
    .from('job_invoices')
    .select()
    .eq('id', invoice.id)
    .single()

  return (refreshed || invoice) as JobInvoice
}

/**
 * Create a deposit invoice for a job.
 * - Checks for existing active deposit invoice (prevents duplicates)
 * - Creates invoice with deposit amount
 * - Adds single line item "Deposit (50%)"
 * - Auto-applies all deposit payments
 * - Sets status based on applied vs total
 */
export async function createDepositInvoiceV2(
  supabase: SupabaseClient,
  jobId: string,
  createdBy: string,
  opts: InvoiceCreateOptions = {}
): Promise<JobInvoice> {
  await assertLotPo(supabase, jobId)
  // A second live deposit invoice is refused by the checked writer, under the job lock (checked here first for the message).
  const hasExisting = await hasActiveDepositInvoice(supabase, jobId)
  if (hasExisting) {
    throw new InvoiceCoverError('deposit_exists', 'An active deposit invoice already exists for this job')
  }

  // Get deposit info
  const depositInfo = await getDepositInfo(supabase, jobId)
  
  if (!depositInfo.hasDeposit) {
    throw new Error('No deposit payments found for this job')
  }

  // Use total deposit payments as invoice amount (or required deposit, whichever is less)
  const invoiceAmountCents = Math.min(
    depositInfo.totalDepositCents,
    depositInfo.requiredDepositCents
  )

  const depositPercent = Math.round((invoiceAmountCents / depositInfo.saleAmountCents) * 100)
  const { invoice, duplicate } = await createCheckedJobInvoice(supabase, jobId, {
    kind: 'deposit',
    amountCents: invoiceAmountCents,
    description: `Deposit (${depositPercent}%)`,
    publicNote: 'Remaining balance due at installation.',
    issuedAt: (await issueDatesFor(supabase, { job_id: jobId, invoice_kind: 'deposit' })).issuedAt, // the company's calendar day (fix/date-off-by-one), never the UTC day
    createdBy,
    checkCover: true,
    capTotal: true,
    ...opts,
  })
  // A repeat of the same request returned the first invoice: its payments are already on it.
  if (duplicate) return invoice

  // Auto-apply the deposit payments — only what each has not already put on another invoice (job payments are applied
  // to open invoices as they come in, applyJobPaymentToOpenInvoices), so no payment is ever counted twice.
  const appliedElsewhere = new Map<string, number>()
  if (depositInfo.depositPayments.length > 0) {
    // org-scope-ok: payment ids are this job's, read by getDepositInfo for a job verified in the caller's company
    const { data: prior } = await supabase.from('invoice_payments').select('job_payment_id, applied_cents').in('job_payment_id', depositInfo.depositPayments.map((p) => p.id))
    for (const a of (prior ?? []) as Array<{ job_payment_id: string; applied_cents: number }>) appliedElsewhere.set(a.job_payment_id, (appliedElsewhere.get(a.job_payment_id) ?? 0) + a.applied_cents)
  }
  let totalApplied = 0
  for (const payment of depositInfo.depositPayments) {
    const amountToApply = Math.min(payment.amount_cents - (appliedElsewhere.get(payment.id) ?? 0), invoiceAmountCents - totalApplied)
    if (amountToApply <= 0) continue

    const { error: paymentError } = await supabase
      .from('invoice_payments')
      .insert({
        invoice_id: invoice.id,
        job_payment_id: payment.id,
        applied_cents: amountToApply,
      })

    if (paymentError) {
      console.error('Failed to apply payment:', paymentError)
    } else {
      totalApplied += amountToApply
      const orgId = await orgIdOfInvoice(supabase, invoice)
      if (orgId) await enqueuePaymentApplied(supabase, orgId, payment.id, invoice.id)
    }
  }

  // Determine status based on applied amount
  const newStatus: InvoiceStatus = totalApplied >= invoiceAmountCents 
    ? 'paid' 
    : totalApplied > 0 
      ? 'partially_paid' 
      : 'sent'

  // Update invoice status
  // org-scope-ok: just created for this job (verified in the caller's company)
  const { data: finalInvoice, error: finalError } = await supabase
    .from('job_invoices')
    .update({ status: newStatus })
    .eq('id', invoice.id)
    .select()
    .single()

  if (finalError || !finalInvoice) {
    throw new Error(`Failed to finalize invoice: ${finalError?.message || 'Unknown error'}`)
  }

  return finalInvoice as JobInvoice
}

/**
 * Create a final invoice for a job (remaining balance after deposit).
 * - total = sale_amount - applied_deposit_total
 * - Line item: "Remaining Balance"
 */
export async function createFinalInvoice(
  supabase: SupabaseClient,
  jobId: string,
  createdBy: string,
  opts: InvoiceCreateOptions = {}
): Promise<JobInvoice> {
  await assertLotPo(supabase, jobId)
  // Get deposit info to calculate remaining balance
  const depositInfo = await getDepositInfo(supabase, jobId)
  
  // Final invoice amount = sale amount - deposit already invoiced/applied
  const finalAmountCents = depositInfo.saleAmountCents - depositInfo.appliedDepositCents

  if (finalAmountCents <= 0) {
    throw new Error('No remaining balance to invoice')
  }

  const { invoice } = await createCheckedJobInvoice(supabase, jobId, {
    kind: 'final',
    amountCents: finalAmountCents,
    description: 'Remaining Balance - Per Contract',
    publicNote: 'Payment due upon completion.',
    createdBy,
    checkCover: true,
    capTotal: false,
    // sale − applied deposit can be more than is left when a deposit invoice is not fully paid: bill only what is left.
    fillRemaining: true,
    ...opts,
  })
  return invoice
}

/**
 * Add a line item to a draft invoice.
 * Automatically recalculates invoice totals.
 */
export async function addInvoiceItem(
  supabase: SupabaseClient,
  invoiceId: string,
  item: InvoiceItemInput
): Promise<JobInvoiceItem> {
  const lineFields = invoiceItemLineFields(item)
  if ('error' in lineFields) throw new Error(lineFields.error)
  // Verify invoice is draft
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: invoice } = await supabase
    .from('job_invoices')
    .select('status')
    .eq('id', invoiceId)
    .single()

  if (!invoice) {
    throw new Error('Invoice not found')
  }

  if (invoice.status !== 'draft') {
    throw new Error('Cannot add items to non-draft invoice. Create a new invoice instead.')
  }

  const qty = item.qty ?? 1
  const lineCents = lineTotalCents(qty, item.unit_price_cents)

  // Get current max sort_order
  const { data: maxOrder } = await supabase
    .from('job_invoice_items')
    .select('sort_order')
    .eq('invoice_id', invoiceId)
    .order('sort_order', { ascending: false })
    .limit(1)
    .single()

  const sortOrder = item.sort_order ?? ((maxOrder?.sort_order ?? -1) + 1)

  const { data: newItem, error } = await supabase
    .from('job_invoice_items')
    .insert({
      invoice_id: invoiceId,
      description: item.description,
      qty,
      unit_price_cents: item.unit_price_cents,
      line_total_cents: lineCents,
      sort_order: sortOrder,
      // Sales tax: only sent when the line is taxable, so an untaxed line still saves before migration 202611110040.
      ...(item.taxable === true ? { taxable: true } : {}),
      // Hours / service day / visit links: only sent when set, so a plain line saves before migration 202611110060.
      ...lineFields.value,
      // Only sent when set, so every other line saves before migration 202612010070.
      ...(item.lot_work_line_id ? { lot_work_line_id: item.lot_work_line_id } : {}),
    })
    .select()
    .single()

  if (error || !newItem) {
    throw new Error(`Failed to add invoice item: ${error?.message || 'Unknown error'}`)
  }

  // Recalculate invoice totals
  await recalculateInvoiceTotals(supabase, invoiceId)

  return newItem as JobInvoiceItem
}

export const LOT_ITEM_READ_ONLY = 'This line comes from the lot’s work list. Change it there (remove the invoice first to edit it).'

/**
 * Update a line item on a draft invoice. `invoiceId` must be an invoice the caller already verified
 * (job_invoice_items has no org_id; the invoice is the tenant anchor).
 */
export async function updateInvoiceItem(
  supabase: SupabaseClient,
  invoiceId: string,
  itemId: string,
  updates: Partial<InvoiceItemInput>
): Promise<JobInvoiceItem> {
  // Get current item
  const { data: currentItem } = await supabase
    .from('job_invoice_items')
    .select('*, job_invoices!inner(status)')
    .eq('id', itemId)
    .eq('invoice_id', invoiceId)
    .maybeSingle()

  if (!currentItem) {
    throw new Error('Invoice item not found')
  }

  if ((currentItem as any).job_invoices?.status !== 'draft') {
    throw new Error('Cannot update items on non-draft invoice')
  }
  if ((currentItem as { lot_work_line_id?: string | null }).lot_work_line_id) throw new Error(LOT_ITEM_READ_ONLY)

  const lineFields = invoiceItemLineFields({ ...updates, qty: updates.qty ?? currentItem.qty, unit: updates.unit === undefined ? currentItem.unit : updates.unit })
  if ('error' in lineFields) throw new Error(lineFields.error)
  const qty = updates.qty ?? currentItem.qty
  const unitPriceCents = updates.unit_price_cents ?? currentItem.unit_price_cents
  const lineCents = lineTotalCents(qty, unitPriceCents)

  const { data: updated, error } = await supabase
    .from('job_invoice_items')
    .update({
      description: updates.description ?? currentItem.description,
      qty,
      unit_price_cents: unitPriceCents,
      line_total_cents: lineCents,
      sort_order: updates.sort_order ?? currentItem.sort_order,
      ...(typeof updates.taxable === 'boolean' ? { taxable: updates.taxable } : {}),
      ...(updates.unit !== undefined ? { unit: updates.unit ?? null } : {}),
      ...(updates.service_date !== undefined ? { service_date: updates.service_date ?? null } : {}),
    })
    .eq('id', itemId)
    .eq('invoice_id', invoiceId)
    .select()
    .single()

  if (error || !updated) {
    throw new Error(`Failed to update invoice item: ${error?.message || 'Unknown error'}`)
  }

  // Recalculate invoice totals
  await recalculateInvoiceTotals(supabase, currentItem.invoice_id)

  return updated as JobInvoiceItem
}

/**
 * Delete a line item from a draft invoice. `invoiceId` must be an invoice the caller already verified.
 */
export async function deleteInvoiceItem(
  supabase: SupabaseClient,
  invoiceId: string,
  itemId: string
): Promise<void> {
  // Before migration 202612010070 there is no lot_work_line_id: read without it (no item is lot-derived yet).
  let read = await supabase.from('job_invoice_items').select('invoice_id, lot_work_line_id, job_invoices!inner(status)').eq('id', itemId).eq('invoice_id', invoiceId).maybeSingle()
  if (read.error && isMissingColumn(read.error, 'lot_work_line_id')) read = await supabase.from('job_invoice_items').select('invoice_id, job_invoices!inner(status)').eq('id', itemId).eq('invoice_id', invoiceId).maybeSingle()
  const item = read.data as ({ invoice_id: string; lot_work_line_id?: string | null } & Record<string, unknown>) | null

  if (!item) {
    throw new Error('Invoice item not found')
  }

  if ((item as any).job_invoices?.status !== 'draft') {
    throw new Error('Cannot delete items from non-draft invoice')
  }
  if ((item as { lot_work_line_id?: string | null }).lot_work_line_id) throw new Error(LOT_ITEM_READ_ONLY)

  const { error } = await supabase
    .from('job_invoice_items')
    .delete()
    .eq('id', itemId)
    .eq('invoice_id', invoiceId)

  if (error) {
    throw new Error(`Failed to delete invoice item: ${error.message}`)
  }

  await recalculateInvoiceTotals(supabase, item.invoice_id)
}

/**
 * Recalculate invoice subtotal, sales tax and total from line items (draft invoices only reach here).
 * Tax (lib/sales-tax.ts, computeCustomerSalesTax): the company's default rates on lines marked `taxable`, nothing for a
 * tax-exempt customer or a company that charges no tax / has not set up sales tax. Lines are NOT taxable unless marked:
 * contract, deposit and balance lines bill an already tax-included sale amount. Before migration 202611110040 the
 * invoice is totalled exactly as before (no tax).
 */
export async function recalculateInvoiceTotals(
  supabase: SupabaseClient,
  invoiceId: string
): Promise<void> {
  type ItemRow = { line_total_cents: number; taxable?: boolean | null }
  const first = await supabase.from('job_invoice_items').select('line_total_cents, taxable').eq('invoice_id', invoiceId)
  const taxReady = !isMissingColumn(first.error, 'taxable')
  // A failed read must not total the invoice as $0.
  if (first.error && taxReady) throw new Error(`Failed to read invoice items: ${first.error.message}`)
  const items = taxReady
    ? first.data
    : (await supabase.from('job_invoice_items').select('line_total_cents').eq('invoice_id', invoiceId)).data
  const rows = (items || []) as ItemRow[]
  const subtotalCents = rows.reduce((sum, item) => sum + item.line_total_cents, 0)

  let update: Record<string, unknown> = { subtotal_cents: subtotalCents, total_cents: subtotalCents }
  if (taxReady) {
    // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); the job is the invoice's own parent
    const { data: inv } = await supabase.from('job_invoices').select('job_id').eq('id', invoiceId).maybeSingle()
    // org-scope-ok: job_id comes from the invoice verified above; org_id is read off the job itself, not from the request
    const { data: job } = inv?.job_id
      ? await supabase.from('production_jobs').select('org_id, customer_id').eq('id', inv.job_id).maybeSingle()
      : inv
        ? // An invoice without a job (migration 202611110060) is its own anchor: its org and customer.
          // org-scope-ok: invoiceId was verified in the caller's company (findOrgInvoice / create_service_invoice); these are the invoice's own columns
          await supabase.from('job_invoices').select('org_id, customer_id').eq('id', invoiceId).is('job_id', null).maybeSingle()
        : { data: null }
    const tax = job?.org_id
      ? await computeCustomerSalesTax(
          supabase,
          job.org_id,
          job.customer_id ?? null,
          rows.map((r) => ({ amountCents: r.line_total_cents, taxable: r.taxable === true }))
        )
      : null
    update = {
      subtotal_cents: subtotalCents,
      taxable_subtotal_cents: tax?.taxableCents ?? 0,
      tax_cents: tax?.taxCents ?? 0,
      tax_lines: tax?.taxLines ?? [],
      total_cents: subtotalCents + (tax?.taxCents ?? 0),
    }
  }

  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { error: updateError } = await supabase
    .from('job_invoices')
    .update(update)
    .eq('id', invoiceId)
  // A failed total write must not leave the invoice showing old totals silently.
  if (updateError) throw new Error(`Failed to save invoice totals: ${updateError.message}`)
}

/** Tell the QuickBooks worker a CRM invoice was issued / voided. Its company is the row's own (set by trigger); never throws. */
async function queueInvoiceForQuickBooks(supabase: SupabaseClient, invoice: { id: string; org_id?: string | null }, eventType: 'invoice.upserted' | 'invoice.voided', onlyIfMissing = false): Promise<void> {
  if (!invoice.org_id) return
  await enqueueRecordEvent(supabase, invoice.org_id, { eventType, table: 'job_invoices', id: invoice.id, version: 1, onlyIfMissing })
}

/**
 * Finalize and send an invoice.
 * Sets status to 'sent', records sent_at and email.
 * PDF generation is handled separately via the /api/invoices/[id]/pdf endpoint.
 * This only ISSUES the invoice (status, dates, who it went to); the email itself is lib/invoice-email.ts (sendCustomerInvoice), which calls this. Issuing queues the invoice for QuickBooks (every-invoice mode; docs/quickbooks-sync.md).
 */
export async function finalizeAndSendInvoice(
  supabase: SupabaseClient,
  invoiceId: string,
  /** null = issued without an email (it was paid with money already on the job). */
  email: string | null,
  opts: { dates?: { issuedAt: string; dueAt: string } } = {}
): Promise<JobInvoice> {
  // Verify invoice exists and is draft
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: invoice } = await supabase
    .from('job_invoices')
    .select('*, job_invoice_items(*)')
    .eq('id', invoiceId)
    .single()

  if (!invoice) {
    throw new Error('Invoice not found')
  }

  if (invoice.status !== 'draft') {
    throw new Error('Only draft invoices can be sent')
  }

  if (!invoice.job_invoice_items || invoice.job_invoice_items.length === 0) {
    throw new Error('Cannot send invoice with no line items')
  }

  if (invoice.total_cents <= 0) {
    throw new Error('Cannot send invoice with zero total')
  }
  // A builder's lot job is invoiced only with the builder's PO # (lib/lot-jobs.ts); the email path asks first, this is the backstop.
  await assertLotPo(supabase, invoice.job_id)

  const now = new Date().toISOString()
  const dates = opts.dates ?? (await issueDatesFor(supabase, invoice))

  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: updated, error } = await supabase
    .from('job_invoices')
    .update({
      status: 'sent',
      issued_at: dates.issuedAt,
      due_at: dates.dueAt,
      sent_at: now,
      sent_to_email: email,
    })
    .eq('id', invoiceId)
    .eq('status', 'draft')
    .select()
    .maybeSingle()

  if (!error && !updated) throw new Error('This invoice is no longer a draft (it may have been voided), so it was not sent')
  if (error || !updated) {
    throw new Error(`Failed to send invoice: ${error?.message || 'Unknown error'}`)
  }

  await queueInvoiceForQuickBooks(supabase, updated, 'invoice.upserted')
  // A builder's lot: an issued lot-work invoice counts toward the commission base (no-op for any other job).
  await syncLotExtrasCommissionBase(supabase, updated.job_id)

  return updated as JobInvoice
}

/**
 * The issue day and due day an invoice gets when it is issued: the COMPANY's calendar day (its time zone, never the server's UTC
 * day) and the customer's payment terms (lib/payment-terms.ts) unless a due day is already set on the draft. A deposit invoice
 * (quote approval) is always due on receipt, whatever the customer's terms. The invoice email renders these BEFORE it is sent,
 * and finalizeAndSendInvoice stores the same pair, so what the customer reads is what is saved.
 */
export async function issueDatesFor(
  supabase: SupabaseClient,
  invoice: { org_id?: string | null; job_id?: string | null; customer_id?: string | null; due_at?: string | null; invoice_kind?: string | null }
): Promise<{ issuedAt: string; dueAt: string }> {
  const now = new Date()
  const orgId = (invoice.org_id as string | null) ?? (await orgIdOfInvoice(supabase, invoice))
  // No company → no calendar to date it by; refuse rather than guess another company's day.
  if (!orgId) throw new Error('Invoice has no company: cannot date it')
  const today = ymdInZone(now, await loadOrgTimeZone(supabase, orgId))
  if (invoice.due_at) return { issuedAt: today, dueAt: String(invoice.due_at).slice(0, 10) }
  if (invoice.invoice_kind === 'deposit') return { issuedAt: today, dueAt: today }
  const customerId = (invoice.customer_id as string | null) ?? (await customerIdOfJob(supabase, orgId, invoice.job_id ?? null))
  return { issuedAt: today, dueAt: dueDayFor(today, await loadPaymentTerms(supabase, orgId, customerId)) }
}

/** The company of an invoice read before its org_id column exists: through its job, else its customer (null when neither). */
async function orgIdOfInvoice(supabase: SupabaseClient, invoice: { job_id?: string | null; customer_id?: string | null }): Promise<string | null> {
  if (!invoice.job_id) {
    if (!invoice.customer_id) return null
    // org-scope-ok: reads the company OFF the invoice's own customer, to scope what follows
    const { data } = await supabase.from('customers').select('org_id').eq('id', invoice.customer_id).maybeSingle()
    return (data as { org_id?: string | null } | null)?.org_id ?? null
  }
  // org-scope-ok: reads the company OFF the invoice's own job, to scope what follows
  const { data } = await supabase.from('production_jobs').select('org_id').eq('id', invoice.job_id).maybeSingle()
  return (data as { org_id?: string | null } | null)?.org_id ?? null
}

async function customerIdOfJob(supabase: SupabaseClient, orgId: string, jobId: string | null): Promise<string | null> {
  if (!jobId) return null
  const { data } = await orgDb(supabase, orgId).from('production_jobs').select('customer_id').eq('id', jobId).maybeSingle()
  return (data as { customer_id?: string | null } | null)?.customer_id ?? null
}

/**
 * Apply a job payment to a job invoice. ONE SQL transaction with the invoice row locked (`apply_job_invoice_payment`,
 * migration 202611120020): the invoice must be this company's and issued, the payment this job's, and the amount never
 * more than what the payment has left NOR the invoice balance — so two applies at once can't over-apply. Status follows.
 * Applying the same payment to the same invoice twice is a no-op (the first application is returned).
 */
export async function applyPaymentToInvoice(
  supabase: SupabaseClient,
  orgId: string,
  invoiceId: string,
  jobPaymentId: string,
  appliedCents: number,
  createdBy?: string | null
): Promise<InvoicePayment> {
  if (!Number.isInteger(appliedCents) || appliedCents <= 0) {
    throw new Error('Applied amount must be positive')
  }
  await refuseMoneyGivenBack(supabase, invoiceId, jobPaymentId, appliedCents)
  const { error } = await supabase.rpc('apply_job_invoice_payment', {
    p_org: orgId,
    p_invoice: invoiceId,
    p_payment: jobPaymentId,
    p_applied_cents: appliedCents,
    p_created_by: createdBy ?? null,
  })
  if (error && isMissingFunction(error)) {
    const legacy = await legacyApplyPaymentToInvoice(supabase, invoiceId, jobPaymentId, appliedCents, createdBy ?? undefined)
    await enqueuePaymentApplied(supabase, orgId, jobPaymentId, invoiceId)
    return legacy
  }
  if (error) throw new Error(error.message)
  // Money that was already in QuickBooks (it waited on the job, or came off a voided invoice) moves there too.
  await enqueuePaymentApplied(supabase, orgId, jobPaymentId, invoiceId)
  const { data: application } = await supabase
    .from('invoice_payments')
    .select('*')
    .eq('invoice_id', invoiceId)
    .eq('job_payment_id', jobPaymentId)
    .maybeSingle()
  if (!application) throw new Error('Failed to apply payment')
  return application as InvoicePayment
}

/** An undone or refunded payment has no money left to put on an invoice. (Already on this invoice = a repeat; the apply itself answers it.) */
async function refuseMoneyGivenBack(supabase: SupabaseClient, invoiceId: string, jobPaymentId: string, cents: number): Promise<void> {
  // org-scope-ok: only sizes the payment; the apply (SQL / legacy) checks it belongs to the invoice's own job in this company
  const { data, error } = await supabase.from('job_payments').select('amount_cents, job_id').eq('id', jobPaymentId).maybeSingle()
  if (error) throw new Error(`Could not check the payment: ${error.message}`)
  const pay = data as { amount_cents: number; job_id: string | null } | null
  if (!pay?.job_id) return
  const back = (await loadGivenBackCents(supabase, pay.job_id, [jobPaymentId])).get(jobPaymentId) ?? 0
  if (back <= 0) return
  const { data: apps, error: appsError } = await supabase.from('invoice_payments').select('invoice_id, applied_cents').eq('job_payment_id', jobPaymentId)
  if (appsError) throw new Error(`Could not check the payment: ${appsError.message}`)
  const mine = (apps ?? []) as Array<{ invoice_id: string; applied_cents: number }>
  if (mine.some((a) => a.invoice_id === invoiceId)) return
  const left = leftToApply(pay.amount_cents, mine.reduce((t, a) => t + a.applied_cents, 0), back)
  if (cents <= left) return
  throw new InvoiceRefusal(left > 0 ? `Only ${formatCurrency(left)} of this payment is left. The rest was given back.` : 'This payment was undone or refunded, so there is no money left to put on an invoice.')
}

/**
 * Money recorded on a JOB goes onto that job's open invoices (sent / partially paid), oldest due first (Nathan's audit
 * H4, 2026-12-23). Before this, job page payments were never applied, so the invoices stayed "sent" on a paid job, were
 * left open in QuickBooks and could be dunned. Each piece goes through the ONE locked apply (`applyPaymentToInvoice` →
 * SQL `apply_job_invoice_payment`: never more than the payment has left nor the invoice's own balance; status follows;
 * the application row with `created_by` is the audit; SQL `apply_job_payment_to_open_invoices` locks the payment and the
 * invoices, so it is safe to run again — the duplicate path of recordJobPayment runs it too). Money in only, never a pending (not yet funded) payment; what
 * no open invoice can take stays on the job (THE balance rule, lib/invoice-balance.ts, still counts it). Never throws:
 * the payment is already saved, and a failed apply leaves it shown as available on the invoice.
 *
 * `invoiceIds` = the invoices the person picked in Add Payment (a job with two or more open): the money goes on those only,
 * oldest due first among them, and what they can't take stays on the job. Same steps, each through the same locked apply,
 * so it needs no database change. Safe to repeat: an invoice this payment is already on is skipped, and the payment's
 * remainder is read again before every piece, so a double tap never puts it anywhere twice.
 */
export async function applyJobPaymentToOpenInvoices(
  supabase: SupabaseClient,
  orgId: string,
  jobId: string,
  payment: { id: string; amount_cents: number; funding_status?: string | null },
  createdBy: string | null,
  invoiceIds?: readonly string[]
): Promise<number> {
  if (!(payment.amount_cents > 0) || payment.funding_status === 'pending') return 0
  // THE apply (migration 202612230010): payment row + the job's open invoices locked, so a retry finishes what is left and
  // two payments at once each see what the other applied. Before that migration: the same steps here, unlocked.
  if (!invoiceIds) {
    const { data: rpcApplied, error: rpcError } = await supabase.rpc('apply_job_payment_to_open_invoices', { p_org: orgId, p_job: jobId, p_payment: payment.id, p_created_by: createdBy })
    if (!rpcError) return Number(rpcApplied) || 0
    if (!isMissingFunction(rpcError)) {
      console.error('applyJobPaymentToOpenInvoices failed', jobId, rpcError.message)
      return 0
    }
  }
  try {
    const { data: invoices, error } = await orgDb(supabase, orgId)
      .from('job_invoices')
      .select('*')
      .eq('job_id', jobId)
      .in('status', [...OPEN_INVOICE_STATUSES])
    if (error) throw new Error(error.message)
    const chosen = ((invoices ?? []) as JobInvoice[]).filter((i) => !invoiceIds || invoiceIds.includes(i.id)).sort(oldestDueFirst)
    const givenBack = (await loadGivenBackCents(supabase, jobId, [payment.id])).get(payment.id) ?? 0
    let applied = 0
    for (const inv of chosen) {
      // A refusal means someone else's money landed in between: read both balances again and try the new amount.
      for (let attempt = 0; attempt < 3; attempt++) {
        // org-scope-ok: the payment was just written on this company's job by recordJobPayment
        const { data: apps, error: appsError } = await supabase.from('invoice_payments').select('invoice_id, applied_cents').eq('job_payment_id', payment.id)
        if (appsError) throw new Error(appsError.message)
        const mine = (apps ?? []) as Array<{ invoice_id: string; applied_cents: number }>
        const left = leftToApply(payment.amount_cents, mine.reduce((t, a) => t + a.applied_cents, 0), givenBack)
        if (left <= 0) return applied
        if (mine.some((a) => a.invoice_id === inv.id)) break
        const own = await computeInvoiceBalance(supabase, inv.id)
        const take = Math.min(left, own.balance_cents)
        if (take <= 0) break
        try {
          await applyPaymentToInvoice(supabase, orgId, inv.id, payment.id, take, createdBy)
          applied += take
          break
        } catch (e) {
          console.error('applyJobPaymentToOpenInvoices: not applied', inv.id, (e as Error).message)
        }
      }
    }
    return applied
  } catch (e) {
    console.error('applyJobPaymentToOpenInvoices failed', jobId, (e as Error).message)
    return 0
  }
}

/** Before migration 202611120020 only: the original unlocked path. */
async function legacyApplyPaymentToInvoice(
  supabase: SupabaseClient,
  invoiceId: string,
  jobPaymentId: string,
  appliedCents: number,
  createdBy?: string
): Promise<InvoicePayment> {
  if (appliedCents <= 0) {
    throw new Error('Applied amount must be positive')
  }

  // Verify invoice exists and is not void/draft
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: invoice } = await supabase
    .from('job_invoices')
    .select('status, total_cents, job_id')
    .eq('id', invoiceId)
    .single()

  if (!invoice) {
    throw new Error('Invoice not found')
  }

  if (invoice.status === 'void') {
    throw new Error('Cannot apply payment to voided invoice')
  }

  if (invoice.status === 'draft') {
    throw new Error('Cannot apply payment to draft invoice. Send it first.')
  }

  // An invoice without a job is paid through recordCustomerInvoicePayment (its payment has no job to match on).
  if (!invoice.job_id) {
    throw new Error('Payment not found')
  }

  // Verify payment exists and belongs to same job
  const { data: payment } = await supabase
    // org-scope-ok: job_payments gained org_id only for payments without a job (202611110060); the payment must belong to the invoice's own job (checked just below), and the invoice was verified by findOrgInvoice
    .from('job_payments')
    .select('id, amount_cents, job_id')
    .eq('id', jobPaymentId)
    .single()

  // The payment id comes from the request body: it must be a payment on THIS invoice's job (otherwise any job's,
  // including another company's, payment could be applied here).
  if (!payment || payment.job_id !== invoice.job_id) {
    throw new Error('Payment not found')
  }

  // Check payment isn't already fully applied
  const { data: existingApplications } = await supabase
    .from('invoice_payments')
    .select('applied_cents')
    .eq('job_payment_id', jobPaymentId)

  const totalApplied = (existingApplications || []).reduce((sum, a) => sum + a.applied_cents, 0)
  const remainingPayment = payment.amount_cents - totalApplied

  if (appliedCents > remainingPayment) {
    throw new Error(`Cannot apply ${appliedCents} cents. Only ${remainingPayment} cents remaining from this payment.`)
  }

  // Create the application
  const { data: application, error } = await supabase
    .from('invoice_payments')
    .insert({
      invoice_id: invoiceId,
      job_payment_id: jobPaymentId,
      applied_cents: appliedCents,
      created_by: createdBy,
    })
    .select()
    .single()

  if (error || !application) {
    throw new Error(`Failed to apply payment: ${error?.message || 'Unknown error'}`)
  }

  // Update invoice status based on total applied
  await updateInvoicePaymentStatus(supabase, invoiceId)

  return application as InvoicePayment
}

/**
 * Update invoice status based on applied payments.
 */
async function updateInvoicePaymentStatus(
  supabase: SupabaseClient,
  invoiceId: string
): Promise<void> {
  const balance = await computeInvoiceBalance(supabase, invoiceId)

  let newStatus: InvoiceStatus
  if (balance.is_paid) {
    newStatus = 'paid'
  } else if (balance.applied_cents > 0) {
    newStatus = 'partially_paid'
  } else {
    newStatus = 'sent' // Keep as sent if no payments
  }

  // Only update if status would change (and not void)
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: current } = await supabase
    .from('job_invoices')
    .select('status')
    .eq('id', invoiceId)
    .single()

  if (current && current.status !== 'void' && current.status !== newStatus) {
    // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
    await supabase
      .from('job_invoices')
      .update({ status: newStatus })
      .eq('id', invoiceId)
  }
}

/**
 * The invoice's OWN ledger: total − what has been applied to it (+ paid before an import). Use it only to size a new
 * application (what this invoice can still take). What a customer or the office is told the invoice OWES is THE balance
 * rule, `invoiceOwed` / `loadInvoiceOwed` (lib/invoice-balance.ts), which also counts the job's unapplied payments.
 */
export async function computeInvoiceBalance(
  supabase: SupabaseClient,
  invoiceId: string
): Promise<InvoiceBalance> {
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: invoice } = await supabase
    .from('job_invoices')
    .select('*')
    .eq('id', invoiceId)
    .single()

  if (!invoice) {
    throw new Error('Invoice not found')
  }

  const { data: applications } = await supabase
    .from('invoice_payments')
    .select('applied_cents')
    .eq('invoice_id', invoiceId)

  // Paid here + paid before an import (paid_outside_cents; `*` so this reads the same before migration 202611120040).
  const appliedCents = invoicePaidCents(invoice, (applications || []).reduce((sum, a) => sum + a.applied_cents, 0))
  const balanceCents = invoice.total_cents - appliedCents

  return {
    total_cents: invoice.total_cents,
    applied_cents: appliedCents,
    balance_cents: balanceCents,
    is_paid: balanceCents <= 0,
  }
}

/**
 * Get invoice with all items and payments.
 */
export async function getInvoiceWithDetails(
  supabase: SupabaseClient,
  invoiceId: string
): Promise<InvoiceWithItems | null> {
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: invoice } = await supabase
    .from('job_invoices')
    .select('*')
    .eq('id', invoiceId)
    .single()

  if (!invoice) return null

  const { data: items } = await supabase
    .from('job_invoice_items')
    .select('*')
    .eq('invoice_id', invoiceId)
    .order('sort_order', { ascending: true })

  const { data: payments } = await supabase
    .from('invoice_payments')
    .select('*')
    .eq('invoice_id', invoiceId)
    .order('created_at', { ascending: true })

  // What is owed is THE balance rule (lib/invoice-balance.ts): a job invoice on a job paid in full owes $0 even when the
  // job's payments were never applied to it. `payments` stays the invoice's own applications.
  const owed = invoice.org_id
    ? await invoiceOwed(supabase, invoice.org_id, invoice as JobInvoice)
    : (() => {
        const paid = invoicePaidCents(invoice, (payments || []).reduce((sum, p) => sum + p.applied_cents, 0))
        return { paidCents: paid, balanceCents: invoice.total_cents - paid }
      })()

  return {
    ...invoice,
    items: items || [],
    payments: payments || [],
    applied_cents: owed.paidCents,
    balance_cents: owed.balanceCents,
  } as InvoiceWithItems
}

/**
 * Get all invoices for a job.
 */
export async function getInvoicesForJob(
  supabase: SupabaseClient,
  jobId: string
): Promise<JobInvoice[]> {
  // org-scope-ok: jobId was verified in the caller's company (app/api/ops/jobs/[id]/invoices: production_jobs id + org_id); job_invoices.org_id filter after migration 202611100040
  const { data, error } = await supabase
    .from('job_invoices')
    .select('*')
    .eq('job_id', jobId)
    .order('created_at', { ascending: false })

  if (error) {
    throw new Error(`Failed to fetch invoices: ${error.message}`)
  }

  return (data || []) as JobInvoice[]
}

/** Why this can't be done to the invoice right now, in words for the person who tried (the routes answer 409). */
export class InvoiceRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvoiceRefusal'
  }
}

/**
 * Void an invoice. With money on a job's invoice the person is asked first (InvoiceMoneyConfirm); on yes (`releaseCents` =
 * the amount they saw) the money comes off it and stays on the job in the same transaction as the void (SQL
 * `void_job_invoice_keep_money`, migration 202612290050): no payment is changed, undone or refunded. Before that migration
 * it is refused. Never void around it: the payment would stay attached to a dead invoice and could not go on another.
 */
export async function voidInvoice(
  supabase: SupabaseClient,
  invoiceId: string,
  reason: string,
  /** `onlyIfStatus`: the void is ONE conditional update (`status = onlyIfStatus`); if the invoice moved on meanwhile (e.g. was sent or paid) it throws and changes nothing. */
  opts: { onlyIfStatus?: 'draft' | 'sent' | 'partially_paid'; releaseCents?: number; userId?: string | null; /** The invoice is void already and this is a tap again: what to finish (`voidLeftovers`). Left out = a void invoice is refused. */ finish?: 'records' | 'all' } = {}
): Promise<JobInvoice> {
  if (!reason.trim()) {
    throw new Error('Void reason is required')
  }

  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  const { data: invoice } = await supabase
    .from('job_invoices')
    .select('status')
    .eq('id', invoiceId)
    .single()

  if (!invoice) {
    throw new Error('Invoice not found')
  }

  if (invoice.status === 'void') {
    if (opts.finish) return finishVoid(supabase, invoiceId, { repeat: opts.finish })
    throw new InvoiceRefusal('This invoice is already void')
  }

  // An invoice with money on it stays. Money on it = NET applications (a refund or an undone payment is a negative one, so
  // an invoice given its money back can be voided). An invoice without a job also counts money paid before an import (the
  // DB refuses that one too: job_invoices_void_guard); on a job invoice that money is no payment row, so nothing is stuck.
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice; invoice_payments hang off it
  const { data: applied, error: appliedError } = await supabase.from('invoice_payments').select('applied_cents').eq('invoice_id', invoiceId)
  if (appliedError) throw new Error(`Could not check the payments on this invoice: ${appliedError.message}`)
  // org-scope-ok: same verified invoice
  const { data: owner } = await supabase.from('job_invoices').select('*').eq('id', invoiceId).maybeSingle()
  const netApplied = ((applied ?? []) as Array<{ applied_cents: number }>).reduce((t, a) => t + (Number(a.applied_cents) || 0), 0)
  if (owner && !owner.job_id && invoicePaidCents(owner, netApplied) > 0) {
    throw new InvoiceRefusal("This invoice has a payment on it, so it can't be voided.")
  }
  if (invoice.status === 'paid' && !(owner?.job_id && netApplied > 0)) {
    throw new InvoiceRefusal('This invoice is marked paid and has no payment on it to keep, so it can\'t be voided.')
  }
  if (invoice.status === 'paid' && owner?.job_id && !(await canVoidPaidInvoices(supabase, owner.job_id))) throw new InvoiceRefusal(PAID_NOT_FIXED_PRICE)
  if (owner?.job_id && netApplied > 0) {
    return voidKeepingMoney(supabase, owner as JobInvoice, reason.trim(), opts)
  }

  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice (app/api/invoices/[invoiceId]/*); job_invoices.org_id filter after migration 202611100040
  // Conditional on the status just read, so a payment or a send that lands in between wins and the void changes nothing.
  // org-scope-ok: same verified invoice
  const { data: updated, error } = await supabase
    .from('job_invoices')
    .update({
      status: 'void',
      voided_at: new Date().toISOString(),
      void_reason: reason.trim(),
    })
    .eq('id', invoiceId)
    .eq('status', opts.onlyIfStatus ?? invoice.status)
    .select()
    .maybeSingle()

  if (error) throw new Error(`Failed to void invoice: ${error.message}`)
  if (!updated) throw new InvoiceRefusal('This invoice just changed, so it was not voided. Refresh the page and try again.')

  return finishVoid(supabase, invoiceId, { voided: updated as JobInvoice })
}

/** A void sent again this long after the void finishes what a cut-off server left. Later it is an old screen, and people have worked since. */
const VOID_REPEAT_MS = 60 * 60_000

/**
 * An invoice that is void already is voided again: what may still be finished?
 * - 'nothing': voided over an hour ago (or no time saved). Write nothing.
 * - 'records': QuickBooks, lot lines and the draw's mark, never the commission base or pay: a commission change line made since the void
 *   was removed, so the void had got that far and a person decided after it. Also when that can't be read.
 * - 'all': everything. A base set by hand in the database within that hour can't be told apart (nothing records who set it) and is
 *   worked out again.
 */
export async function voidLeftovers(supabase: SupabaseClient, orgId: string, invoiceId: string): Promise<'nothing' | 'records' | 'all'> {
  // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice
  const { data, error } = await supabase.from('job_invoices').select('job_id, voided_at').eq('id', invoiceId).maybeSingle()
  if (error) throw new Error(`Could not read the void invoice: ${error.message}`)
  const inv = data as { job_id: string | null; voided_at: string | null } | null
  const at = inv?.voided_at ? Date.parse(inv.voided_at) : NaN
  if (!(Date.now() - at <= VOID_REPEAT_MS)) return 'nothing'
  if (!inv?.job_id) return 'all'
  const removed = await orgDb(supabase, orgId).from('payroll_adjustments').select('id').eq('job_id', inv.job_id).eq('kind', 'commission_change').eq('status', 'void').gte('created_at', inv.voided_at as string).limit(1)
  return removed.error || (removed.data ?? []).length > 0 ? 'records' : 'all'
}

/**
 * What follows every void: QuickBooks, lot work lines freed, lot extras base, the draw's mark. `repeat` = the invoice was void already
 * (`voidLeftovers` said what may be finished), and each step only does what is still missing: a QuickBooks line already there is left as
 * it is (sent, skipped or waiting), only lines still on THIS invoice are freed, the base and the pay lines are worked out from what is
 * there now, and a mark that belongs to a newer invoice stays.
 */
async function finishVoid(supabase: SupabaseClient, invoiceId: string, { voided, repeat }: { voided?: JobInvoice; repeat?: 'records' | 'all' } = {}): Promise<JobInvoice> {
  let row = voided
  if (!row) {
    // org-scope-ok: invoiceId was verified in the caller's company by findOrgInvoice
    const { data, error } = await supabase.from('job_invoices').select('*').eq('id', invoiceId).single()
    if (error || !data) throw new Error('The invoice is void, but it could not be read again. Refresh the page.')
    row = data as JobInvoice
  }
  await queueInvoiceForQuickBooks(supabase, row, 'invoice.voided', !!repeat)
  await freeLotWorkLines(supabase, invoiceId)
  // The lines are free again, so the base drops by what this invoice added (no-op for any other job).
  if (repeat !== 'records') await syncLotExtrasCommissionBase(supabase, row.job_id, { catchUp: repeat === 'all' })
  // Last, and never stops the void: nobody owes a rest on this draw any more (no-op off a funding plan).
  if (row.job_id && row.org_id) await clearShortMark(supabase, row.org_id, invoiceId, null)
  return row
}

/** Voiding an invoice with money on it: ask first, naming the amount and where it goes. */
export class InvoiceMoneyConfirm extends InvoiceRefusal {
  constructor(public onInvoiceCents: number) {
    super(`${formatCurrency(onInvoiceCents)} is on this invoice. It stays on the job, ready to go on another invoice.`)
    this.name = 'InvoiceMoneyConfirm'
  }
}

const PAID_NOT_FIXED_PRICE = "This invoice is fully paid, and this job's commission follows its invoices (it is billed by the hour or has lot work), so it can't be voided."

/**
 * May a FULLY PAID invoice of this job be voided with its money kept? Only on a fixed-price job with no lot work: there the commission base is the
 * signed contract, so nothing in commission or payroll moves. SQL void_job_invoice_keep_money refuses the same.
 */
export async function canVoidPaidInvoices(supabase: SupabaseClient, jobId: string): Promise<boolean> {
  // org-scope-ok: jobId was verified in the caller's company (its invoice by findOrgInvoice, or the job route)
  const { data: job, error } = await supabase.from('production_jobs').select('billing_mode').eq('id', jobId).maybeSingle()
  if (error || !job || (job as { billing_mode?: string | null }).billing_mode === 'time_materials') return false
  // org-scope-ok: same verified job
  const { data: lot, error: lotError } = await supabase.from('lot_work_lines').select('id').eq('job_id', jobId).limit(1)
  return !lotError && (lot ?? []).length === 0
}

async function voidKeepingMoney(supabase: SupabaseClient, invoice: JobInvoice, reason: string, opts: { releaseCents?: number; userId?: string | null }): Promise<JobInvoice> {
  const orgId = (invoice.org_id as string | null | undefined) ?? (await orgIdOfInvoice(supabase, invoice))
  if (!orgId) throw new Error('Invoice not found')
  const { data, error } = await supabase.rpc('void_job_invoice_keep_money', {
    p_org: orgId,
    p_invoice: invoice.id,
    p_expected_cents: opts.releaseCents ?? null,
    p_reason: reason,
    p_user: opts.userId ?? null,
  })
  if (error && isMissingFunction(error)) {
    throw new InvoiceRefusal(
      "This invoice has money on it, so it can't be voided yet. First undo the payment: on the job, open Payments and tap Undo payment. Once the job is complete, collected or in an approved pay week, only an owner can undo it. A card or bank payment made online has to be refunded in Stripe."
    )
  }
  if (error?.message?.includes('paid_not_fixed_price')) throw new InvoiceRefusal(PAID_NOT_FIXED_PRICE)
  if (error?.message?.includes('paid_before_import')) throw new InvoiceRefusal("Part of this invoice was paid before it was brought into this system, and that money can't move to another invoice, so it can't be voided.")
  if (error?.message?.includes('invoice_changed')) throw new InvoiceRefusal('The money on this invoice just changed, so it was not voided. Refresh the page and try again.')
  if (error) throw new Error(`Failed to void invoice: ${error.message}`)
  if (opts.releaseCents === undefined) throw new InvoiceMoneyConfirm(Number((data as { on_invoice_cents?: number } | null)?.on_invoice_cents ?? 0))
  return finishVoid(supabase, invoice.id)
}

/**
 * "Void its unpaid invoices" when a job is cancelled (audit M6, 2026-12-23): each draft / sent invoice of the job with
 * no money on it goes through THE void path (voidInvoice: QuickBooks void queued, lot lines freed, base re-synced), as ONE
 * conditional update on the status it was read with, so a payment or send in between wins. Kept (and listed): an invoice
 * with money applied (refund or move it first), one with an online payment in flight, and a paid one. The caller has
 * already checked the person may cancel the job AND bill it; the job's history gets one line naming what was voided.
 */
export async function voidOpenInvoicesForCancelledJob(
  supabase: SupabaseClient,
  orgId: string,
  jobId: string,
  userId: string,
  reason: string
): Promise<{ voided: string[]; kept: string[] }> {
  const { data, error } = await orgDb(supabase, orgId).from('job_invoices').select('id, invoice_number, status').eq('job_id', jobId).in('status', ['draft', ...OPEN_INVOICE_STATUSES])
  if (error) throw new Error(`Could not read the job's invoices: ${error.message}`)
  const rows = (data ?? []) as Array<{ id: string; invoice_number: string; status: 'draft' | 'sent' | 'partially_paid' }>
  const voided: string[] = []
  const kept: string[] = []
  for (const inv of rows) {
    // org-scope-ok: the invoice was just read in this company through orgDb
    const { data: apps } = await supabase.from('invoice_payments').select('applied_cents').eq('invoice_id', inv.id)
    const net = ((apps ?? []) as Array<{ applied_cents: number }>).reduce((t, a) => t + (Number(a.applied_cents) || 0), 0)
    const { data: online } = await orgDb(supabase, orgId).from('online_payments').select('id').eq('invoice_id', inv.id).in('status', ['open', 'processing']).limit(1)
    if (net > 0 || (online ?? []).length > 0) {
      kept.push(inv.invoice_number)
      continue
    }
    try {
      await voidInvoice(supabase, inv.id, reason, { onlyIfStatus: inv.status })
      voided.push(inv.invoice_number)
    } catch (e) {
      console.error('voidOpenInvoicesForCancelledJob: kept', inv.id, (e as Error).message)
      kept.push(inv.invoice_number)
    }
  }
  if (voided.length) await recordJobChanges(supabase, orgId, jobId, userId, 'cancel', [{ field: 'invoices_voided', label: 'Invoices voided', old: null, new: voided.join(', ') }], reason)
  return { voided, kept }
}

/**
 * Duplicate an invoice as a new draft.
 * Useful when needing to revise a sent invoice.
 */
export async function duplicateInvoiceAsDraft(
  supabase: SupabaseClient,
  invoiceId: string,
  createdBy: string
): Promise<JobInvoice> {
  const original = await getInvoiceWithDetails(supabase, invoiceId)
  if (!original) {
    throw new Error('Invoice not found')
  }

  // An invoice without a job holds visits / plan-months: its copy goes through the ONE writer of billed lines, which
  // refuses while the original (or any other live invoice) still holds them — void the original first, then copy it.
  if (!original.job_id) {
    if (!original.org_id || !original.customer_id) throw new Error('Invoice not found')
    const made = await createServiceInvoiceFromLines(supabase, original.org_id, {
      customerId: original.customer_id,
      propertyId: original.property_id ?? null,
      createdBy,
      customerPo: original.customer_po ?? null,
      publicNote: original.public_note,
      internalNote: original.internal_note,
      lines: original.items.map((item) => ({
        description: item.description,
        qty: Number(item.qty),
        unit_price_cents: item.unit_price_cents,
        taxable: item.taxable === true,
        ...(item.work_order_id ? { work_order_id: item.work_order_id } : {}),
        ...(item.service_date ? { service_date: item.service_date } : {}),
        ...(item.service_plan_id ? { service_plan_id: item.service_plan_id } : {}),
        ...(item.billing_month ? { billing_month: item.billing_month } : {}),
        ...(item.unit ? { unit: item.unit } : {}),
      })),
    })
    if (!made.invoiceId) throw new Error(`Void ${original.invoice_number} first — its visits are still billed on it. Then make the copy.`)
    const carried = await keepLotPoOnCopy(supabase, original.org_id, original, made.invoiceId)
    // org-scope-ok: the invoice was just created in original.org_id by create_service_invoice
    const { data: copy } = await supabase.from('job_invoices').select().eq('id', made.invoiceId).eq('org_id', original.org_id).single()
    return { ...(copy as JobInvoice), ...(carried ? { billedToNotice: carried } : {}) }
  }

  // A builder's lot: its copy needs the builder's PO #, and an invoice holding lot work lines is copied only once it is void (a live
  // invoice and its copy would bill the same work twice). The lines go to the copy with a conditional claim, below.
  await assertLotPo(supabase, original.job_id)
  const lotItems = original.items.filter((i) => i.lot_work_line_id)
  if (lotItems.length > 0 && original.status !== 'void') {
    throw new Error(`Void ${original.invoice_number} first — its lot work is billed on it. Then make the copy.`)
  }

  // Create new invoice on the same job.
  const addCopy = () => supabase
    .from('job_invoices')
    .insert({
      job_id: original.job_id,
      created_by: createdBy,
      status: 'draft',
      notes: original.notes,
      public_note: original.public_note,
      internal_note: original.internal_note,
      // A copy is a new invoice: its due day comes from the customer's terms when it is issued, never the old invoice's day.
      due_at: null,
    })
    .select()
    .single()
  let { data: newInvoice, error: invoiceError } = await addCopy()
  // Someone billed this job at the same moment and the database undid this insert completely: do it again.
  if (invoiceError?.code === '40P01') ({ data: newInvoice, error: invoiceError } = await addCopy())

  if (invoiceError || !newInvoice) {
    throw new Error(`Failed to duplicate invoice: ${invoiceError?.message || 'Unknown error'}`)
  }

  // Copy line items (job invoices: never visit links — those only exist on invoices without a job).
  // Lot items: the void original freed its lines; the copy takes back only the ones nobody has billed since (conditional claim, and
  // the items are built from the rows the claim returned). A line already billed elsewhere is simply not copied.
  const claimedLot = new Set<string>()
  if (lotItems.length > 0) {
    const ids = lotItems.map((i) => i.lot_work_line_id as string)
    // org-scope-ok: the line ids come from the verified original's own items
    const { data: claimed } = await supabase.from('lot_work_lines').update({ invoice_id: newInvoice.id, updated_at: new Date().toISOString() }).in('id', ids).is('invoice_id', null).is('removed_at', null).select('id')
    for (const r of (claimed ?? []) as Array<{ id: string }>) claimedLot.add(r.id)
  }
  for (const item of original.items) {
    const lotId = (item as { lot_work_line_id?: string | null }).lot_work_line_id ?? null
    if (lotId && !claimedLot.has(lotId)) continue
    await addInvoiceItem(supabase, newInvoice.id, {
      ...(lotId ? { lot_work_line_id: lotId } : {}),
      description: item.description,
      qty: item.qty,
      unit_price_cents: item.unit_price_cents,
      sort_order: item.sort_order,
      taxable: item.taxable === true,
      ...(item.unit ? { unit: item.unit } : {}),
      ...(item.service_date ? { service_date: item.service_date } : {}),
    })
  }

  // The copy of a voided invoice takes its place on the job's funding plan, decided under the job's lock (SQL funding_relink_copy).
  // Refused or failed = the copy stays off the plan, and the plan shows it as an invoice that is not on it.
  const planOrg = (newInvoice as JobInvoice).org_id ?? original.org_id
  if (original.status === 'void' && original.funding_line_id && planOrg) {
    const { error: planError } = await supabase.rpc('funding_relink_copy', { p_org: planOrg, p_job: original.job_id, p_user: createdBy, p_from: original.id, p_to: newInvoice.id })
    if (planError) console.error('[funding plan] copy not linked', newInvoice.id, planError.message)
    // A mark the void could not take off must not come back to life on its copy.
    else await clearShortMark(supabase, planOrg, newInvoice.id, null)
  }

  const carried = await keepLotPoOnCopy(supabase, (newInvoice as JobInvoice).org_id ?? original.org_id ?? null, original, newInvoice.id)

  // Refresh to get updated totals
  // org-scope-ok: the copy this function just made, on the original's own job
  const { data: refreshed } = await supabase
    .from('job_invoices')
    .select()
    .eq('id', newInvoice.id)
    .single()

  return { ...((refreshed || newInvoice) as JobInvoice), ...(carried ? { billedToNotice: carried } : {}) }
}

/**
 * A copy of an invoice billed on another lot's PO keeps that PO and its budget link together (lib/lot-po-billing-db.ts carryBilledToLot),
 * or falls back to its own PO with a sentence for the person. Loaded lazily: lot-po-billing-db imports this module.
 */
async function keepLotPoOnCopy(supabase: SupabaseClient, orgId: string | null, original: InvoiceWithItems, copyId: string): Promise<string | null> {
  const target = (original as { billed_to_job_id?: string | null }).billed_to_job_id
  if (!target || !orgId) return null
  const { carryBilledToLot } = await import('@/lib/lot-po-billing-db')
  return (await carryBilledToLot(supabase, orgId, { job_id: original.job_id, customer_id: original.customer_id, property_id: original.property_id, billed_to_job_id: target }, copyId)).notice
}

/** A line on an invoice without a job, as create_service_invoice takes it. */
export type ServiceInvoiceLine = {
  description: string
  qty: number
  unit_price_cents: number
  taxable: boolean
  work_order_id?: string
  service_date?: string
  service_plan_id?: string
  billing_month?: string
  unit?: 'hour'
}

/**
 * THE way an invoice without a job is made (Ready to bill, a copy of a voided one): the lines + their totals (the ONE tax
 * calculation, lib/sales-tax.ts, by this customer) go to SQL create_service_invoice in ONE call — all or nothing, so no
 * $0 invoice ever holds visits. `invoiceId: null` = something on it is already billed on a live invoice (`skipped`).
 */
export async function createServiceInvoiceFromLines(
  supabase: SupabaseClient,
  orgId: string,
  p: { customerId: string; propertyId: string | null; createdBy: string | null; lines: ServiceInvoiceLine[]; publicNote?: string | null; internalNote?: string | null; customerPo?: string | null }
): Promise<{ invoiceId: string | null; skipped: unknown[] }> {
  const tax = await computeCustomerSalesTax(
    supabase,
    orgId,
    p.customerId,
    p.lines.map((l) => ({ amountCents: lineTotalCents(l.qty, l.unit_price_cents), taxable: l.taxable === true }))
  )
  const { data, error } = await supabase.rpc('create_service_invoice', {
    p_org: orgId,
    p_customer: p.customerId,
    p_property: p.propertyId,
    p_created_by: p.createdBy,
    p_lines: p.lines,
    p_totals: {
      subtotal_cents: tax.subtotalCents,
      taxable_subtotal_cents: tax.taxableCents,
      tax_cents: tax.taxCents,
      tax_lines: tax.taxLines,
      total_cents: tax.subtotalCents + tax.taxCents,
    },
    p_public_note: p.publicNote ?? null,
    p_internal_note: p.internalNote ?? null,
  })
  if (error) throw new Error(`Failed to create invoice: ${error.message}`)
  const r = (data ?? {}) as { invoice_id?: string | null; skipped?: unknown[] }
  if (r.invoice_id) await copyCustomerPo(supabase, orgId, r.invoice_id, p.customerId, p.customerPo)
  return { invoiceId: r.invoice_id ?? null, skipped: r.skipped ?? [] }
}

/**
 * The PO on an invoice without a job: the caller's, else the customer's default (`customers.default_po`), written to the
 * same `job_invoices.customer_po` column job invoices use (those default from the job by trigger). Best effort and never
 * blocks billing: a database without migration 202611300220 (or 202611300180) simply has no PO to copy.
 */
export async function copyCustomerPo(supabase: SupabaseClient, orgId: string, invoiceId: string, customerId: string, explicit?: string | null): Promise<void> {
  let po = explicit?.trim() || null
  if (!po) {
    const { data, error } = await orgDb(supabase, orgId).from('customers').select('default_po').eq('id', customerId).maybeSingle()
    if (error) return
    po = ((data as { default_po?: string | null } | null)?.default_po ?? '').trim() || null
  }
  if (!po) return
  await orgDb(supabase, orgId).from('job_invoices').update({ customer_po: po.slice(0, 60) }).eq('id', invoiceId).is('customer_po', null)
}

export type CustomerInvoicePayment = {
  amountCents: number
  /** YYYY-MM-DD, the day the money came in. */
  paidAt: string
  method: CustomerPaymentMethod
  note?: string | null
  createdBy: string | null
  /** A processor's payment id (online payments): a retry with the same key returns the first payment, writes nothing. */
  idempotencyKey?: string | null
  /** False when the caller sends one receipt for several payments (a door collection split over invoices). Default true. */
  sendReceipt?: boolean
}

export type RecordPaymentResult =
  | { ok: true; paymentId: string; status: InvoiceStatus; balanceCents: number; duplicate: boolean }
  | { ok: false; status: 400 | 404; error: string }

/**
 * THE way money is recorded on an invoice without a job (recurring service): "Mark paid" today; a card processor's
 * webhook later calls this same function (method 'card', the processor's reference in `note`) — never a second writer.
 * One SQL transaction (record_customer_invoice_payment, migration 202611110060) with the invoice locked: a job_payments
 * row (job_id NULL, org + customer) + its invoice_payments application + the invoice status. Never more than the balance;
 * a draft is issued on the spot (paid at the door). Job invoices keep the job payment flow (applyPaymentToInvoice).
 */
export async function recordCustomerInvoicePayment(
  supabase: SupabaseClient,
  orgId: string,
  invoiceId: string,
  p: CustomerInvoicePayment
): Promise<RecordPaymentResult> {
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) return { ok: false, status: 400, error: 'Enter an amount above zero' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.paidAt) || Number.isNaN(Date.parse(`${p.paidAt}T12:00:00Z`))) return { ok: false, status: 400, error: 'Pick the day it was paid' }
  if (!(CUSTOMER_PAYMENT_METHODS as readonly string[]).includes(p.method)) return { ok: false, status: 400, error: 'Pick how it was paid' }
  const note = typeof p.note === 'string' ? p.note.trim().slice(0, 500) : null
  const { data, error } = await supabase.rpc('record_customer_invoice_payment', {
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount_cents: p.amountCents,
    p_paid_at: p.paidAt,
    p_method: p.method,
    p_note: note || null,
    p_created_by: p.createdBy,
    // Only sent when set, so the call shape is unchanged for "Mark paid".
    ...(p.idempotencyKey ? { p_idempotency_key: p.idempotencyKey } : {}),
  })
  if (error) {
    if (error.code === 'P0002') return { ok: false, status: 404, error: 'Invoice not found' }
    if (error.code === '22023') return { ok: false, status: 400, error: error.message }
    throw new Error(`Failed to record payment: ${error.message}`)
  }
  const r = (data ?? {}) as { payment_id?: string; status?: InvoiceStatus; balance_cents?: number; duplicate?: boolean }
  // A payment on an invoice without a job has no SQL outbox row (record_job_payment is the job writer): queue it here.
  await enqueuePaymentRecorded(supabase, orgId, String(r.payment_id), { amount_cents: p.amountCents, paid_at: p.paidAt, payment_type: 'other', method: p.method, payer: 'other' }).catch((e) => console.error('queue payment for QuickBooks failed', e))
  // The customer's receipt (lib/payment-receipt.ts: the one receipt, shared with recordJobPayment): money in only, never a repeat.
  // Dynamic import: the receipt reaches back into this module through the invoice email.
  if (!r.duplicate && p.sendReceipt !== false) {
    const { sendPaymentReceipt } = await import('@/lib/payment-receipt')
    await sendPaymentReceipt(supabase, orgId, { paymentId: String(r.payment_id), payer: 'homeowner', amountCents: p.amountCents, paidAt: p.paidAt, method: p.method, invoiceId })
  }
  // A plan invoice paid: the seller's recurring commission follows the money (no-op unless a pay plan has the rule; never fails the payment).
  if (!r.duplicate) await (await import('@/lib/payroll-recurring-commission')).followInvoiceMoney(supabase, orgId, invoiceId)
  // Paid in full: a card saved for this one door sale has done its job. Best effort: the payment stands either way, and the card can pay nothing more.
  if (r.status === 'paid') {
    await import('@/lib/online-payments/door-card').then((m) => m.removePaidDoorCard(supabase, orgId, invoiceId)).catch((e) => console.error('remove the door sale card failed', invoiceId, e))
  }
  return { ok: true, paymentId: String(r.payment_id), status: (r.status ?? 'partially_paid') as InvoiceStatus, balanceCents: Number(r.balance_cents ?? 0), duplicate: !!r.duplicate }
}

/**
 * A refund on an invoice without a job (online payments: the processor refunded the customer). One SQL transaction
 * (record_customer_invoice_refund, migration 202611120020): a NEGATIVE job_payments row + a negative application, so the
 * invoice balance re-opens by the refund. Never more than the net paid; idempotent by the processor's refund id.
 */
export async function recordCustomerInvoiceRefund(
  supabase: SupabaseClient,
  orgId: string,
  invoiceId: string,
  p: { amountCents: number; paidAt: string; method: CustomerPaymentMethod; note: string | null; idempotencyKey: string; unapplyCents?: number }
): Promise<{ ok: true; paymentId: string; duplicate: boolean } | { ok: false; status: 400 | 404; error: string }> {
  const { data, error } = await supabase.rpc('record_customer_invoice_refund', {
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount_cents: p.amountCents,
    p_paid_at: p.paidAt,
    p_method: p.method,
    p_note: p.note,
    p_idempotency_key: p.idempotencyKey,
    // How much comes back off the invoice (capped per payment by the caller); the money row is always the full refund.
    p_unapply_cents: p.unapplyCents ?? p.amountCents,
  })
  if (error) {
    if (error.code === 'P0002') return { ok: false, status: 404, error: 'Invoice not found' }
    if (error.code === '22023') return { ok: false, status: 400, error: error.message }
    throw new Error(`Failed to record refund: ${error.message}`)
  }
  const r = (data ?? {}) as { payment_id?: string; duplicate?: boolean }
  await enqueuePaymentRecorded(supabase, orgId, String(r.payment_id), { amount_cents: -Math.abs(p.amountCents), paid_at: p.paidAt, payment_type: 'other', method: p.method, payer: 'other' }, 'payment.refunded').catch((e) => console.error('queue refund for QuickBooks failed', e))
  if (!r.duplicate) await (await import('@/lib/payroll-recurring-commission')).followInvoiceMoney(supabase, orgId, invoiceId) // a refund takes it back
  return { ok: true, paymentId: String(r.payment_id), duplicate: !!r.duplicate }
}

/**
 * Take a refund (or lost dispute) back off the job invoice it paid: a negative application for the refund's own negative
 * job payment, through the same locked SQL as payments (`apply_job_invoice_payment`). `unapplyCents` is how much comes
 * off THIS invoice (the caller caps it to what the original payment applied — an overpayment's refund takes nothing
 * back). Idempotent per refund payment. Returns the cents taken back NOW (0 on a repeat); the caller ends with `clearShortMark` when it is not 0.
 */
export async function applyRefundToInvoice(
  supabase: SupabaseClient,
  orgId: string,
  invoiceId: string,
  refundPaymentId: string,
  unapplyCents: number
): Promise<number> {
  if (!(unapplyCents > 0)) return 0
  const { data, error } = await supabase.rpc('apply_job_invoice_payment', {
    p_org: orgId,
    p_invoice: invoiceId,
    p_payment: refundPaymentId,
    p_applied_cents: -unapplyCents,
    p_created_by: null,
  })
  if (error) throw new Error(`Failed to apply refund: ${error.message}`)
  return Math.abs(Number((data as { applied_cents?: number } | null)?.applied_cents ?? 0))
}

/**
 * Format cents as currency string.
 */
export function formatInvoiceCurrency(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100)
}

/** An invoice line as an import brings it (Jobber's own lines + one balancing line; see lib/jobber-import/plan.ts). */
export type ImportedInvoiceLine = { description: string; qty: number; unit_price_cents: number; line_total_cents: number; taxable: boolean }

export const IMPORTED_INVOICE_COLUMNS =
  'id, invoice_number, status, issued_at, due_at, subtotal_cents, tax_cents, tax_lines, total_cents, paid_outside_cents, public_note, internal_note, void_reason, customer_id, property_id, import_source, import_source_id'

/**
 * An invoice brought over from another system (Move from Jobber) with ITS status, totals and balance — never recomputed
 * with this company's tax rules and never given a payment row: money already paid there is `paid_outside_cents`
 * (migration 202611120040), which every balance reader subtracts. Always an invoice without a job (customer + property).
 * Lines are written after the header; if they can't be, the header is removed so no empty invoice is left.
 */
export async function insertImportedInvoice(
  supabase: SupabaseClient,
  orgId: string,
  p: {
    customerId: string
    propertyId: string | null
    createdBy: string
    header: Record<string, unknown>
    lines: ImportedInvoiceLine[]
    importSourceId: string
  }
): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; error: string; duplicate?: boolean }> {
  const db = orgDb(supabase, orgId)
  const isVoid = p.header.status === 'void'
  const { data, error } = await db
    .from('job_invoices')
    .insert({
      ...p.header,
      job_id: null,
      customer_id: p.customerId,
      property_id: p.propertyId,
      invoice_kind: 'service',
      created_by: p.createdBy,
      voided_at: isVoid ? new Date().toISOString() : null,
      import_source: 'jobber',
      import_source_id: p.importSourceId,
    })
    .select(IMPORTED_INVOICE_COLUMNS)
    .single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not save the invoice', duplicate: error?.code === '23505' }
  const row = data as Record<string, unknown>
  const items = await replaceImportedInvoiceLines(supabase, String(row.id), p.lines)
  if (!items.ok) {
    await db.from('job_invoices').delete().eq('id', row.id)
    return { ok: false, error: items.error }
  }
  return { ok: true, row }
}

/** The lines of an imported invoice (the invoice was loaded company-scoped by the caller). */
export async function replaceImportedInvoiceLines(supabase: SupabaseClient, invoiceId: string, lines: ImportedInvoiceLine[]): Promise<{ ok: true } | { ok: false; error: string }> {
  // job_invoice_items has no org_id; the invoice is the tenant anchor (checked by the caller).
  const del = await supabase.from('job_invoice_items').delete().eq('invoice_id', invoiceId)
  if (del.error) return { ok: false, error: del.error.message }
  if (!lines.length) return { ok: true }
  const { error } = await supabase.from('job_invoice_items').insert(
    lines.map((l, i) => ({
      invoice_id: invoiceId,
      description: l.description.slice(0, 1000) || 'Item',
      qty: l.qty,
      unit_price_cents: l.unit_price_cents,
      line_total_cents: l.line_total_cents,
      taxable: l.taxable,
      sort_order: i,
    }))
  )
  return error ? { ok: false, error: error.message } : { ok: true }
}
