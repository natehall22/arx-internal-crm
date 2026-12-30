/**
 * THE invoice as the customer sees it — one model for the printed page (/invoices/[id]/print) and the customer email
 * (lib/invoice-email.ts), so the two can't disagree. Company identity comes from the org row (lib/org-brand.ts), never
 * from code. Job invoices resolve "bill to" exactly as the print page always has (job customer → project customer →
 * latest proposal → "Customer"); invoices without a job (recurring service) bill their own customer at the invoice's
 * property (else the customer's address).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { formatPhone } from '@/lib/format'
import { paperPayerOf, type ClientRest, type OutsidePayer } from '@/lib/funding/invoice-payer'
import { ORG_BRAND_COLUMNS, resolveOrgBrand } from '@/lib/org-brand'
import { invoiceTaxRows } from '@/lib/sales-tax'
import { loadPaidOn } from '@/lib/invoice-paid-on'
import { hidesLinePrices, withoutLinePrices, type InvoiceDocItem } from '@/lib/invoice-line-prices'
import { invoiceOwed } from '@/lib/invoice-balance'
import type { JobInvoice, JobInvoiceItem } from '@/lib/types/invoices'
import { isUuid } from '@/lib/uuid'

export interface InvoiceBillTo {
  name: string
  address: string
  email: string | null
  phone: string | null
  /** false = the job has no linked customer and the name/address came from a proposal or a placeholder. */
  isLinked: boolean
  /** Only on an invoice a bank or an investor pays (lib/funding/invoice-payer.ts): the lines under its name (contact, loan, client, house). Set = this is NOT the client. */
  reference?: string[]
}

export interface InvoiceDocument {
  invoice: JobInvoice
  items: InvoiceDocItem[]
  /** Some or all line prices are not for this reader and are null in `items` (lib/invoice-line-prices.ts). */
  linePricesHidden?: true
  appliedCents: number
  balanceCents: number
  isPaid: boolean
  /** The day it was paid in full (lib/invoice-paid-on.ts); null = not paid, or not known. */
  paidOn?: string | null
  taxRows: Array<{ label: string; amountCents: number }>
  company: { legalName: string; address: string; phone: string; email: string }
  billTo: InvoiceBillTo
}

/** Not a placeholder address (imports used `@none.com`, "none", "n/a"). */
export function isUsableCustomerEmail(email: string | null | undefined): boolean {
  if (!email) return false
  const trimmed = email.trim().toLowerCase()
  if (!trimmed) return false
  if (trimmed.endsWith('@none.com')) return false
  if (trimmed === 'none' || trimmed === 'n/a') return false
  return trimmed.includes('@')
}

type CustomerRow = { name?: string | null; email?: string | null; phone?: string | null; address_text?: string | null } | null
type ProposalRow = { customer_name?: string | null; customer_email?: string | null; customer_phone?: string | null; customer_address?: string | null } | null

/** Pure: the job invoice "bill to" chain (unchanged from the original print page). */
export function resolveJobBillTo(jobCustomer: CustomerRow, projectCustomer: CustomerRow, proposal: ProposalRow, jobAddress: string): InvoiceBillTo {
  for (const c of [jobCustomer, projectCustomer]) {
    if (c?.name) {
      return {
        name: c.name,
        address: c.address_text || jobAddress,
        email: isUsableCustomerEmail(c.email) ? (c.email as string) : null,
        phone: c.phone || null,
        isLinked: true,
      }
    }
  }
  if (proposal?.customer_name) {
    return {
      name: proposal.customer_name,
      address: proposal.customer_address || jobAddress,
      email: isUsableCustomerEmail(proposal.customer_email) ? (proposal.customer_email as string) : null,
      phone: proposal.customer_phone || null,
      isLinked: false,
    }
  }
  return { name: 'Customer', address: jobAddress, email: null, phone: null, isLinked: false }
}

// The key is named: billed_to_job_id also points at production_jobs, so an unnamed embed is refused as ambiguous.
const INVOICE_WITH_JOB = '*, production_jobs!job_invoices_job_id_fkey!inner(org_id)'

/**
 * An invoice the caller's company may print, by id or by invoice number (numbers are unique per company only,
 * migration 202611100040). Job invoices scope through the job; invoices without a job through their own org_id.
 */
