import { HARNESS_FILE_CTX, HARNESS_FILE_CTX_LAWN, HARNESS_PROPERTIES } from '@/e2e/fixtures'
import type { CustomerDocument } from '@/lib/customer-documents'
import type { AgreementRow, InvoiceRow, JobRow, PaymentRow, QuoteRow } from '@/lib/customer-file/records'
import type { Property } from '@/lib/properties'

/** Sample Customer Files for the dev harness: brand new, one job, many jobs, cancelled, no money access, lawn company. */
const see = { quotes: true, quoteAmounts: true, agreements: true, jobs: true, money: true }
const words = { quote: 'Proposal', job: 'Job' }
const job = (n: number, o: Partial<JobRow> = {}): JobRow => ({ id: `j${n}`, opportunity_id: 'd2', job_number: `26-00${25 + n}`, status: 'in_progress', sale_amount: 18400, scheduled_date: '2026-10-29', ...o })
const quote = (n: number, o: Partial<QuoteRow> = {}): QuoteRow => ({ id: `q${n}`, opportunity_id: 'd2', proposal_number: `P-00${40 + n}`, status: 'accepted', total: 18400, created_at: '2026-10-02T15:00:00Z', sent_at: '2026-10-03T15:00:00Z', ...o })
const agreement = (n: number, o: Partial<AgreementRow> = {}): AgreementRow => ({ id: `a${n}`, opportunity_id: 'd2', status: 'completed', customer_signed_at: '2026-10-08T15:00:00Z', pdf_url: '/api/files/sample.pdf', ...o })
const invoice = (n: number, o: Partial<InvoiceRow> = {}): InvoiceRow => ({ due_at: '2026-11-08', id: `i${n}`, job_id: 'j1', invoice_number: `INV-26-000${n}`, status: 'sent', total_cents: 920000, created_at: '2026-10-09T15:00:00Z', ...o })
const paid = (n: number, cents: number): PaymentRow => ({ job_id: `j${n}`, amount_cents: cents, funding_status: null })
const property = (n: number, o: Partial<Property> = {}): Property => ({ ...(HARNESS_PROPERTIES[0] as unknown as Property), id: `p${n}`, customer_id: 'c1', label: n === 1 ? 'Home' : 'Rental', address_text: '1423 Maple Ridge Dr, Concord NC', access_notes: 'Gate code 4471. Dog in the back yard.', notes: null, ...o })
const doc = (n: number, name: string): CustomerDocument => ({ id: `doc${n}`, title: name, filename: name, category: 'misc', mime_type: 'application/pdf', file_size: 1000, property_id: null, shared_with_customer: false, import_source: null, created_at: '2026-10-01T12:00:00Z' })

const base = { billing: false, see, words, people: { closer: 'Riley Ops', setter: 'Sam Setter' as string | null }, properties: [property(1)], docs: [doc(1, 'Insurance certificate.pdf'), doc(2, 'HOA approval.pdf')], quotes: [quote(1)], agreements: [agreement(1)], jobs: [job(1)], invoices: [invoice(1)], payments: [paid(1, 920000)], newQuote: true, needs: null as string | null, lastContact: undefined as undefined | null }
const stagesAt = (key: string) => {
  const at = HARNESS_FILE_CTX.stages.findIndex((s) => s.key === key)
  return HARNESS_FILE_CTX.stages.map((s, i) => ({ ...s, state: i < at ? 'done' : i === at ? 'current' : 'todo' }))
}

