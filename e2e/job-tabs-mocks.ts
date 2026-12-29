import type { Page } from '@playwright/test'

import { clientOrgProfile, resolveOrgProfile } from '../lib/org-profile'
import { harnessFunding } from './funding-fixtures'
import { HARNESS_BID, HARNESS_HOUSE, harnessBills, harnessRooferBills } from './bills-fixtures'
import { HARNESS_BUDGET, HARNESS_PAYMENTS_0037, HARNESS_TRADES_0037, SUPPLIER_VIEW_0037 } from './fixtures'

/** Every read the tabbed job page makes, for one job state of /dev-harness/job-tabs. */
export async function mockJobTabs(page: Page, state: string, funding: Parameters<typeof harnessFunding>[0] = 'full', /** A roofer with trade bills on and no Project tools (the page's ?bills=1). */ bills = false, /** Seven-digit money (the page's ?big=1). */ big = false) {
  const collected = state === 'paid' ? 1632500 : state === 'sold' ? 0 : 163250
  const sale = state === 'build' ? (big ? 145000000 : 51200000) : 1632500
  const got = state === 'build' ? (big ? 64500000 : 28150000) : collected
  const payments = { ...HARNESS_PAYMENTS_0037, payments: got ? [{ ...HARNESS_PAYMENTS_0037.payments[0], amount_cents: got }] : [], collected_cents: got, collected_dollars: got / 100, sale_amount_cents: sale, sale_amount_dollars: sale / 100, remaining_cents: sale - got, remaining_dollars: (sale - got) / 100, payment_count: got ? 1 : 0, paid_in_full: got >= sale, paid_by_payments: got >= sale }
  const done = state === 'unpaid' || state === 'paid'
  const trades = state === 'sold' ? [] : HARNESS_TRADES_0037.trades.map((t) => (done ? { ...t, status: 'completed' } : { ...t, scheduled_date: '2027-01-06' }))
  const order = (n: number, status: string) => ({ id: `po${n}`, label: `26-0037-${n}`, kind: 'materials', vendorId: 'v1', vendorName: 'ABC Supply', status, date: '2027-01-05', dateKind: 'delivery', address: '12 Elm Street', note: null, totalCents: 184500, billedCents: 0, lines: [], bills: [], changedSinceSent: false, lastSentTo: 'orders@example.test', acknowledgedAt: null, acknowledgedBy: null, jobId: 'job-0037' })
  const orders = state === 'sold' || state === 'lot' ? [] : [order(1, 'sent'), order(2, 'received')]
  const stage = (key: string, name: string, start: string, end: string, doneAt: string | null) => ({ id: key, key, name, trade: null, start, end, workdays: 10, dependsOn: [] as string[], doneAt, tradeName: null, bookedDate: null, bookedStatus: null })
  const stages = state === 'build' ? [stage('a', 'Foundation', '2026-09-01', '2026-09-20', '2026-09-19T12:00:00Z'), stage('b', 'Framing', '2026-09-21', '2026-11-01', '2026-10-30T12:00:00Z'), stage('c', 'Mechanical rough-in', '2026-12-15', '2027-01-20', null), stage('d', 'Insulation and drywall', '2027-01-21', '2027-03-01', null), stage('e', 'Interior finishes', '2027-03-02', '2027-05-01', null)] : []
  const org = resolveOrgProfile(state === 'build' ? { profile: { id: 'home_builder' } } : {})
  await page.route('http://127.0.0.1:9/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/**', (r) => {
    const u = new URL(r.request().url()).pathname
    const json = (body: unknown) => r.fulfill({ json: body as never })
    if (u === '/api/me/effective-permissions') return json({ role: 'owner', fullAccess: true, permissions: [], org: { name: 'Summit Roofing', logoHref: null, logoDarkHref: null }, flags: { profile: clientOrgProfile(org), features: state === 'build' ? { ...org.features, projectTools: true } : bills ? { ...org.features, tradeBills: true } : org.features } })
    if (u.endsWith('/trades')) return json({ ...HARNESS_TRADES_0037, canEdit: true, trades })
    if (u.endsWith('/payments')) return json(payments)
    if (u.endsWith('/supplier-orders')) return json(SUPPLIER_VIEW_0037)
    if (u === '/api/ops/purchase-orders') return json({ orders, vendors: [], canEdit: true, canBill: true, showMoney: true, target: { reference: '26-0037', address: '12 Elm Street', scheduledDate: null, cancelled: false, jobId: 'job-0037', workOrderId: null } })
    if (u.endsWith('/invoices') && state === 'build') return json({ invoices: [
      { id: 'd4', invoice_number: 'INV-26-0037-006', status: 'draft', invoice_kind: 'standard', total_cents: 7200000, created_at: '2026-12-20T12:00:00Z', lines: [] },
      { id: 'dep', invoice_number: 'INV-26-0037-001', status: 'sent', invoice_kind: 'deposit', total_cents: 2500000, sent_at: '2026-10-02T12:00:00Z', created_at: '2026-10-02T12:00:00Z', lines: [] },
    ], billedTo: { d4: { name: 'First Community Bank', email: 'draws@firstcommunity.test' } }, fundingPlan: true, owed: { d4: 7200000, dep: 2500000 } })
    if (u.endsWith('/invoices')) return json({ invoices: state === 'sold' ? [] : [{ id: 'inv1', invoice_number: 'INV-1001', status: state === 'paid' ? 'paid' : 'sent', kind: 'deposit', total_cents: 163250, due_at: '2027-01-15', created_at: '2026-10-02T12:00:00Z', lines: [] }], owed: { inv1: state === 'paid' ? 0 : 163250 } })
    if (u.endsWith('/documents')) return json({ documents: [{ id: 'd1', file_name: 'HOA approval.pdf', title: 'HOA approval', document_type: 'other', version: 1, status: 'active', category: 'misc', document_role: null, is_protected: false, created_at: '2026-10-01T12:00:00Z', updated_at: '2026-10-01T12:00:00Z' }] })
    if (u.endsWith('/photos')) return json({ photos: [] })
    if (u.endsWith('/cost-lines')) return json({ costLines: [], summary: state === 'build' ? { total: big ? 1450000 : HARNESS_BUDGET.view.totalActual, lineCount: 12 } : { total: 0, lineCount: 0 } })
    if (u.endsWith('/history')) return json({ entries: [{ id: 'h1', at: '2026-10-09T15:00:00Z', by: 'Dana Whitfield', lines: ['Materials marked received'], note: null }, { id: 'h2', at: '2026-10-08T15:00:00Z', by: null, lines: ['Status: Sold to Scheduled'], note: null }], total: 2 })
    if (u.endsWith('/notes')) return json({ notes: [{ id: 'n1', note: 'Gate code is 4471. Park on the street.', is_internal: true, created_at: '2026-10-11T14:00:00Z', user: { full_name: 'Dana Whitfield' } }] })
    if (u.endsWith('/work-orders')) return json({ workOrders: [] })
    if (u.endsWith('/daily-logs') || u.endsWith('/logs')) return json({ ready: true, logs: [] })
    if (u.endsWith('/selections')) return json({ ready: true, canEdit: true, repName: 'Dana', selections: [] })
    if (u.endsWith('/funding')) return json(harnessFunding(funding))
    if (u === '/api/change-orders/choices') return json(state === 'build' ? { addedDays: true, payers: [{ id: 'buyer', name: 'Daniel and Christine Hartwell' }, { id: 'bank', name: 'First Community Bank' }] } : { addedDays: false, payers: [] })
    if (u.endsWith('/schedule')) return json({ ready: true, canEdit: true, templates: [], stages })
    if (u.endsWith('/bills')) return json(state === 'build' ? harnessBills() : bills ? harnessRooferBills() : { ready: false })
    if (u.endsWith('/budget/bid')) return json(HARNESS_BID)
    if (u.endsWith('/budget')) return state === 'build' ? json({ ...HARNESS_BUDGET, history: [], house: HARNESS_HOUSE, view: big ? { ...HARNESS_BUDGET.view, totalBudget: 1700000, totalActual: 1450000, totalVariance: 250000 } : HARNESS_BUDGET.view }) : json({})
    if (u.endsWith('/lot-work')) return json({ lines: [], workToBillCents: 0, po: 'PO-7781', canEdit: true, mayChangePrice: false, catalog: [] })
    return json({})
  })
}
