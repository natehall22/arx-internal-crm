import { collectionInvoiceFields, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { evaluateJobCollection, type JobCollection } from '@/lib/job-collection'
import { formatCents, formatDateShort } from '@/lib/format'
import { isOpenInvoiceStatus, oldestDueFirst } from '@/lib/invoice-lines'
import { invoiceDaysOverdue } from '@/lib/payment-terms'
import { quoteSent } from '@/lib/customer-file/stage'
import { invoiceStatusLabel } from '@/lib/types/invoices'

/**
 * The Customer File's one list (quotes, agreements, jobs, invoices) and its money summary. Pure: the rows come from reads the
 * caller has already limited to what the viewer may see; the flags here decide which kinds are listed and whether any amount is.
 */
export type QuoteRow = { id: string; opportunity_id: string | null; proposal_number?: string | null; title?: string | null; status: string | null; total?: number | string | null; created_at?: string | null; sent_at?: string | null }
export type AgreementRow = { id: string; opportunity_id: string | null; status: string | null; quote_approval_id?: string | null; agreement_type?: string | null; created_at?: string | null; customer_signed_at?: string | null; pdf_url?: string | null }
export type JobRow = { id: string; /** Null = no deal (a lot or builder job). */ opportunity_id: string | null; job_number: string | null; status: string; sale_amount: number | null; scheduled_date: string | null; created_at?: string | null; allow_close_with_balance?: boolean | null; close_balance_by?: string | null; billing_mode?: string | null; property_id?: string | null }
export type InvoiceRow = { id: string; job_id: string | null; invoice_number: string | null; status: string | null; total_cents: number | null; created_at: string | null; due_at?: string | null; issued_at?: string | null; sent_at?: string | null; sent_to_email?: string | null; invoice_kind?: string | null; /** What it still owes by Billing's rule (computeInvoiceOwed); unset = not computed. */ owed_cents?: number; /** The bank or investor that owes it: not this customer's to pay. */ billed_to?: string }
export type PaymentRow = { job_id: string; amount_cents: number | null; funding_status: string | null }

export type FileRecord = {
  key: string
  type: string
  number: string
  /** ISO timestamp or yyyy-mm-dd; null = none to say. */
  date: string | null
  dateWord: string
  status: { domain: 'proposal' | 'contract' | 'job' | 'invoice'; value: string; label?: string }
  /** Dollars; null = no amount to show (none, or the viewer may not see it). */
  amount: number | null
  href: string
  action: string
  newTab?: boolean
  /** Set only when the customer has more than one deal: this row belongs to a deal OTHER than the one the page is on. */
  otherDeal?: boolean
  /** An unpaid invoice not yet late: "Due Nov 8", said instead of the date. */
  due?: string
  /** An unpaid invoice past its day: "32 days late" is its pill, and the date says when it went out. */
  late?: string
  /** Said after the date: a late invoice that is part paid. */
  note?: string
  /** An invoice row opens in the invoice window. */
  invoiceId?: string
}

export type FileRecordsInput = {
  customerId: string
  quotes: QuoteRow[]
  agreements: AgreementRow[]
  jobs: JobRow[]
  invoices: InvoiceRow[]
  /** Jobs whose money is all in (lib/job-collection.ts): an issued invoice of one reads Paid. */
  paidJobs?: ReadonlySet<string>
  /** Given when the customer has several deals: the OTHER deals' rows are marked. */
  markDeal?: string | null
  words: { quote: string; job: string }
  /** Today and the company's zone: unpaid invoices say when they are due, and a resent quote its latest send. */
  today?: string
  zone?: string
  /** quote id → its latest recorded send (lib/quotes/last-sent.ts). */
  lastSends?: ReadonlyMap<string, string>
  /** Quote-approval companies: is this quote still out? Its row then says "Awaiting approval", the file's one wording. */
  awaiting?: (q: QuoteRow) => boolean
  see: { quotes: boolean; quoteAmounts: boolean; agreements: boolean; jobs: boolean; money: boolean }
  agreementHref: (a: AgreementRow) => { href: string; action: string; newTab?: boolean }
}

/** "Due Nov 8" or "49 days late" for money still owed; '' when no due day is on file. */
export function dueWords(dueAt: string | null | undefined, today: string): string {
  if (!dueAt) return ''
  const late = invoiceDaysOverdue(dueAt, today, 1)
  return late > 0 ? `${late} day${late === 1 ? '' : 's'} late` : `Due ${formatDateShort(dueAt.slice(0, 10))}`
}

/** Is money still to come on this invoice (its status, a job not already paid in full, and Billing's owed figure not $0)? */
export function invoiceUnpaid(v: InvoiceRow, paidJobs?: ReadonlySet<string>): boolean {
  return isOpenInvoiceStatus(v.status) && !(v.job_id && paidJobs?.has(v.job_id)) && v.owed_cents !== 0
}

/** A job's page: in its deal's file, or (a lot job, no deal) the job page itself. */
export function fileJobHref(customerId: string, job: { id: string; opportunity_id: string | null }): string {
  return job.opportunity_id ? `/c/${customerId}/d/${job.opportunity_id}/job` : `/ops/jobs/${job.id}`
}

/** The invoice pill: 'sent' with no address says it was not emailed (invoiceStatusLabel's words). */
function invoicePill(value: string, emailedTo: string | null | undefined): { domain: 'invoice'; value: string; label?: string } {
  return value === 'sent' && !emailedTo?.trim() ? { domain: 'invoice', value, label: invoiceStatusLabel('sent', undefined, '') } : { domain: 'invoice', value }
}

export function buildRecords(i: FileRecordsInput): FileRecord[] {
  const out: FileRecord[] = []
  const mine = (opp: string | null | undefined) => (i.markDeal && opp && opp !== i.markDeal ? { otherDeal: true } : {})
  const jobDeal = new Map(i.jobs.map((j) => [j.id, j.opportunity_id]))
  if (i.see.quotes) {
    for (const q of i.quotes) {
      const sent = i.zone ? quoteSent(q.sent_at, i.lastSends?.get(q.id), i.zone) : null
      const when = sent?.day ? { date: sent.resent ? i.lastSends!.get(q.id)! : q.sent_at || i.lastSends!.get(q.id)!, dateWord: sent.resent ? 'Resent' : 'Sent' } : { date: q.sent_at || q.created_at || null, dateWord: q.sent_at ? 'Sent' : 'Made' }
      out.push({ ...mine(q.opportunity_id), key: `q:${q.id}`, type: i.words.quote, number: q.proposal_number || q.title || '', ...when, status: { domain: 'proposal', value: q.status || 'draft', ...(i.awaiting?.(q) ? { label: 'Awaiting approval' } : {}) }, amount: i.see.quoteAmounts && q.total != null ? Number(q.total) : null, href: `/proposals/${q.id}`, action: 'Open' })
    }
  }
  if (i.see.agreements) {
    for (const a of i.agreements) {
      const approval = !!a.quote_approval_id
      out.push({ ...mine(a.opportunity_id), key: `a:${a.id}`, type: approval ? 'Approval' : 'Agreement', number: '', date: a.customer_signed_at || a.created_at || null, dateWord: a.customer_signed_at ? (approval ? 'Approved' : 'Signed') : 'Made', status: { domain: 'contract', value: a.status || 'pending_customer', ...(approval && a.status === 'completed' ? { label: 'Approved' } : {}) }, amount: null, ...i.agreementHref(a) })
    }
  }
  if (i.see.jobs) {
    for (const j of i.jobs) {
      out.push({ ...mine(j.opportunity_id), key: `j:${j.id}`, type: i.words.job, number: j.job_number || '', date: j.scheduled_date || j.created_at || null, dateWord: j.scheduled_date ? 'Scheduled' : 'Made', status: { domain: 'job', value: j.status }, amount: i.see.money && j.sale_amount != null ? Number(j.sale_amount) : null, href: fileJobHref(i.customerId, j), action: 'Open' })
    }
  }
  if (i.see.money) {
    for (const v of i.invoices) {
      const issued = v.status !== 'draft' && v.status !== 'void'
      const unpaid = !!i.today && invoiceUnpaid(v, i.paidJobs)
      const late = unpaid && invoiceDaysOverdue(v.due_at, i.today!, 1) > 0
      const words = unpaid ? dueWords(v.due_at, i.today!) : ''
      // Late: the pill says how late, so the date says when it went out (emailed; else the day it was issued).
      // sent_at is stamped on every issue: only an address it went to means it was sent.
      const sentAt = v.sent_to_email?.trim() ? v.sent_at : null
      const dated = !late ? { date: v.created_at, dateWord: 'Made', ...(words ? { due: words } : {}) } : { date: sentAt || v.issued_at || v.created_at, dateWord: sentAt ? 'Sent' : v.issued_at ? 'Issued' : 'Made', late: words, ...(v.status === 'partially_paid' ? { note: 'Partly paid' } : {}) }
      out.push({ ...mine(v.job_id ? jobDeal.get(v.job_id) : null), key: `i:${v.id}`, invoiceId: v.id, ...dated, type: 'Invoice', number: v.invoice_number || '', status: invoicePill(issued && v.job_id && i.paidJobs?.has(v.job_id) ? 'paid' : v.status || 'draft', v.sent_to_email), amount: v.total_cents == null ? null : v.total_cents / 100, href: `/invoices/${v.id}/print`, action: 'View', newTab: true })
    }
  }
  // Newest first; a row with no date goes last.
  return out.sort((a, b) => Date.parse(b.date ?? '1970-01-01') - Date.parse(a.date ?? '1970-01-01'))
}

export type FileMoney = { totalCents: number; paidCents: number; owedCents: number; jobs: number; unpriced: number; paidJobs: Set<string>; /** Issued invoices with no job counted into the totals. */ invoices: number; /** Jobs with money still owed, in the list's order. */ owingJobIds: string[]; /** What a super admin closed jobs short of: neither paid nor owed. */ closedShortCents: number }

/** Total / paid / owed across these jobs by THE paid-in-full rule. Cancelled jobs owe nothing and are left out. */
export function moneyOf(jobs: JobRow[], payments: PaymentRow[], facts: ReadonlyMap<string, JobInvoiceFacts>, /** Filled with each job's collection answer (cancelled ones too, as Billing reads them). */ collections?: Map<string, JobCollection>): FileMoney {
  const out: FileMoney = { totalCents: 0, paidCents: 0, owedCents: 0, jobs: 0, unpriced: 0, paidJobs: new Set(), invoices: 0, closedShortCents: 0, owingJobIds: [] }
  for (const j of jobs) {
    const c = evaluateJobCollection({
      ...collectionInvoiceFields(facts.get(j.id)),
      saleAmount: j.sale_amount,
      payments: payments.filter((p) => p.job_id === j.id),
      allowCloseWithBalance: j.allow_close_with_balance,
      closeBalanceBy: j.close_balance_by,
    })
    collections?.set(j.id, c)
    if (j.status === 'cancelled') continue
    out.paidCents += c.collectedCents
    if (c.missingSaleAmount) {
      out.unpriced += 1
      continue
    }
    out.jobs += 1
    out.totalCents += c.requiredCents
    if (c.forcedPaidInFull && !c.paidByPayments) out.closedShortCents += Math.max(0, c.remainingCents)
    if (c.paidInFull) out.paidJobs.add(j.id)
    else if (c.remainingCents > 0) {
      out.owedCents += c.remainingCents
      out.owingJobIds.push(j.id)
    }
  }
  return out
}

/**
 * The due words beside the total. A date never stands next to money it is not about: when the invoices behind it (all that
 * are late, else all due on the soonest day) ask for less than the total, their own amount is said with them.
 */
function headerDue(unpaid: InvoiceRow[], owedCents: number, today: string): string {
  const first = unpaid[0]
  const words = dueWords(first?.due_at, today)
  if (!words) return ''
  const late = invoiceDaysOverdue(first.due_at, today, 1) > 0
  const these = unpaid.filter((v) => (late ? invoiceDaysOverdue(v.due_at, today, 1) > 0 : v.due_at?.slice(0, 10) === first.due_at?.slice(0, 10)))
  const cents = these.reduce((sum, v) => sum + (v.owed_cents ?? v.total_cents ?? 0), 0)
  if (cents >= owedCents) return words
  const what = these.every((v) => v.invoice_kind === 'deposit') ? 'Deposit ' : ''
  return `${what}${formatCents(cents)} ${late ? words : words.replace(/^Due/, 'due')}`
}

/** What the header says about money: the same totals as the money card, and the unpaid invoice to open. */
export type HeaderMoney = { label: string; owedCents: number; paidCents: number; totalCents: number; closedShortCents: number; due: string; invoiceId: string | null; /** The first job that still owes (when there is no unpaid invoice to open). */ owingJobId: string | null }

/** Null when there is nothing to total (the viewer may not see money, or no priced work and no invoice). */
export function headerMoney(money: FileMoney | null, invoices: InvoiceRow[], today: string, label = 'Owed'): HeaderMoney | null {
  if (!money || (money.jobs === 0 && money.invoices === 0)) return null
  const unpaid = money.owedCents > 0 ? invoices.filter((v) => !v.billed_to && invoiceUnpaid(v, money.paidJobs)).sort((a, b) => oldestDueFirst({ ...a, created_at: a.created_at ?? '' }, { ...b, created_at: b.created_at ?? '' })) : []
  const next = unpaid[0]
  return { label, owedCents: money.owedCents, paidCents: money.paidCents, totalCents: money.totalCents, closedShortCents: money.closedShortCents, due: headerDue(unpaid, money.owedCents, today), invoiceId: next?.id ?? null, owingJobId: money.owingJobIds[0] ?? null }
}
