import type { Page } from '@playwright/test'

import type { BillRow, CostChoice, EntryAsk } from '../lib/bill-entry'
import type { EntryForm } from '../lib/bill-entry-db'
import type { BillsPage } from '../lib/bills-page-db'
import { clientOrgProfile, resolveOrgProfile } from '../lib/org-profile'
import { sortBills } from '../lib/trade-bills'
import { harnessRooferBills } from './bills-fixtures'

/** Made-up company, suppliers and customers for the Supplier bills page: late, due soon, held, a credit, a visit, long names. */
export const BILLS_TODAY = '2026-12-28'
const base = { isCredit: false, heldCents: 0, settledCents: 0, okToPay: false, waitsOnDraw: false, quickBooks: 'sent' as const, visitId: null, address: null, billDate: '2026-12-01' }
const row = (id: string, vendor: [string, string], billNumber: string | null, amountCents: number, dueDate: string | null, job: [string, string], over: Partial<BillRow> = {}): BillRow => ({ ...base, id, vendorId: vendor[0], vendorName: vendor[1], billNumber, amountCents, dueDate, jobId: `job-${job[0]}`, ref: job[0], customer: job[1], ...over })
const TRYON: [string, string] = ['v1', 'Tryon Building Supply']
const QUEEN: [string, string] = ['v2', 'Queen City Gutters, Siding and Sheet Metal Company']
const LAKE: [string, string] = ['v3', 'Lake Norman Tear-Off']
const DUMP: [string, string] = ['v4', 'Dumpster Bros']
const RIDGE: [string, string] = ['v5', 'Blue Ridge Skylights']

export const OPEN_BILLS: BillRow[] = sortBills([
  row('b1', TRYON, '88213', 412000, '2026-12-19', ['26-0041', 'Marcus Bell'], { okToPay: true }),
  row('b2', TRYON, '88467', 286540, '2027-01-04', ['26-0044', 'Dana Whitfield'], { quickBooks: 'waiting' }),
  row('b3', TRYON, 'CR-551', 18500, null, ['26-0041', 'Marcus Bell'], { isCredit: true }),
  row('b4', QUEEN, 'QC-2026-000471', 1328075, '2026-12-24', ['26-0037', 'Hollis Property Management & Restoration'], { heldCents: 132807, okToPay: true }),
  row('b5', LAKE, '5520', 345000, '2026-12-31', ['26-0046', 'Priya Raman'], { okToPay: true }),
  row('b6', DUMP, null, 48500, null, ['26-0046', 'Priya Raman'], { quickBooks: 'needs_you' }),
  row('b7', RIDGE, 'S-119', 96000, '2027-01-15', ['V-2210', 'Lee Park'], { jobId: null, visitId: 'w1' }),
], BILLS_TODAY)
const PAID_BILLS: BillRow[] = [row('p1', TRYON, '87990', 512300, '2026-12-10', ['26-0033', 'Harold Benson'], { settledCents: 512300, okToPay: true }), row('p2', DUMP, 'D-88', 45000, '2026-12-05', ['26-0031', 'Cedar Homes'], { settledCents: 45000, billDate: '2026-11-20' })]
/** 60 suppliers, for a long list. */
const MANY = sortBills(Array.from({ length: 64 }, (_, i) => row(`m${i}`, [`mv${i}`, `${['Piedmont', 'Catawba', 'Uwharrie', 'Yadkin'][i % 4]} Exterior Materials and Supply ${i + 1}`], `INV-${1000 + i}`, 10000 + i * 777, i % 5 ? `2027-01-${String((i % 27) + 1).padStart(2, '0')}` : '2026-12-20', ['26-0041', 'Marcus Bell'])), BILLS_TODAY)

export const billsPage = (kind: string | undefined): BillsPage => kind === 'pending' ? { ready: false } : { ready: true, today: BILLS_TODAY, canEdit: kind !== 'look', more: false, bills: kind === 'empty' ? [] : kind === 'many' ? MANY : OPEN_BILLS }

export const ENTRY_FORM: EntryForm = {
  today: BILLS_TODAY, goesTo: { state: 'on', startDate: '2026-01-01' }, job: null,
  suppliers: [
    { id: 'v5', name: RIDGE[1], type: 'supplier', terms: { days: null, day: null } }, { id: 'v4', name: DUMP[1], type: 'supplier', terms: { days: 0, day: null } }, { id: 'v3', name: LAKE[1], type: 'sub', terms: { days: 14, day: null } },
    { id: 'v2', name: QUEEN[1], type: 'both', terms: { days: 30, day: null } }, { id: 'v1', name: TRYON[1], type: 'supplier', terms: { days: null, day: 10 } },
  ],
}
export const ENTRY_JOBS = [{ id: 'job-26-0041', number: '26-0041', customer: 'Marcus Bell', address: '418 Hawthorne Ln, Concord, NC', cancelled: false }, { id: 'job-26-0052', number: '26-0052', customer: 'Bell Family Dentistry', address: '90 Church St N, Concord, NC', cancelled: false }]

