import type { PermitInspection } from '../lib/job-permits'
import { buildDrawRequest, drawPhotoHref, type DrawRequest } from '../lib/funding/draw-request'
import { buildFundingView, type FundingInvoice, type FundingLineRow, type FundingPayer } from '../lib/funding/plan'
import type { FundingState } from '../lib/funding/plan-db'

/** The plan's own $512,000 house, worked out by the real engine: three draws paid, the fourth asked for, one change order billed. */
const payer = (p: Partial<FundingPayer> & Pick<FundingPayer, 'id' | 'kind' | 'name'>): FundingPayer => ({ contact_name: null, contact_email: null, contact_phone: null, loan_number: null, held_bps: 0, pays: 'us', version: 1, ...p })
const PAYERS = [payer({ id: 'bank', kind: 'bank', name: 'First Community Bank', held_bps: 1000, loan_number: '40-118822', contact_email: 'draws@bank.test' }), payer({ id: 'buyer', kind: 'buyer', name: 'Daniel and Christine Hartwell' })]
const line = (id: string, label: string, payer_id: string, amount_cents: number, more: Partial<FundingLineRow> = {}): FundingLineRow => ({ id, payer_id, kind: payer_id === 'bank' ? 'draw' : 'other', label, amount_cents, held_cents: null, asked_cents: null, approved_cents: null, stage_key: null, change_order_id: null, held_from_payer_id: null, adopted: false, asked_on: null, approved_on: null, short_payer_id: null, sort_order: 0, version: 1, created_at: '2026-09-01T00:00:00Z', ...more })
const inv = (lineId: string, totalCents: number, owedCents: number, status: string): FundingInvoice => ({ id: `i-${lineId}`, number: `INV-26-0037-${lineId}`, status, totalCents, taxCents: 0, owedCents, dueAt: '2026-12-15', emailed: true, lineId, description: null, extraWork: false })
const done = { held_cents: 950000, asked_cents: 9500000, approved_cents: 9500000, asked_on: '2026-10-02', approved_on: '2026-10-09' }

export function harnessFunding(which: 'full' | 'attention' | 'empty' | 'none'): FundingState {
  const stages = [{ key: 'foundation', name: 'Foundation', done: true }, { key: 'drywall', name: 'Insulation and drywall', done: true }, { key: 'finishes', name: 'Interior finishes', done: false }]
  if (which === 'none') return { ready: true, locked: null, view: null, stages, jobMoney: [], start: { contractCents: 50000000, customerName: 'Daniel and Christine Hartwell', invoices: [{ id: 'old1', number: 'INV-26-0037-001', cents: 2500000, description: 'Deposit (5%)', status: 'paid' }] } }
  const lines = which === 'empty' ? [] : [
    line('dep', 'Deposit', 'buyer', 2500000, { kind: 'deposit', sort_order: 1 }),
    line('d1', 'Draw 1 Foundation', 'bank', 9500000, { ...done, sort_order: 2 }),
    line('d2', 'Draw 2 Framing', 'bank', 9500000, { ...done, sort_order: 3 }),
    line('d3', 'Draw 3 Dry-in', 'bank', 9500000, { ...done, sort_order: 4 }),
    ...(which === 'attention' ? [line('d4', 'Draw 4 Drywall', 'bank', 8000000, { held_cents: 800000, asked_cents: 9500000, approved_cents: 8000000, asked_on: '2026-12-20', approved_on: '2026-12-27', stage_key: 'drywall', sort_order: 5 }), line('d4r', 'Draw 4 Drywall (rest)', 'bank', 1500000, { sort_order: 6 })] : [line('d4', 'Draw 4 Drywall', 'bank', 9500000, { held_cents: 950000, asked_cents: 9500000, asked_on: '2026-12-20', stage_key: 'drywall', sort_order: 5 })]),
    line('d5', 'Draw 5 Finishes', 'bank', 9500000, { stage_key: 'finishes', sort_order: 7 }),
    ...(which === 'full' ? [line('co', 'Change order CO-001', 'buyer', 1200000, { kind: 'change_order', sort_order: 8 })] : []),
  ]
  const attention = which === 'attention'
  const invoices = which === 'empty' ? [] : [inv('dep', 2500000, 0, 'paid'), inv('d1', 8550000, 0, 'paid'), inv('d2', 8550000, 0, 'paid'), attention ? inv('d3', 8550000, 300000, 'partially_paid') : inv('d3', 8550000, 0, 'paid'), ...(attention ? [inv('d4', 7200000, 7200000, 'draft'), { ...inv('x', 150000, 150000, 'sent'), lineId: null, description: 'Survey' }] : [inv('co', 1200000, 1200000, 'sent')])]
  return {
    ready: true, locked: null, start: null, stages, jobMoney: which === 'attention' ? [{ payer: 'financing', cents: 2500000 }, { payer: 'homeowner', cents: 900000 }] : [],
    view: buildFundingView({ contractCents: 51200000, inCents: which === 'empty' ? 0 : attention ? 27850000 : 28150000, payers: PAYERS, lines, invoices, stages, changeOrders: attention ? [{ id: 'co1', number: 'CO-001', description: 'Bigger deck', deltaCents: 1200000, payerId: null }] : [] }),
  }
}

/** Draw 4 as the bank gets it, with two things missing. */
export function harnessDraw(big = false): DrawRequest {
  const plan = harnessFunding('full')
  if (!plan.ready || !plan.view) throw new Error('no plan')
  // `big`: seven-digit draws, to prove they fit a small phone.
  const x10 = <T,>(o: T): T => (Array.isArray(o) ? o.map(x10) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && k.endsWith('Cents') ? v * 10 : x10(v)])) : o) as T
  const view = big ? x10(plan.view) : plan.view
  const seen = (id: string, type: string, date: string, result: PermitInspection['result']): PermitInspection => ({ id, type, date, result, note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: `${date}T15:00:00Z` })
  const photo = (id: string, caption: string | null, on: string) => ({ id, href: drawPhotoHref('job-0037', id), caption, on })
  return buildDrawRequest(view, 'd4', {
    client: 'Daniel and Christine Hartwell', address: '12 Elm Street, Concord NC 28025', jobNumber: '26-0037', permitNumber: 'BLD-2026-1184',
    changeOrders: [{ id: 'co1', number: 'CO-001', description: 'Bigger deck', deltaCents: big ? 12000000 : 1200000, payerId: null }],
    inspections: [{ permit: 'Building BLD-2026-1184', list: [seen('i1', 'Framing', '2026-11-03', 'passed')] }, { permit: 'Electrical', list: [seen('i2', 'Rough electrical', '2026-12-10', 'failed'), seen('i3', 'Rough electrical', '2027-01-05', 'scheduled')] }],
    waivers: [{ id: 'w1', title: 'Lien waiver: Piedmont Framing', on: '2026-11-12', by: 'Marcus Hale', state: 'signed' }, { id: 'w2', title: 'Lien waiver: Carolina Drywall', on: null, by: null, state: 'waiting' }, { id: 'w3', title: 'Lien waiver Queen City Plumbing.pdf', on: '2026-12-15', by: null, state: 'check' }],
    signed: { cents: big ? 512000000 : 51200000 }, paidByOthers: new Map(view.lines.flatMap((l) => (l.invoice ? [[l.invoice.id, l.invoice.paidCents] as const] : []))),
    photos: [photo('p1', 'Drywall hung, great room', '2026-12-18'), photo('p2', null, '2026-12-18'), photo('p3', 'Upstairs hall', '2026-12-17'), photo('p4', null, '2026-12-16')],
    unsignedChangeOrders: [],
  })!
}