export async function findPrintableInvoice(admin: SupabaseClient, orgId: string, idOrNumber: string): Promise<JobInvoice | null> {
  if (!orgId || !idOrNumber) return null
  const byId = isUuid(idOrNumber)
  const strip = (row: Record<string, unknown> | null): JobInvoice | null => {
    if (!row) return null
    const { production_jobs: pj, ...rest } = row as Record<string, unknown> & { production_jobs?: { org_id?: string } | null }
    if (rest.job_id ? pj?.org_id !== orgId : rest.org_id !== orgId) return null
    return rest as unknown as JobInvoice
  }
  if (byId) {
    const { data, error } = await admin
      // org-scope-ok: company filter is .eq('production_jobs.org_id', orgId) on the !inner parent-job join, re-checked in strip()
      .from('job_invoices')
      .select(INVOICE_WITH_JOB)
      .eq('id', idOrNumber)
      .eq('production_jobs.org_id', orgId)
      .maybeSingle()
    if (error) throw new Error(`invoice lookup: ${error.message}`)
    const found = strip(data as Record<string, unknown> | null)
    if (found) return found
    const { data: own } = await admin.from('job_invoices').select('*').eq('id', idOrNumber).eq('org_id', orgId).is('job_id', null).maybeSingle()
    const ownFound = strip(own as Record<string, unknown> | null)
    if (ownFound) return ownFound
  }
  // org-scope-ok: company filter is .eq('production_jobs.org_id', orgId) on the !inner parent-job join, re-checked in strip()
  const { data: byNumber, error: numberError } = await admin
    .from('job_invoices')
    .select(INVOICE_WITH_JOB)
    .eq('invoice_number', idOrNumber)
    .eq('production_jobs.org_id', orgId)
    .maybeSingle()
  if (numberError) throw new Error(`invoice lookup: ${numberError.message}`)
  const numbered = strip(byNumber as Record<string, unknown> | null)
  if (numbered) return numbered
  const { data: ownByNumber } = await admin.from('job_invoices').select('*').eq('invoice_number', idOrNumber).eq('org_id', orgId).is('job_id', null).maybeSingle()
  return strip(ownByNumber as Record<string, unknown> | null)
}