const cost = (id: string, amountCents: number, over: Partial<CostChoice> = {}): CostChoice => ({ kind: 'cost', id, label: 'Shingles and underlayment', amountCents, supplier: TRYON[1], day: '2026-12-03', approved: false, ...over })
/** What the server asks when the form is saved with this invoice number. */
export const ASKS: Record<string, EntryAsk> = {
  SAME: { kind: 'cost', choices: [cost('c1', 412000)] },
  DIFF: { kind: 'cost', choices: [cost('c1', 398000)] },
  MANY: { kind: 'cost', choices: [cost('c1', 412000, { supplier: null }), cost('c2', 398000), cost('c3', 61250, { label: 'Extra ridge cap, second delivery' })] },
  PAYROLL: { kind: 'cost', choices: [cost('c1', 398000, { approved: true })] },
  LESS: { kind: 'cost', choices: [cost('c1', 1000000, { label: 'Framing package' })] },
  DUP: { kind: 'entered', bill: { id: 'b1', number: 'DUP', amountCents: 412000, dueDate: '2026-12-19', job: '26-0041, Marcus Bell', credit: false } },
  '123': { kind: 'near', notId: 'b1', bill: { id: 'b1', number: '00123', amountCents: 412000, dueDate: '2026-12-19', job: '26-0041, Marcus Bell', credit: false } },
  OVER: { kind: 'over', message: 'Bills would total $6,240.00, $1,240.00 more than this order ($5,000.00). Record it anyway?', billedCents: 212000 },
}

export const MAPPING = {
  settings: { startDate: '2026-01-01', invoiceMode: 'per_job', income: { defaultItemId: 'i1', byTrade: {} }, tax: { mode: 'none', taxCodeId: null, rateMap: {} }, depositToAccountId: 'a1', receivablesAccountId: null, bills: { enabled: false, expenseAccountId: null, classId: null }, vendors1099: [], confirmedAt: '2026-06-01T12:00:00Z', confirmedBy: null },
  suggested: { bills: { enabled: false, expenseAccountId: 'x1', classId: null } },
  lists: { expenseAccounts: [{ id: 'x1', name: 'Cost of Goods Sold' }, { id: 'x2', name: 'Job Materials' }, { id: 'x3', name: 'Subcontractors' }] },
}

/** The bill sheet's data, with the page's own names. */
const roofer = harnessRooferBills()
const SHEET = { ...roofer, bills: roofer.bills.map((b) => (b.id === 'b1' ? { ...b, vendorName: TRYON[1], billNumber: '88213', amountCents: 412000, settledCents: 0, payments: [], dueDate: '2026-12-19', quickBooks: 'sent' as const, poId: null, poLabel: '', files: [{ documentId: 'd1', filename: 'Tryon 88213.pdf' }] } : b)) }

export type Sent = Array<{ path: string; body: Record<string, unknown> }>
/** The page's own little server. `sent` = every write, in order. */
export async function mockSupplierBills(page: Page, opts: { goesTo?: EntryForm['goesTo']; uploadFails?: boolean; attachFails?: number } = {}): Promise<Sent> {
  const sent: Sent = []
  let attachFails = opts.attachFails ?? 0
  const org = resolveOrgProfile({})
  await page.route('http://127.0.0.1:9/**', (r) => (opts.uploadFails && /upload\/sign/.test(r.request().url()) ? r.fulfill({ status: 500, json: { message: 'no' } }) : r.fulfill({ json: { Key: 'x' } })))
  await page.route('**/api/**', (r) => {
    const u = new URL(r.request().url())
    const json = (body: unknown, status = 200) => r.fulfill({ status, json: body as never })
    const post = r.request().method() !== 'GET'
    const body = post ? ((r.request().postDataJSON() ?? {}) as Record<string, unknown>) : {}
    if (post && !u.pathname.startsWith('/api/me')) sent.push({ path: u.pathname, body })
    if (u.pathname === '/api/me/effective-permissions') return json({ role: 'owner', superAdmin: true, fullAccess: true, permissions: [], org: { name: 'Summit Roofing', logoHref: null, logoDarkHref: null }, flags: { bills: true, jobProfit: true, profile: clientOrgProfile(org), features: { ...org.features, tradeBills: true, quickbooks: true } } })
    if (u.pathname === '/api/ops/bills/form') return json(u.searchParams.has('q') ? { jobs: /nobody/.test(u.searchParams.get('q') ?? '') ? [] : ENTRY_JOBS } : { ...ENTRY_FORM, ...(opts.goesTo ? { goesTo: opts.goesTo } : {}), job: u.searchParams.get('job') ? ENTRY_JOBS[0] : null })
    if (u.pathname === '/api/ops/bills' && post) {
      if (body.action === 'terms') return json({ ok: true })
      const ask = body.tie || body.not || body.over_billed_cents ? undefined : ASKS[String(body.bill_number)]
      if (ask) return json({ error: 'Is this the bill for it?', ask }, 409)
      return json(body.check_only ? { ok: true, checked: true } : { ok: true, billId: 'new', costLineId: 'cl-new', jobId: body.job_id })
    }
    if (u.pathname === '/api/ops/bills') return json(u.searchParams.get('paid') ? { ...billsPage('full'), bills: PAID_BILLS } : billsPage('full'))
    if (/^\/api\/ops\/bills\/[^/]+$/.test(u.pathname)) return post ? json({ ok: true, changed: true, version: 2 }) : json({ ...SHEET, for: '26-0041, Marcus Bell', jobId: 'job-26-0041', quickBooks: true })
    if (u.pathname.endsWith('/register')) return json({ attachmentId: 'att1', documentId: 'doc1', storagePath: 'org/jobs/j/costs/att1_bill.pdf', bucket: 'files', signedUploadToken: 'tok' })
    if (u.pathname.endsWith('/finalize')) return attachFails-- > 0 ? json({ error: 'no' }, 500) : json({ attachment: {}, document: { id: 'doc1' } })
    if (u.pathname === '/api/admin/quickbooks') return json({ status: 'connected', featureOn: true, configured: true })
    if (u.pathname === '/api/admin/quickbooks/mapping') return json(MAPPING)
    return json({})
  })
  return sent
}