export const FILE_SAMPLES = {
  job: { ...base, ctx: HARNESS_FILE_CTX, needs: 'Call about the gutter quote' as string | null },
  new: { ...base, ctx: { ...HARNESS_FILE_CTX, job: null, deals: [HARNESS_FILE_CTX.deals[0]], deal: { ...HARNESS_FILE_CTX.deal, status: 'new' }, stages: stagesAt('inspection'), next: { label: 'Do the inspection', tab: 'sales' }, pinned: [], tabs: ['overview', 'sales', 'files', 'notes'] }, see: { ...see, jobs: false }, people: { closer: null, setter: 'Sam Setter' }, properties: [], docs: [], quotes: [], agreements: [], jobs: [], invoices: [], payments: [] },
  many: {
    ...base,
    ctx: { ...HARNESS_FILE_CTX, customer: { ...HARNESS_FILE_CTX.customer, name: 'Christopher and Alexandra Montgomery-Whitfield' }, deals: Array.from({ length: 10 }, (_, i) => ({ ...HARNESS_FILE_CTX.deals[0], id: i === 0 ? 'd2' : `d${i + 10}` })) },
    properties: [property(1), property(2, { access_notes: 'Lockbox 2210 on the side door.' })],
    quotes: Array.from({ length: 3 }, (_, i) => quote(i + 1, i ? { status: i === 1 ? 'sent' : 'declined' } : {})),
    jobs: Array.from({ length: 10 }, (_, i) => job(i + 1, i === 0 ? {} : { status: 'collected', sale_amount: 4200 + i * 300, scheduled_date: `2026-0${(i % 8) + 1}-12` })),
    invoices: [invoice(1), invoice(2, { job_id: 'j2', status: 'paid', total_cents: 450000 })],
    payments: [paid(1, 920000), ...Array.from({ length: 9 }, (_, i) => paid(i + 2, (4200 + (i + 1) * 300) * 100))],
  },
  cancelled: { ...base, ctx: { ...HARNESS_FILE_CTX, job: { ...HARNESS_FILE_CTX.job, status: 'cancelled' }, next: null, pinned: [], stages: stagesAt('scheduled') }, jobs: [job(1, { status: 'cancelled' })], invoices: [], payments: [] },
  nomoney: { ...base, ctx: { ...HARNESS_FILE_CTX, tabs: ['overview', 'sales', 'job', 'files', 'notes'] }, see: { ...see, money: false, quoteAmounts: true } },
  service: {
    ...base,
    billing: true,
    ctx: { ...HARNESS_FILE_CTX_LAWN, activePlan: true, job: null, next: null },
    words: { quote: 'Quote', job: 'Job' },
    quotes: [quote(1, { total: 640 })], agreements: [agreement(1, { quote_approval_id: 'qa1' })], jobs: [], payments: [],
    invoices: [
      invoice(1, { job_id: null, total_cents: 6500, due_at: '2026-10-09' }),
      invoice(2, { job_id: null, total_cents: 6500, status: 'paid', created_at: '2026-09-09T15:00:00Z' }),
      invoice(3, { job_id: null, total_cents: 6500, status: 'draft', created_at: '2026-11-20T15:00:00Z' }),
      invoice(4, { job_id: null, total_cents: 6500, status: 'void', created_at: '2026-08-09T15:00:00Z' }),
    ],
    lastContact: null as null,
  },
  builder: {
    ...base,
    ctx: { ...HARNESS_FILE_CTX, customer: { ...HARNESS_FILE_CTX.customer, name: 'Oak Ridge Homes' } },
    jobs: [job(1), job(9, { opportunity_id: null, job_number: '26-0041', status: 'scheduled', sale_amount: 9800 })],
    invoices: [invoice(1), invoice(2, { job_id: 'j9', total_cents: 980000, due_at: '2026-12-10' })],
  },
  lawn: { ...base, ctx: HARNESS_FILE_CTX_LAWN, words: { quote: 'Quote', job: 'Job' }, quotes: [quote(1, { total: 640 })], agreements: [agreement(1, { quote_approval_id: 'qa1' })], jobs: [job(2, { status: 'scheduled', sale_amount: 640, job_number: '26-0002' })], invoices: [], payments: [] },
}

export type FileSampleKind = keyof typeof FILE_SAMPLES