async function billToForJob(admin: SupabaseClient, orgId: string, jobId: string): Promise<InvoiceBillTo> {
  // org-scope-ok: jobId is the parent job of an invoice findPrintableInvoice verified in orgId
  const { data: job } = await admin.from('production_jobs').select('id, address_text, customer_id, project_id').eq('id', jobId).eq('org_id', orgId).maybeSingle()
  const [jobCustomer, project] = await Promise.all([
    job?.customer_id
      ? admin.from('customers').select('name, email, phone, address_text').eq('id', job.customer_id).eq('org_id', orgId).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
    job?.project_id ? admin.from('projects').select('id, customer_id').eq('id', job.project_id).eq('org_id', orgId).maybeSingle().then((r) => r.data) : Promise.resolve(null),
  ])
  const [projectCustomer, proposal] = await Promise.all([
    project?.customer_id
      ? admin.from('customers').select('name, email, phone, address_text').eq('id', project.customer_id).eq('org_id', orgId).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
    job?.project_id
      ? admin
          .from('proposals')
          .select('customer_name, customer_email, customer_phone, customer_address')
          .eq('project_id', job.project_id)
          .eq('org_id', orgId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
          .then((r) => r.data)
      : Promise.resolve(null),
  ])
  return resolveJobBillTo(jobCustomer as CustomerRow, projectCustomer as CustomerRow, proposal as ProposalRow, (job?.address_text as string | null) || '')
}

async function billToForCustomer(admin: SupabaseClient, orgId: string, customerId: string, propertyId: string | null): Promise<InvoiceBillTo> {
  const [{ data: c }, property] = await Promise.all([
    admin.from('customers').select('name, email, phone, address_text').eq('id', customerId).eq('org_id', orgId).maybeSingle(),
    propertyId
      ? admin.from('properties').select('address_text').eq('id', propertyId).eq('org_id', orgId).maybeSingle().then((r) => r.data as { address_text?: string | null } | null)
      : Promise.resolve(null),
  ])
  const row = c as CustomerRow
  return {
    name: row?.name || 'Customer',
    address: property?.address_text || row?.address_text || '',
    email: isUsableCustomerEmail(row?.email) ? (row?.email as string) : null,
    phone: row?.phone || null,
    isLinked: !!row?.name,
  }
}

/** Pure: a bank's or investor's invoice carries ITS name, contact and loan number; the client and the house are only what it is for. */
export function billToOutside(p: OutsidePayer, client: InvoiceBillTo, jobAddress: string): InvoiceBillTo {
  return {
    name: p.name,
    address: '',
    email: isUsableCustomerEmail(p.email) ? (p.email as string).trim() : null,
    phone: p.phone || null,
    isLinked: true,
    reference: [p.contactName ? `Attn: ${p.contactName}` : '', p.loanNumber ? `Loan ${p.loanNumber}` : '', `Client: ${client.name}`, jobAddress ? `House: ${jobAddress}` : ''].filter(Boolean),
  }
}

async function jobInvoicePaper(admin: SupabaseClient, orgId: string, invoice: JobInvoice, jobId: string, office: boolean): Promise<{ billTo: InvoiceBillTo; rest: ClientRest | null }> {
  const [client, { outside, rest }] = await Promise.all([billToForJob(admin, orgId, jobId), paperPayerOf(admin, orgId, invoice.id, office)])
  if (!outside) return { billTo: client, rest }
  const { data: job } = await admin.from('production_jobs').select('address_text').eq('id', jobId).eq('org_id', orgId).maybeSingle()
  return { billTo: billToOutside(outside, client, (job as { address_text?: string | null } | null)?.address_text || client.address), rest: null }
}

/** Pure: the client owes only the rest of a short draw, so their paper has that one line. Not the draw, what was held or what the bank paid. */
export function restDocument(doc: InvoiceDocument, rest: ClientRest): InvoiceDocument {
  const balanceCents = Math.min(doc.balanceCents, rest.totalCents)
  return {
    ...doc,
    invoice: { ...doc.invoice, subtotal_cents: rest.totalCents, tax_cents: 0, total_cents: rest.totalCents, public_note: null, notes: null },
    items: [{ id: `rest-${doc.invoice.id}`, invoice_id: doc.invoice.id, description: rest.label, qty: 1, unit_price_cents: rest.totalCents, line_total_cents: rest.totalCents, sort_order: 0 } as JobInvoiceItem],
    taxRows: [],
    appliedCents: rest.totalCents - Math.max(0, balanceCents),
    balanceCents,
    isPaid: balanceCents <= 0,
    // The day belongs to the whole draw, bank money included, not to what the client paid.
    paidOn: null,
  }
}

/** How the job is billed (`time_materials` = by the hour), or null: a fixed price, or not readable. */
async function jobBillingMode(admin: SupabaseClient, orgId: string, jobId: string): Promise<string | null> {
  const { data, error } = await admin.from('production_jobs').select('billing_mode').eq('id', jobId).eq('org_id', orgId).maybeSingle()
  if (error) console.error('loadInvoiceDocument: billing mode not readable, read as a fixed price', jobId, error.message)
  return (data as { billing_mode?: string | null } | null)?.billing_mode ?? null
}

/**
 * The whole document for an invoice already found in `orgId` (findOrgInvoice / findPrintableInvoice), as the one who owes it now gets it.
 * `office` = our own copy: always as it was billed, whoever was marked for the rest of a short draw since.
 * A fixed-price job's line prices are left out for everyone who reads it as a customer, our printed copy included (it is the paper the
 * customer gets; staff see the lines on the invoice window). `linePrices` = a person
 * chose for this copy, whatever the rule says: true keeps them, false leaves them out. Only the insurance carrier's copy asks.
 */
export async function loadInvoiceDocument(admin: SupabaseClient, orgId: string, invoice: JobInvoice, opts: { office?: boolean; linePrices?: boolean } = {}): Promise<InvoiceDocument> {
  const [itemsRes, owed, orgRes, paper, billingMode] = await Promise.all([
    admin.from('job_invoice_items').select('*').eq('invoice_id', invoice.id).order('sort_order', { ascending: true }),
    // THE balance rule (lib/invoice-balance.ts): a job invoice on a job paid in full owes $0, whatever was applied to it.
    invoiceOwed(admin, orgId, invoice),
    admin.from('orgs').select(`${ORG_BRAND_COLUMNS}, settings`).eq('id', orgId).maybeSingle(),
    invoice.job_id
      ? jobInvoicePaper(admin, orgId, invoice, invoice.job_id, opts.office === true)
      : billToForCustomer(admin, orgId, String(invoice.customer_id), invoice.property_id ?? null).then((billTo) => ({ billTo, rest: null })),
    invoice.job_id ? jobBillingMode(admin, orgId, invoice.job_id) : null,
  ])
  const appliedCents = owed.paidCents
  const balanceCents = owed.balanceCents
  // A failed org read is neutral (no company identity), never another company's.
  if (orgRes.error) console.error('loadInvoiceDocument: org row not readable, using a neutral company block', orgId, orgRes.error)
  const org = (orgRes.error ? null : orgRes.data) as { name?: string | null; address?: string | null; phone?: string | null; email?: string | null; settings?: Record<string, unknown> | null } | null
  // Invoices carry the legal entity name: settings.brand.legalName (owners edit it in Settings), else the company name.
  const brand = resolveOrgBrand(org)
  const doc: InvoiceDocument = {
    invoice,
    items: (itemsRes.data ?? []) as JobInvoiceItem[],
    appliedCents,
    balanceCents,
    isPaid: balanceCents <= 0,
    paidOn: balanceCents <= 0 && invoice.status !== 'void' ? ((await loadPaidOn(admin, [invoice])).get(invoice.id) ?? null) : null,
    taxRows: invoiceTaxRows(invoice, (itemsRes.data ?? []) as JobInvoiceItem[]),
    company: {
      legalName: brand.legalName,
      address: brand.address,
      phone: org?.phone ? formatPhone(org.phone) : '',
      email: org?.email || '',
    },
    billTo: paper.billTo,
  }
  const hide = opts.linePrices === undefined ? hidesLinePrices({ settings: org?.settings, jobId: invoice.job_id, billingMode }) : !opts.linePrices
  const shown = paper.rest ? restDocument(doc, paper.rest) : doc
  return hide ? withoutLinePrices(shown, { every: opts.linePrices === false }) : shown
}
