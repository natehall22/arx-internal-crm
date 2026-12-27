import { collectionInvoiceFields, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import { evaluateJobCollection } from '@/lib/job-collection'

/**
 * The Customer File's one list (quotes, agreements, jobs, invoices) and its money summary. Pure: the rows come from reads the
 * caller has already limited to what the viewer may see; the flags here decide which kinds are listed and whether any amount is.
 */
export type QuoteRow = { id: string; opportunity_id: string | null; proposal_number?: string | null; title?: string | null; status: string | null; total?: number | string | null; created_at?: string | null; sent_at?: string | null }
export type AgreementRow = { id: string; opportunity_id: string | null; status: string | null; quote_approval_id?: string | null; agreement_type?: string | null; created_at?: string | null; customer_signed_at?: string | null; pdf_url?: string | null }
export type JobRow = { id: string; opportunity_id: string; job_number: string | null; status: string; sale_amount: number | null; scheduled_date: string | null; created_at?: string | null; allow_close_with_balance?: boolean | null; close_balance_by?: string | null; billing_mode?: string | null; property_id?: string | null }
export type InvoiceRow = { id: string; job_id: string | null; invoice_number: string | null; status: string | null; total_cents: number | null; created_at: string | null }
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
  /** Set only when the customer has more than one deal: this row belongs to the deal the page is on. */
  thisDeal?: boolean
}

export type FileRecordsInput = {
  customerId: string
  quotes: QuoteRow[]
  agreements: AgreementRow[]
  jobs: JobRow[]
  invoices: InvoiceRow[]
  /** Jobs whose money is all in (lib/job-collection.ts): an issued invoice of one reads Paid. */
  paidJobs?: ReadonlySet<string>
  /** Given when the customer has several deals: its rows are marked. */
  markDeal?: string | null
  words: { quote: string; job: string }
  see: { quotes: boolean; quoteAmounts: boolean; agreements: boolean; jobs: boolean; money: boolean }
  agreementHref: (a: AgreementRow) => { href: string; action: string; newTab?: boolean }
}

export function buildRecords(i: FileRecordsInput): FileRecord[] {
  const deal = (opp: string | null) => `/c/${i.customerId}/d/${opp}`
  const out: FileRecord[] = []
  const mine = (opp: string | null | undefined) => (i.markDeal && opp === i.markDeal ? { thisDeal: true } : {})
  const jobDeal = new Map(i.jobs.map((j) => [j.id, j.opportunity_id]))
  if (i.see.quotes) {
    for (const q of i.quotes) {
      out.push({ ...mine(q.opportunity_id), key: `q:${q.id}`, type: i.words.quote, number: q.proposal_number || q.title || '', date: q.sent_at || q.created_at || null, dateWord: q.sent_at ? 'Sent' : 'Made', status: { domain: 'proposal', value: q.status || 'draft' }, amount: i.see.quoteAmounts && q.total != null ? Number(q.total) : null, href: `/proposals/${q.id}`, action: 'Open' })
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
      out.push({ ...mine(j.opportunity_id), key: `j:${j.id}`, type: i.words.job, number: j.job_number || '', date: j.scheduled_date || j.created_at || null, dateWord: j.scheduled_date ? 'Scheduled' : 'Made', status: { domain: 'job', value: j.status }, amount: i.see.money && j.sale_amount != null ? Number(j.sale_amount) : null, href: `${deal(j.opportunity_id)}/job`, action: 'Open' })
    }
  }
  if (i.see.money) {
    for (const v of i.invoices) {
      const issued = v.status !== 'draft' && v.status !== 'void'
      out.push({ ...mine(v.job_id ? jobDeal.get(v.job_id) : null), key: `i:${v.id}`, type: 'Invoice', number: v.invoice_number || '', date: v.created_at, dateWord: 'Made', status: { domain: 'invoice', value: issued && v.job_id && i.paidJobs?.has(v.job_id) ? 'paid' : v.status || 'draft' }, amount: v.total_cents == null ? null : v.total_cents / 100, href: `/invoices/${v.id}/print`, action: 'View', newTab: true })
    }
  }
  // Newest first; a row with no date goes last.
  return out.sort((a, b) => Date.parse(b.date ?? '1970-01-01') - Date.parse(a.date ?? '1970-01-01'))
}

export type FileMoney = { totalCents: number; paidCents: number; owedCents: number; jobs: number; unpriced: number; paidJobs: Set<string>; /** Issued invoices with no job counted into the totals. */ invoices: number }

/** Total / paid / owed across these jobs by THE paid-in-full rule. Cancelled jobs owe nothing and are left out. */
export function moneyOf(jobs: JobRow[], payments: PaymentRow[], facts: ReadonlyMap<string, JobInvoiceFacts>): FileMoney {
  const out: FileMoney = { totalCents: 0, paidCents: 0, owedCents: 0, jobs: 0, unpriced: 0, paidJobs: new Set(), invoices: 0 }
  for (const j of jobs) {
    if (j.status === 'cancelled') continue
    const c = evaluateJobCollection({
      ...collectionInvoiceFields(facts.get(j.id)),
      saleAmount: j.sale_amount,
      payments: payments.filter((p) => p.job_id === j.id),
      allowCloseWithBalance: j.allow_close_with_balance,
      closeBalanceBy: j.close_balance_by,
    })
    out.paidCents += c.collectedCents
    if (c.missingSaleAmount) {
      out.unpriced += 1
      continue
    }
    out.jobs += 1
    out.totalCents += c.requiredCents
    if (c.paidInFull) out.paidJobs.add(j.id)
    else out.owedCents += Math.max(0, c.remainingCents)
  }
  return out
}
