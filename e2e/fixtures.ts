import { hueColor, statusColor } from '../lib/color-code'
import type { DataHealthReport } from '../lib/data-health'
import { buildLanding } from '../lib/development-landing'
import { buildBoard, type BoardCrew, type BoardData, type BoardProperty } from '../lib/development-board'
import type { LotFacts, LotJobFact } from '../lib/lot-stage'
import { LOT_STAGE_LABELS, type LotStage } from '../lib/lot-stage'
import type { BuilderPanel, BuildersList } from '../lib/builders-db'

const problem = (code: string, area: string, message: string, fixLabel: string) => ({
  code, area, message, fixLabel, fixHref: '/ops/jobs/job-1', blocksPay: area === 'money' || area === 'credit',
})

export const HARNESS_NEEDS_YOU = {
  generatedAt: '2026-10-22T12:00:00Z',
  count: 5,
  endedPlans: [{ id: 'e1', name: 'Nathan Hall', role: 'admin', roleLabel: 'Admin', endedOn: '2026-08-19' }],
  payPlans: [
    { role: 'sales_rep', roleLabel: 'Closer', people: [{ id: 'r1', name: 'Cam Hill' }, { id: 'r2', name: 'Tim Joyce' }, { id: 'r3', name: 'Travis Nelson' }], suggestion: { id: 'plan-closer', name: 'Closer', ratePercent: 7 } },
  ],
  jobs: [
    {
      kind: 'job', jobId: 'job-1', jobNumber: '26-0042', status: 'complete', addressText: '12 Elm Street, Concord NC 28025',
      problems: [
        problem('collected_but_short', 'money', 'Collected $12,400.00 but the sale amount is $16,325.00 — $3,925.00 still owed.', 'Open payments'),
        problem('no_setter', 'credit', 'No setter on the deal, so nobody gets setter credit.', 'Fix credit'),
      ],
    },
    {
      kind: 'job', jobId: 'job-2', jobNumber: '26-0043', status: 'in_progress', addressText: '4400 Very Long Boulevard Name Suite 200, Mooresville NC 28117',
      problems: [problem('materials_not_ordered', 'ops', 'Install is in 3 days and materials are not marked ordered.', 'Mark ordered')],
    },
  ],
  appointments: [
    { kind: 'appointment', appointmentId: 'a1', scheduledFor: '2026-10-20T15:00:00Z', appointmentType: 'inspection', addressText: '88 Oak Ln, Kannapolis NC', problems: [problem('appointment_no_outcome', 'sales', 'Past inspection with no outcome logged.', 'Log outcome')] },
  ],
} as unknown as DataHealthReport

const cardBase = { supplierPick: null as { trades: { trade: string; source: string | null; hadOverride: boolean }[]; options: { id: string; name: string }[] } | null, orderStatus: null, lastSentAt: null, lastSentTo: null, canCancel: false, blockers: [] as string[] }

export const SUPPLIER_VIEW = {
  jobNumber: '26-0042', jobCancelled: false, canSend: true,
  rollup: { parts: [], covered: 1, total: 2, allCovered: false, summary: '1 of 2 suppliers ordered' },
  blockers: [], warnings: ['The gutter installer now supplies their own materials — check the PO.'],
  cards: [
    { ...cardBase, vendorId: 'v1', supplierName: 'ABC Supply', state: 'not_sent', poNumber: 'PO-26-0042-A', supplierPick: { trades: [{ trade: 'roofing', source: null, hadOverride: false }, { trade: 'gutters', source: null, hadOverride: false }], options: [{ id: 'v1', name: 'ABC Supply' }, { id: 'v3', name: 'QXO' }] },
      lines: [
        { key: 'shingles', label: 'Field shingles — Owens Corning Duration Driftwood', qty: '58 bundles', trade: 'roofing' },
        { key: 'ridge', label: 'Hip & ridge cap', qty: '6 bundles', trade: 'roofing' },
        { key: 'panel', label: 'Gutter downspout 2x3 white', qty: '12 pcs', trade: 'gutters' },
      ] },
    { ...cardBase, vendorId: 'v2', supplierName: 'City Electric Supply', state: 'sent', orderStatus: 'sent', poNumber: 'PO-26-0042-B', lastSentAt: '2026-10-21T14:00:00Z', lastSentTo: 'orders@cityelectric.test', canCancel: true,
      lines: [{ key: 'panel2', label: 'Roof-mounted disconnect', qty: '1', trade: 'electrical' }] },
  ],
  nonPo: [{ label: 'Gutters — supplied by installer (Sparky Gutters)', source: 'installer', trade: 'gutters', lines: [] }],
  unassigned: [], trades: [], lines: [], suppliers: [{ id: 'v1', name: 'ABC Supply' }, { id: 'v2', name: 'City Electric Supply' }],
  defaultDeliveryDate: '2026-11-02', defaultDeliveryAddress: '12 Elm Street, Concord NC 28025',
}

export const SUPPLIER_PREVIEW = {
  preview: {
    vendorId: 'v1', supplierName: 'ABC Supply', connectionType: 'email', kind: 'order', revision: 0, poNumber: 'PO-26-0042-A', poLabel: 'PO-26-0042-A',
    email: { to: 'orders@abcsupply-concord-branch-with-long-address.example.test', cc: ['ops@arxroofing.com'], subject: 'PO-26-0042-A — 12 Elm Street, Concord NC 28025 — deliver Nov 2' },
    deliveryDate: '2026-11-02', deliveryAddress: '12 Elm Street, Concord NC 28025', deliveryNotes: null, note: null,
    changes: [], notOnThisOrder: [], lines: [], linesHash: 'h', contentHash: 'c', confirmMessage: null, blockers: [],
    previewToken: 'tok', hasPdf: false, sendButtonLabel: 'Send to ABC Supply',
  },
  canSend: true,
}

export const COST_LINES = {
  costLines: [
    { id: 'c1', description: 'Shingles and underlayment (ABC Supply invoice 88213)', amount: 5421.03, cost_type: 'material', approved: true, vendors: { name: 'ABC Supply' } },
    { id: 'c2', description: 'Crew labor', amount: 2800, cost_type: 'labor', approved: false },
    { id: 'c3', description: 'Dumpster', amount: 450, cost_type: 'misc', approved: true },
    { id: 'c4', description: 'Architectural shingles, ice and water shield, drip edge and ridge vent (QXO order 4471-B)', amount: 123456.78, cost_type: 'material', approved: false, vendors: { name: 'Quality Exteriors Supply of the Carolinas' } },
  ],
  summary: { total: 132127.81, materials: 128877.81, labor: 2800, other: 450, lineCount: 4 },
}

export const TEMPLATE_META = (templates: unknown[]) => ({
  templates, canExport: true, finance: true, scope: 'all', role: 'admin',
  datasets: [{ key: 'sales', label: 'Sales', description: '', columns: [] }],
})

export const REPORT_RESULT = {
  spec: {},
  result: {
    columns: [{ key: 'group', label: 'Closer', type: 'text' }, { key: 'value', label: 'Total Sale amount', type: 'money' }, { key: 'rows', label: 'Rows', type: 'number' }],
    rows: [
      { group: 'Nathan Hall', value: 182340.12, rows: 11 },
      { group: 'Stevo Potts', value: 120211.5, rows: 8 },
      { group: 'A Very Long Closer Name Goes Here Jr.', value: 88000, rows: 5 },
    ],
    matched: 3, scanned: 24, truncated: false, summary: { label: 'Total Sale amount', value: 390551.62 },
  },
  canExport: true, finance: true,
}

export const SALE_CREDIT = {
  credit: { closerUserId: 'u1', setterUserId: 'u2', isSelfGenerated: false },
  locked: false, canEdit: true, isSuperAdmin: false,
}
export const USERS = { users: [{ id: 'u1', full_name: 'Nathan Hall' }, { id: 'u2', full_name: 'Stevo Potts' }, { id: 'u3', full_name: 'Alex Setter' }] }

export const SUPPLIERS = {
  suppliers: [
    { id: 'v1', name: 'ABC Supply', active: true, order_email: 'orders@abcsupply-concord-branch.example.test', order_cc_emails: [], account_number: '123', default_branch: 'Concord', default_delivery_notes: null, default_for_trades: ['roofing', 'gutters'], connection_type: 'email',
      last_order: { to: 'orders@abcsupply-concord-branch.example.test', at: '2026-10-21T14:00:00Z', po: 'PO-26-0042-A' },
      log: [{ at: '2026-10-20T12:00:00Z', by: 'Nathan Hall', action: 'updated', lines: ['Order email: (empty) → orders@abcsupply-concord-branch.example.test'] }] },
    { id: 'v2', name: 'QXO', active: false, order_email: null, order_cc_emails: [], account_number: null, default_branch: null, default_delivery_notes: null, default_for_trades: [], connection_type: 'email', last_order: null, log: [] },
  ],
}

export const HARNESS_CONTRACT = {
  id: 'c1', agreement_type: 'installation', customer_name: 'Pat Customer', customer_email: 'pat@example.test', customer_phone: '7045550100',
  project_address: '12 Elm Street, Concord NC 28025', project_cost: 16325, total_squares: 28, roofing_material: 'Owens Corning Duration', roof_color: 'Driftwood',
  scope_roof_replacement: true, scope_roof_repair: false, scope_gutters: true, scope_siding: false, scope_other: null,
  payment_method: 'finance', finance_company: 'GoodLeap', deposit_amount: 1000, est_completion_date: '2026-11-20',
  exclusions: 'Interior repairs, chimney masonry.', additional_products: null, notes: null,
  rep_name: 'Nathan Hall', rep_title: 'Project Consultant', rep_signature_data: 'data:image/png;base64,iVBORw0KGgo=', rep_signed_at: '2026-10-20T15:00:00Z',
}

const job = (n: number, over: Record<string, unknown> = {}) => ({
  id: `job-${n}`, project_id: `p-${n}`, job_number: `26-00${40 + n}`, status: 'in_progress', job_type: 'roofing',
  address_text: `${100 + n} Long Street Name Boulevard, Mooresville NC 28117`, sale_amount: 16325 + n * 1000, sale_date: '2026-10-01',
  scheduled_date: '2026-11-0' + n, materials_status: 'ordered', permit_status: 'approved', priority: 'normal',
  customer: { id: `c${n}`, name: `Customer With A Long Name ${n}`, phone: '7045550100' }, salesperson: { id: 'u1', full_name: 'Nathan Hall' },
  assigned_sub: { id: 's1', company_name: 'Sparky Roofing LLC' }, collected_cents: 500000, job_costs: { total: 8000, materials: 5000, labor: 3000, other: 0, lineCount: 2 },
  project: { id: `p-${n}`, scope_of_work: 'Full replacement', product_summary: 'Duration Driftwood' }, ...over,
})
export const HARNESS_OPS_JOBS = [job(1), job(2, { status: 'sold', materials_status: 'not_ordered' }), job(3, { status: 'complete' }), job(4, { status: 'scheduled' })]
/**
 * A believable week of work for design screenshots and the board's states: varied customers, trades and dates, counted from
 * today so "late" and "this week" stay true. `n` jobs (0, 1, 200...). Screen: /dev-harness/ops-board-demo?n=.
 */
export function harnessBoardDemo(n = 22, now = new Date()) {
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10)
  const at = (offset: number) => `${day(offset)}T15:00:00Z`
  const names = ['Dana Whitfield', 'Marcus and Lena Ortiz', 'Pat Lee', 'Priya Raman', 'Harold Benson', 'Sunrise Church of Concord', 'Tomika Greene', 'Jon Bartlett', 'Carla Mendes', 'Devon Pruitt', 'Grace Okafor', 'Ray Kimball', 'Nora Vance', 'Luis Ferreira', 'The Hendersons', 'Amy Zhou', 'Cedar Hollow HOA', 'Walt Jennings', 'Keisha Boyd', 'Owen Marsh', 'Ines Calderon', 'Bill Stratton']
  const streets = ['112 Maple Street, Concord NC', '48 Briar Lane, Kannapolis NC', '2310 Odell School Road, Concord NC', '17 Foxglove Court, Harrisburg NC', '904 Union Street South, Concord NC', '63 Larkin Drive, Mooresville NC', '5 Heron Cove, Davidson NC', '781 Pitts School Road, Concord NC', '29 Juniper Way, Fort Mill SC', '1406 Rogers Lake Road, Kannapolis NC']
  const trades = [['roofing', 'Roofing'], ['roofing', 'Roofing'], ['gutters', 'Gutters'], ['siding', 'Siding'], ['windows', 'Windows']].map(([slug, label]) => ({ slug, label }))
  // [status, install day from today, sold days ago, started days ago, finished days ago, collected share, has crew]
  const shapes: Array<[string, number | null, number, number | null, number | null, number, boolean]> = [
    ['sold', null, 2, null, null, 0, false], ['scheduled', 2, 12, null, null, 0, true], ['in_progress', -1, 20, 1, null, 0.3, true],
    ['complete', -9, 30, 10, 8, 0.4, true], ['sold', null, 11, null, null, 0, false], ['scheduled', 9, 9, null, null, 0, true],
    ['scheduled', -3, 25, null, null, 0, true], ['complete', -24, 48, 24, 21, 0, true], ['scheduled', 4, 6, null, null, 0, false],
    ['in_progress', -2, 18, 2, null, 0, true], ['sold', null, 4, null, null, 0, false], ['scheduled', 16, 8, null, null, 0, true],
    ['complete', -4, 22, 5, 3, 0.5, true], ['collected', -15, 40, 16, 14, 1, true], ['scheduled', 1, 10, null, null, 0, true],
  ]
  const crew = ['Alvarez Crew', 'Bright Gutters', 'Piedmont Siding']
  return Array.from({ length: n }, (_, i) => {
    const [status, install, sold, started, finished, share, hasCrew] = shapes[i % shapes.length]
    const price = [18450, 9800, 2350, 26900, 14200, 4100, 31250, 7600][i % 8]
    return {
      id: `demo-${i + 1}`, project_id: `demo-p-${i + 1}`, job_number: `26-${String(101 + i).padStart(4, '0')}`, status, job_type: trades[i % trades.length].slug,
      trades: i % 9 === 4 ? [trades[0], trades[2]] : [trades[i % trades.length]],
      address_text: streets[i % streets.length], sale_amount: price, collected_cents: Math.round(price * share * 100), sale_date: day(-sold),
      scheduled_date: install === null ? null : day(install), started_at: started === null ? null : at(-started), completed_at: finished === null ? null : at(-finished),
      materials_status: status === 'sold' ? 'not_ordered' : 'ordered', permit_status: 'approved', priority: 'normal',
      assigned_crew: null, assigned_sub: hasCrew ? { id: `s${i % 3}`, company_name: crew[i % 3] } : null,
      customer: { id: `demo-c-${i + 1}`, name: names[i % names.length], phone: '7045550100' }, salesperson: { id: 'u1', full_name: 'Nathan Hall' }, project: null,
    }
  })
}

/** A builder's development with lots in one stage: the board shows one "Oak Ridge Estates" card (lib/development-board.ts groupColumnByDevelopment). */
const lotJob = (n: number, lotNo: string) => job(n, { status: 'sold', job_type: 'lawn', scheduled_date: null, materials_status: 'not_ordered', customer: { id: 'b1', name: 'Hartwell Homes', phone: '7045550100' }, development: { name: 'Oak Ridge Estates', key: 'oak ridge estates', lot: lotNo } })
export const HARNESS_LOT_JOBS = [job(1), lotJob(5, '12'), lotJob(6, '13'), lotJob(7, '14'), job(4, { status: 'scheduled' })]

export const HARNESS_JOB = {
  id: 'job-1', org_id: 'org-1', project_id: 'p-1', job_number: '26-0042', status: 'complete', job_type: 'roofing',
  address_text: '12 Elm Street, Concord NC 28025', sale_amount: 16325, collected_cents: 1632500, deposit: 1000, deposit_required_percent: 0.1,
  finance_submitted_at: null, payroll_sent_at: null, sale_date: '2026-10-01', materials_status: 'ordered', materials_ordered_at: '2026-10-05T12:00:00Z',
  materials_eta: null, materials_notes: null, scheduled_date: '2026-10-12', scheduled_time_start: null, estimated_duration_hours: 8,
  permit_required: true, permit_status: 'approved', permit_number: 'BP-2026-1234', started_at: '2026-10-12T12:00:00Z', completed_at: '2026-10-13T20:00:00Z',
  completion_notes: null, priority: 'normal', internal_notes: null, allow_close_with_balance: false, close_balance_reason: null, close_balance_by: null,
  dealer_fee_amount: 0, dealer_fee_percent: null, final_front: true, final_back: true, final_left: true, final_right: true, final_slope_1: false, final_slope_2: false,
  flashing_detail: false, pipe_boots: false, before_photos: [], progress_photos: [], after_photos: [], created_at: '2026-10-01T12:00:00Z',
  opportunity_id: 'opp-1', special_instructions: null, job_source: 'retail',
  payroll_attribution: { opportunity_id: 'opp-1', setter_user_id: 'u2', closer_user_id: 'u1', setter_name: 'Stevo Potts', closer_name: 'Nathan Hall' },
  assigned_crew: null, assigned_sub: { id: 's1', company_name: 'Sparky Roofing LLC', contact_name: 'Sparky', phone: '7045550101' },
  customer: { id: 'c1', name: 'Pat Customer', phone: '7045550100', email: 'pat@example.test' }, salesperson: { id: 'u1', full_name: 'Nathan Hall' },
  project: { id: 'p-1', scope_of_work: 'Full roof replacement', product_summary: 'Duration Driftwood', ops_notes: null, permits_status: 'approved', install_date: '2026-10-12', payment_method: 'finance', sold_roof_squares: 28 },
  installation_agreement: null, roof_report: null, sold_scope: null,
}

/** The same job for a lawn & landscape company (job page lawn crawl): no roofing words in the data itself. */
export const HARNESS_JOB_LAWN = {
  ...HARNESS_JOB,
  job_type: 'lawn_care',
  permit_required: false, permit_status: null, permit_number: null,
  assigned_sub: { id: 's1', company_name: 'Green Crew LLC', contact_name: 'Dana', phone: '7045550101' },
  project: { ...HARNESS_JOB.project, scope_of_work: 'Spring cleanup and mulch beds', product_summary: 'Hardwood mulch', sold_roof_squares: null },
  roof_report: { id: 'rr1', pdf_generated_at: '2026-10-02T12:00:00Z' },
  // The payroll attribution card still says "Setter" (roofing-words backlog: PayrollAttributionEditor.tsx), so this lawn
  // job carries none; reword that card before giving the fixture one.
  payroll_attribution: null,
}

const sheetField = (key: string, label: string, value: string | null, edited = false) => ({ key, label, source: 'Project review → scope, else project scope of work', computed: value, override: edited ? value : null, value, edited })
export const HARNESS_RUN_SHEET = {
  jobId: 'job-1', orgName: 'ARX Roofing & Exteriors', orgPhone: '7045550100', jobNumber: '26-0042', jobType: 'roofing', status: 'scheduled',
  address: '12 Elm Street, Concord NC 28025', scheduledDate: '2026-11-03', scheduledTimeStart: null, estimatedDurationHours: 8,
  permitRequired: true, permitNumber: 'BP-2026-1234', proposalNumber: 'P-00118',
  homeowner: { label: 'Homeowner', name: 'Pat Customer With A Long Name', phone: '7045550100' },
  runningJob: { label: 'Subcontractor', name: 'Sparky Roofing LLC', phone: '7045550101' },
  soldBy: { label: 'Sold by', name: 'Nathan Hall', phone: '7045550102' },
  measurements: [{ label: 'Squares', value: '28.5' }, { label: 'Ridge LF', value: '64' }, { label: 'Valley LF', value: '41' }, { label: 'Pitch', value: '6/12' }],
  fields: {
    schedule_note: sheetField('schedule_note', 'Schedule note', null),
    scope_of_work: sheetField('scope_of_work', 'Scope of work', 'Full tear-off and replacement of the main house roof, garage and covered porch. Replace all pipe boots and flashing.'),
    materials_and_products: sheetField('materials_and_products', 'Materials & products', 'Owens Corning Duration, Driftwood. Synthetic underlayment, ice & water at eaves and valleys.', true),
    tear_off_and_decking: sheetField('tear_off_and_decking', 'Tear-off, layers & decking', '1 layer. Replace rotten decking at $85/sheet.'),
    accessories: sheetField('accessories', 'Accessories', 'Ridge vent, 4 pipe boots, drip edge.'),
    add_ons_sold: sheetField('add_ons_sold', 'Add-ons sold', '306 LF seamless gutters, white.'),
    heads_up: sheetField('heads_up', 'Read before you start', 'HOA requires 8am start. Dog in backyard.'),
  },
  headsUp: [{ label: 'HOA', body: 'HOA requires 8am start.' }, { label: null, body: 'Dog in backyard — call before entering.' }],
  signedContracts: [{ id: 'k1', signedAt: '2026-10-01T12:00:00Z', agreementType: 'installation', pdfUrl: null, shingle: 'Owens Corning Duration — Driftwood', shingleLabel: 'Shingle & color', scopeOther: null, additionalProducts: null, exclusions: 'Interior repairs', notes: 'Deductible $1,500 paid at signing.' }],
  anyEdits: true, overridesUpdatedAt: '2026-10-20T12:00:00Z', generatedAt: '2026-10-21T12:00:00Z',
}

export const HARNESS_DASHBOARD = {
  profile: { id: 'u1', full_name: 'Nathan Hall', role: 'admin', org_id: 'org-1', email: 'nathan@example.test' },
  stats: { totalLeads: 120, newLeads: 14, totalOpportunities: 40, openOpportunities: 22, totalProjects: 18, activeProjects: 9, closeRate: 31, closeRateHint: '19 of 61 signed, last 180 days', efficiency: 12, doorsKnockedThisWeek: 412, contactsThisWeek: 96, inspectionsSetThisWeek: 11, sitsThisWeek: 8, salesThisWeek: 3 },
  progress: { doors_knocked: { current: 412, goal: 500 }, contacts: { current: 96, goal: 120 }, inspections: { current: 11, goal: 12 }, sales: { current: 3, goal: 4 } },
}

/** The lawn company's card dashboard (components/dashboard/CardDashboard.tsx): numbers as the server hands them over, money included (an owner). */
export const HARNESS_CARD_DASHBOARD: import('../lib/dashboard-cards').CardData[] = [
  { kind: 'tile', key: 'billed-week', label: 'Billed this week', display: 'money', value: 18420, goal: 25000 },
  { kind: 'tile', key: 'collected-week', label: 'Collected this week', display: 'money', value: 12150, goal: null },
  { kind: 'tile', key: 'unpaid-overdue', label: 'Unpaid and overdue', display: 'money', value: 6980, goal: null, sub: '9 unpaid · 3 overdue' },
  { kind: 'tile', key: 'active-plans', label: 'Active plans', display: 'count', value: 142, goal: null },
  { kind: 'tile', key: 'new-plans-month', label: 'New plans this month', display: 'count', value: 11, goal: 20 },
  { kind: 'tile', key: 'visits-done-week', label: 'Visits done', display: 'count', value: 64, goal: 90, sub: 'of 88 scheduled this week' },
  { kind: 'tile', key: 'visits-skipped-week', label: 'Visits skipped', display: 'count', value: 7, goal: null, sub: 'Rain 4 · Customer not home 2 · Gate locked 1' },
  { kind: 'tile', key: 'visits-moved-week', label: 'Rain-day moves', display: 'count', value: 12, goal: null },
  { kind: 'tile', key: 'quotes-won-week', label: 'Quotes won', display: 'count', value: 5, goal: null },
  { kind: 'tile', key: 'win-rate', label: 'Win rate', display: 'percent', value: 38, goal: null, sub: '3 of 8 closed this month' },
  { kind: 'tile', key: 'dollars-sold-week', label: 'Dollars sold', display: 'money', value: 9650, goal: null },
  { kind: 'leaderboard', key: 'salespeople', label: 'Salespeople', failed: false, empty: '', columns: [{ key: 'wins', label: 'Quotes won', format: 'count' }, { key: 'dollars', label: 'Dollars sold', format: 'money' }], rows: [{ id: 'a', name: 'Jordan Rivera', values: [3, 6200] }, { id: 'b', name: 'Casey Morgan', values: [2, 3450] }] },
  { kind: 'leaderboard', key: 'crews', label: 'Crews', failed: false, empty: '', columns: [{ key: 'done', label: 'Visits done', format: 'count' }, { key: 'hours', label: 'Hours', format: 'hours' }, { key: 'skips', label: 'Skips', format: 'count' }], rows: [{ id: 'c1', name: 'Mow Crew North', values: [31, 112.5, 2] }, { id: 'c2', name: 'Mow Crew South', values: [26, 98, 4] }, { id: 'c3', name: 'Landscape Crew', values: [7, 41.5, 1] }] },
]

/** Office "Today's problems" (list cards with one-tap rows), as the server hands them over — no money. */
export const HARNESS_OFFICE_DASHBOARD: import('../lib/dashboard-cards').CardData[] = [
  { kind: 'tile', key: 'office-skipped', label: 'Skipped visits', display: 'count', value: 3, goal: null, group: 'Problems', sub: 'Rain 2 · Gate locked 1' },
  { kind: 'list', key: 'office-carried-over', label: 'Visits carried over', group: 'Problems', count: 2, failed: false, empty: 'Nothing carried over.', rows: [
    { id: 'v1', title: 'Mow — Rivera, 14 Oak Lane', detail: 'Scheduled Mon Nov 9, still not done', href: '/visits/v1', tone: 'warn' },
    { id: 'v2', title: 'Edge — Morgan, 3 Birch Court', detail: 'Scheduled Tue Nov 10, still not done', href: '/visits/v2', tone: 'warn' },
  ] },
  { kind: 'list', key: 'office-unassigned', label: 'Visits with no crew', group: 'Problems', count: 1, failed: false, empty: 'Every visit has a crew.', rows: [{ id: 'v3', title: 'Mow — Lee, 9 Pine Road', detail: 'Thu Nov 12', href: '/visits/v3' }] },
  { kind: 'list', key: 'office-callbacks', label: 'Waiting on a call back', group: 'Problems', count: 0, failed: false, empty: 'Nobody is waiting on a call.', rows: [] },
]

/** A crew lead's "My day": ordered stops with the gate code, one done, the clock on. */
export const HARNESS_MY_DAY: import('../lib/dashboard-cards').CardData[] = [
  { kind: 'list', key: 'my-day', label: 'My day', group: 'My day', count: 3, sub: '1 done · 2 left', clock: true, failed: false, empty: 'No stops today.', rows: [
    { id: 'wo1', clockStopId: 'wo1', title: '1. 14 Oak Lane — Mow', detail: 'Gate code 4471. Dog in the back yard.', done: true },
    { id: 'wo2', clockStopId: 'wo2', title: '2. 3 Birch Court — Edge and blow', detail: 'Side gate sticks, lift to open.' },
    { id: 'wo3', clockStopId: 'wo3', title: '3. 9 Pine Road — Mow', detail: '' },
  ] },
  { kind: 'tile', key: 'my-visits-left', label: 'Visits left today', display: 'count', value: 2, goal: null, group: 'My day' },
  { kind: 'tile', key: 'my-hours-today', label: 'Person-hours today', display: 'count', value: 3.5, goal: null, group: 'My day', sub: 'of 8 budgeted' },
]

/** A brand-new company: every number a real zero. */
export const HARNESS_EMPTY_DASHBOARD: import('../lib/dashboard-cards').CardData[] = [
  { kind: 'tile', key: 'billed-week', label: 'Billed this week', display: 'money', value: 0, goal: null },
  { kind: 'tile', key: 'visits-done-week', label: 'Visits done', display: 'count', value: 0, goal: null },
]

/** Role dashboards (components/dashboard/RoleDashboard.tsx): the three standard presets as the server hands them over. */
type RoleFixture = { cards: import('../lib/dashboard-cards').CardData[]; layout: string[]; offered: Array<{ key: string; label: string; description: string }> }
const offer = (key: string, label: string, description = '') => ({ key, label, description })
/** The cockpit charts (2026-12-23): the job board as a ring with stage bars, and work by division as a donut. Drill rows link to jobs. */
const drillJobs = (prefix: string, n: number, detail: string) => Array.from({ length: n }, (_, i) => ({ id: `job:${prefix}${i}`, title: `${120 + i * 7} ${['Maple St', 'Briar Ln', 'Oak Ridge Dr', 'Kensington Ct', 'Poplar Tent Rd'][i % 5]}`, detail: `#26-${String(40 + i).padStart(4, '0')} · ${detail}`, href: `/ops/jobs/${prefix}${i}` }))
export const HARNESS_CHART_PROGRESS: import('../lib/dashboard-cards').ChartData = {
  kind: 'chart', chart: 'progress', key: 'production-progress', label: 'Production progress', failed: false, total: 27,
  sub: 'Open jobs by stage, as on the Jobs board. Tap a stage to see its jobs.', center: { value: 27, text: 'open jobs' },
  empty: 'No open or finished jobs yet.',
  segments: [
    { id: 'to_schedule', label: 'To schedule', count: 6, color: statusColor('sold'), rows: drillJobs('s', 6, 'To schedule · no date yet'), more: 0, allHref: '/ops' },
    { id: 'scheduled', label: 'Scheduled', count: 9, color: statusColor('scheduled'), rows: drillJobs('c', 9, 'Scheduled Dec 29'), more: 0, allHref: '/ops' },
    { id: 'in_progress', label: 'In progress', count: 4, color: statusColor('in_progress'), rows: drillJobs('p', 4, 'In progress · scheduled Dec 22'), more: 0, allHref: '/ops' },
    { id: 'to_collect', label: 'To collect', count: 8, color: statusColor('done'), rows: drillJobs('t', 8, 'To collect · finished Dec 15'), more: 0, allHref: '/ops' },
  ],
  finished: { id: 'finished', label: 'Finished this month', count: 11, rows: drillJobs('f', 11, 'finished Dec 18'), more: 0, allHref: '/ops' },
}
export const HARNESS_CHART_DIVISIONS: import('../lib/dashboard-cards').ChartData = {
  kind: 'chart', chart: 'distribution', key: 'work-distribution', label: 'Work distribution', failed: false, total: 33, selected: null,
  sub: 'Open jobs, plus jobs finished this month, by division. Tap one to see its work.', center: { value: 33, text: '22 jobs · 11 visits' },
  empty: 'No work in these dates yet.',
  segments: [
    { id: 'roofing', label: 'Roofing', count: 21, rows: drillJobs('r', 21, 'Scheduled · scheduled Dec 29'), more: 0 },
    { id: 'gutters', label: 'Gutters', count: 7, rows: drillJobs('g', 7, 'Sold · no date yet'), more: 0 },
    { id: 'siding', label: 'Siding', count: 4, rows: drillJobs('d', 4, 'In Progress · scheduled Dec 22'), more: 0 },
    { id: 'windows', label: 'Windows', count: 0, rows: [], more: 0 },
    { id: 'mixed', label: 'Several trades', count: 1, color: hueColor('slate'), rows: drillJobs('x', 1, 'Sold · no date yet'), more: 0 },
  ],
}
export const HARNESS_DIVISIONS = [{ slug: 'roofing', label: 'Roofing' }, { slug: 'gutters', label: 'Gutters' }, { slug: 'siding', label: 'Siding' }, { slug: 'windows', label: 'Windows' }]
export const HARNESS_ROLE_OWNER: RoleFixture = {
  cards: [
    { kind: 'tile', key: 'dollars-sold-month', label: 'Sold this month', display: 'money', value: 112560, goal: null, spark: [18400, 22100, 19600, 27300, 25800, 31500, 28900, 34200] },
    { kind: 'tile', key: 'open-pipeline', label: 'Quotes out (not signed)', display: 'money', value: 1139100, goal: null, sub: '42 quotes out, not signed' },
    { kind: 'tile', key: 'win-rate', label: 'Win rate', display: 'percent', value: 38, goal: null, sub: '3 of 8 closed this month' },
    { kind: 'tile', key: 'collected-month', label: 'Collected this month', display: 'money', value: 86400, goal: null, spark: [15200, 14100, 18900, 17400, 21600, 20300, 24800, 23100] },
    HARNESS_CHART_PROGRESS,
    HARNESS_CHART_DIVISIONS,
    { kind: 'tile', key: 'profit-month', label: 'Profit and margin', display: 'money', value: 62600, goal: null, ownersOnly: true, history: [{ label: 'Jul', margin: 0.29 }, { label: 'Aug', margin: 0.31 }, { label: 'Sep', margin: 0.36 }, { label: 'Oct', margin: 0.33 }, { label: 'Nov', margin: 0.38 }, { label: 'Dec', margin: 0.34 }], target: 35, sub: '34% margin · 11 jobs finished this month · 2 with no costs logged left out', parts: [{ key: 'sold', label: 'Price of finished jobs', value: 184200, display: 'money' }, { key: 'cost', label: 'Job costs', value: 121600, display: 'money' }] },
    { kind: 'goal', key: 'monthly-goal', label: 'Monthly goal', goalType: 'both', whose: 'company', dollars: { value: 112560, goal: 190000 }, sales: { value: 9, goal: 14 }, reps: { dollars: 182000, sales: 15, people: 6 }, setHref: '/admin/goals' },
    { kind: 'leaderboard', key: 'sold-by-rep-month', label: 'Sold this month by rep', failed: false, empty: 'No sales yet this month.', bars: true, columns: [{ key: 'dollars', label: 'Dollars sold', format: 'money' }], rows: [{ id: 'r1', name: 'Jordan Rivera', values: [48200] }, { id: 'r2', name: 'Casey Morgan', values: [31900] }, { id: 'r3', name: 'Riley Brooks', values: [20460] }, { id: 'r4', name: 'Avery Quinn', values: [12000] }] },
    { kind: 'leaderboard', key: 'ar-aging', label: 'Unpaid by age', failed: false, empty: 'No unpaid invoices.', columns: [{ key: 'n', label: 'Invoices', format: 'count' }, { key: 'owed', label: 'Owed', format: 'money' }], rows: [{ id: 'current', name: 'Not due yet', values: [6, 14200] }, { id: 'd1', name: '1–30 days late', values: [3, 7900] }, { id: 'd31', name: '31–60 days late', values: [0, 0] }, { id: 'd61', name: '61–90 days late', values: [2, 3100] }, { id: 'd90', name: 'Over 90 days late', values: [1, 1340] }] },
    { kind: 'scoreboard', key: 'classic-team-scoreboard', label: 'Team scoreboard' },
  ],
  layout: ['dollars-sold-month', 'open-pipeline', 'win-rate', 'collected-month', 'production-progress', 'work-distribution', 'profit-month', 'monthly-goal', 'sold-by-rep-month', 'ar-aging', 'classic-team-scoreboard'],
  offered: [offer('dollars-sold-month', 'Sold this month'), offer('open-pipeline', 'Quotes out (not signed)'), offer('win-rate', 'Win rate'), offer('collected-month', 'Collected this month'), offer('monthly-goal', 'Monthly goal'), offer('profit-month', 'Profit and margin'), offer('sold-by-rep-month', 'Sold this month by rep'), offer('ar-aging', 'Unpaid by age'), offer('needs-you', 'Needs you today'), offer('jobs-by-stage', 'Jobs by stage', 'Open jobs in each column of the job board.'), offer('classic-team-scoreboard', 'Team scoreboard')],
}
export const HARNESS_ROLE_OPS: RoleFixture = {
  cards: [
    { kind: 'tile', key: 'jobs-today', label: 'Jobs on the schedule today', display: 'count', value: 5, goal: null },
    { kind: 'tile', key: 'jobs-done-week', label: 'Jobs finished this week', display: 'count', value: 23, goal: null },
    { kind: 'tile', key: 'projects-active', label: 'Jobs in progress', display: 'count', value: 6, goal: null },
    HARNESS_CHART_PROGRESS,
    HARNESS_CHART_DIVISIONS,
    { kind: 'list', key: 'needs-you', label: 'Needs you today', count: 6, failed: false, empty: 'Nothing needs you right now.', rows: [{ id: 'jobs-to-schedule', title: 'Jobs to schedule', detail: '', href: '/today', value: 4, tone: 'warn' }, { id: 'orders-to-send', title: 'Orders to send', detail: '', href: '/today', value: 2, tone: 'warn' }] },
    { kind: 'tile', key: 'job-hours', label: 'Job hours vs estimate', display: 'count', value: 103.5, goal: null, sub: 'of 108 h estimated across 3 jobs · 1 over' },
  ],
  layout: ['jobs-today', 'jobs-done-week', 'projects-active', 'production-progress', 'work-distribution', 'needs-you', 'job-hours'],
  offered: [offer('jobs-today', 'Jobs on the schedule today'), offer('jobs-done-week', 'Jobs finished this week'), offer('projects-active', 'Jobs in progress'), offer('jobs-by-stage', 'Jobs by stage'), offer('needs-you', 'Needs you today'), offer('job-hours', 'Job hours vs estimate'), offer('classic-team-scoreboard', 'Team scoreboard', 'Setter and closer stats for the team.')],
}
export const HARNESS_ROLE_SALES: RoleFixture = {
  cards: [
    { kind: 'tile', key: 'dollars-sold-month', label: 'Sold this month', display: 'money', value: 43200, goal: null },
    { kind: 'tile', key: 'win-rate', label: 'Win rate', display: 'percent', value: 41, goal: null },
    { kind: 'tile', key: 'quotes-sent-week', label: 'Quotes sent', display: 'count', value: 6, goal: null },
    { kind: 'tile', key: 'won-vs-lost', label: 'Won vs lost', display: 'count', value: 4, goal: null, sub: '3 lost · 9 still open' },
    { kind: 'goal', key: 'monthly-goal', label: 'Monthly goal', goalType: 'both', whose: 'mine', dollars: { value: 43200, goal: 60000 }, sales: { value: 4, goal: 6 } },
    { kind: 'list', key: 'my-appointments-today', label: 'Today’s appointments', count: 2, failed: false, empty: 'No more appointments today.', rows: [{ id: 'a1', title: '112 Maple St', detail: '9:00 AM', href: '/appointments/a1' }, { id: 'a2', title: '48 Briar Ln', detail: '4:15 PM', href: '/appointments/a2' }] },
    { kind: 'leaderboard', key: 'deals-by-stage', label: 'Deals by stage', bars: true, failed: false, empty: 'No open deals.', columns: [{ key: 'n', label: 'Deals', format: 'count' }], rows: [{ id: 'lead', name: 'No quote yet', values: [6] }, { id: 'quote', name: 'Quoted, not signed', values: [5] }] },
    { kind: 'scoreboard', key: 'classic-team-scoreboard', label: 'Team scoreboard' },
  ],
  layout: ['dollars-sold-month', 'win-rate', 'quotes-sent-week', 'won-vs-lost', 'monthly-goal', 'my-appointments-today', 'deals-by-stage', 'classic-team-scoreboard'],
  offered: [offer('dollars-sold-month', 'Sold this month'), offer('win-rate', 'Win rate'), offer('quotes-sent-week', 'Quotes sent'), offer('won-vs-lost', 'Won vs lost'), offer('monthly-goal', 'Monthly goal'), offer('my-appointments-today', 'Today’s appointments'), offer('deals-by-stage', 'Deals by stage'), offer('my-quotes-out', 'Quotes waiting on a customer', 'Sent quotes still unsigned, oldest first.'), offer('classic-team-scoreboard', 'Team scoreboard')],
}
/** GET /api/dashboard/team-stats (this week) for the scoreboard card. */
export const HARNESS_TEAM_STATS = {
  setterStats: [],
  closerStats: [
    { id: 'c1', name: 'Jordan Rivera', role: 'sales_rep', doorsKnocked: 0, contacts: 0, inspectionsSet: 2, inspectionsReceived: 7, sits: 6, sales: 3, closeRate: '50', efficiency: '43' },
    { id: 'c2', name: 'Casey Morgan', role: 'sales_rep', doorsKnocked: 0, contacts: 0, inspectionsSet: 1, inspectionsReceived: 5, sits: 4, sales: 1, closeRate: '25', efficiency: '20' },
  ],
  teamMemberCount: 2,
}

/** GET /api/admin/dashboard-cards for the lawn company (an owner editing). */
export const HARNESS_DASHBOARD_CARDS_API = {
  mode: 'cards', editingMode: 'cards', custom: false, canBuildCards: false, canEdit: true,
  cards: [{ key: 'billed-week', goal: 25000 }, { key: 'collected-week', goal: null }, { key: 'visits-done-week', goal: null }, { key: 'salespeople', goal: null }],
  offered: [
    { key: 'billed-week', label: 'Billed this week', description: 'Job contracts and service invoices billed since Sunday, sales tax included (the Revenue report).', group: 'Money', goal: true, goalUnit: 'money' },
    { key: 'collected-week', label: 'Collected this week', description: 'Payments received since Sunday, refunds taken off (the Revenue report).', group: 'Money', goal: true, goalUnit: 'money' },
    { key: 'unpaid-overdue', label: 'Unpaid and overdue', description: 'What customers still owe on sent invoices, and how many are past due.', group: 'Money', goal: false, goalUnit: 'money' },
    { key: 'visits-done-week', label: 'Visits done', description: 'Visits finished this week, of the visits scheduled for the week.', group: 'Work', goal: true, goalUnit: 'count' },
    { key: 'quotes-won-week', label: 'Quotes won', description: 'Quotes approved and signed since Sunday.', group: 'Sales', goal: true, goalUnit: 'count' },
    { key: 'salespeople', label: 'Salespeople', description: 'Quotes won and dollars sold since Sunday, per salesperson.', group: 'Leaderboards', goal: false, goalUnit: 'count' },
  ],
  unavailable: [{ key: 'visit-hours-vs-plan', label: 'Visit hours vs plan', reason: 'Service-plan visits have no planned duration, so there is nothing to compare clocked hours against.' }],
}

export const BANNER = {
  announcement: {
    id: '11111111-1111-4111-8111-111111111111', title: "What's new",
    lines: ["Payroll is now one screen. Review 'Needs you', then press Approve.", 'Suppliers live in Settings → Vendors: add ABC’s order email.', 'Reports: start from a template in Reports.'],
    link: '/whats-new',
  },
}
export const ANNOUNCEMENTS = {
  announcements: [{
    id: '11111111-1111-4111-8111-111111111111', slug: 'whats-new-2026-10', title: "What's new", link_url: '/whats-new', active: true,
    starts_at: '2026-10-22T12:00:00Z', ends_at: '2026-11-05T12:00:00Z',
    body: { owner: ['Payroll is now one screen.'], ops: ['Send material orders from the job’s order sheet.'] },
    dismissed: [{ name: 'Nathan Hall', at: '2026-10-23T12:00:00Z' }], not_dismissed: [{ name: 'Setter Sam' }],
  }],
}

export const DEFAULT_PLANS = {
  defaults: [{ id: 'd1', role: 'setter', roleLabel: 'Senior Field Marketer', planId: 'p5', planName: 'Setter', ratePercent: 5, effectiveFrom: '2026-10-24' }],
  plans: [
    { id: 'plan-closer', name: 'Closer', is_active: true, base_percentage: 7, applicable_roles: ['sales_rep'] },
    { id: 'p5', name: 'Setter', is_active: false, base_percentage: 5, applicable_roles: ['setter'] },
  ],
  gaps: [{ role: 'sales_rep', roleLabel: 'Closer', people: [{ id: 'r1', name: 'Cam Hill' }, { id: 'r2', name: 'Tim Joyce' }] }],
}

export const HARNESS_QUEUES = [
  { id: 'today-appointments', title: "Today's appointments", count: 2, empty: 'No more appointments today.', items: [
    { id: 'a1', title: '12 Elm Street, Concord NC 28025', detail: '3:30 PM', href: '#', ref: 'Appointment', note: '3:30 PM' },
    { id: 'a2', title: '4400 Very Long Boulevard Name Suite 200, Mooresville NC 28117', detail: '5:00 PM', href: '#', ref: 'Appointment', note: '5:00 PM' },
  ] },
  { id: 'outcomes-to-log', title: 'Outcomes to log', count: 0, empty: 'Every past appointment has an outcome.', items: [] },
  { id: 'unsigned-proposals', title: 'Proposals waiting for a signature', count: 9, empty: 'Nothing waiting on a customer.', items: [
    { id: 'p1', title: 'Ashley Gaines', detail: '#P-00118 · $18,430.50', href: '#', ref: 'Proposal #P-00118', note: 'waiting since Oct 21' },
  ] },
]

/** Fictional week for the Pay-this-week screen (names, jobs and amounts are made up). Totals are summed from the people, as the server does. */
const PAY_WEEK_SAMPLE = {
  canApprove: true, blockedBy: null, period: { id: '00000000-0000-4000-8000-000000000001', label: 'Week ending 2026-10-25', cutoffAt: '2026-10-26T03:59:59.999Z', payDate: '2026-10-30', status: 'open', weekStart: '2026-10-19', weekEnding: '2026-10-25' },
  schedule: { words: 'Monday–Sunday · closes Sunday 11:59 PM · paid Friday · money in by Wednesday 11:59 PM still pays that week' },
  viewer: { canApprove: true, canEditSchedule: true },
  advances: [{ id: 'adv1', userId: 'u-riley', name: 'Riley Moss', amount: 500, givenOn: '2026-10-12', note: 'truck repair', outstanding: 500, rule: '$100 a week', thisWeek: 100, belowMinimumOk: false, limited: false }],
  state: 'draft',
  needs: [
    { kind: 'hours', userId: 'u-avery', name: 'Avery Lin', rate: 18 },
    { kind: 'bonus', id: 'b1', userId: 'u-riley', name: 'Riley Moss', amount: 250, what: 'Setter ramp bonus: 4 appointments set in first 30 days' },
    { kind: 'plans', text: '2 people have no pay plan, so they are paid nothing', names: ['Cam Hill', 'Tim Joyce'], href: '/admin/comp-plans' },
    { kind: 'minimum', userId: 'u-taylor', name: 'Taylor Finch', minimum: 500, commission: 180, topUp: 320 },
  ],
  warnings: [{ code: 'first_time', text: 'Taylor Finch is being paid for the first time.' }, { code: 'backlog', text: '2 jobs that finished before 2026-10-15 are included. Nothing has paid them yet.' }],
  backlog: { jobs: 2, amount: 2170, since: '2026-10-15' },
  people: [
    { userId: 'u-jordan', name: 'Jordan Vale', roleLabel: 'Closer', total: 2394, raw: 2394, hoursMissing: false, lines: [
      { kind: 'Commission', what: '26-0141 · 12 Example Maple Ln', math: '$18,400 × 7% closer = $1,288', amount: 1288, jobId: 'j1', jobNumber: '26-0141', participantRole: 'sales_rep' },
      { kind: 'Commission', what: '26-0144 · 408 Sample Birch Ct that has a very long address line to wrap', math: '$12,600 × 7% closer = $882', amount: 882, jobId: 'j2', jobNumber: '26-0144', participantRole: 'sales_rep' },
      { kind: 'Commission', what: '26-0129 · 19 Imaginary Elm Ave', math: '$9,200 × 7% closer = $644, reduced to $224 to stay inside the 18% pool', amount: 224, jobId: 'j3', jobNumber: '26-0129', participantRole: 'sales_rep' },
    ] },
    { userId: 'u-riley', name: 'Riley Moss', roleLabel: 'Setter', total: 820, raw: 820, hoursMissing: false, lines: [{ kind: 'Commission', what: '26-0141 · 12 Example Maple Ln', math: '$18,400 × 5% setter = $920', amount: 920, jobId: 'j1', jobNumber: '26-0141', participantRole: 'setter' }, { kind: 'Adjustment', adjustmentKind: 'advance_recovery', what: 'Advance repaid', math: 'Advance repaid: $100 of the $500 given 2026-10-12 (truck repair)', amount: -100 }] },
    { userId: 'u-sky', name: 'Sky Arden', roleLabel: 'Field Marketer', total: 500, raw: 500, hoursMissing: false, lines: [{ kind: 'Commission', what: '26-0144 · 408 Sample Birch Ct', math: '$6,000 × 3% setter = $180', amount: 180, jobId: 'j2', jobNumber: '26-0144', participantRole: 'setter' }, { kind: 'Minimum', what: 'Weekly minimum', math: 'Greater of $500 or earnings: $500 − $180 earned = $320', amount: 320 }] },
    { userId: 'u-casey', name: 'Casey Park', roleLabel: 'Sales manager', total: 1104, raw: 1104, hoursMissing: false, lines: [{ kind: 'Commission', what: '26-0141 · 12 Example Maple Ln', math: '$18,400 × 6% sales manager override = $1,104', amount: 1104, jobId: 'j1', jobNumber: '26-0141', participantRole: 'closer_manager_override' }] },
    { userId: 'u-taylor', name: 'Taylor Finch', roleLabel: 'Setter', total: 630, raw: 630, hoursMissing: false, lines: [{ kind: 'Commission', what: '26-0144 · 408 Sample Birch Ct', math: '$12,600 × 5% setter = $630', amount: 630, jobId: 'j2', jobNumber: '26-0144', participantRole: 'setter' }] },
    { userId: 'u-mia', name: 'Mia Cruz', roleLabel: 'Canvasser', total: 190.5, raw: 190.5, hoursMissing: false, lines: [{ kind: 'Hourly', what: 'Hourly', math: '10.5 hrs × $18', amount: 189 }, { kind: 'Units', what: 'Per-unit pay', math: 'Per-unit pay from the comp plan', amount: 1.5 }] },
    { userId: 'u-avery', name: 'Avery Lin', roleLabel: 'Canvasser', total: 0, raw: 0, hoursMissing: true, lines: [] },
  ],
  jobs: [
    { jobId: 'j1', jobNumber: '26-0141', address: '12 Example Maple Ln', commissionBase: 18400, total: 3312, paid: [
      { userId: 'u-jordan', name: 'Jordan Vale', roleLabel: 'closer', amount: 1288, math: '$18,400 × 7% closer = $1,288' },
      { userId: 'u-riley', name: 'Riley Moss', roleLabel: 'setter', amount: 920, math: '$18,400 × 5% setter = $920' },
      { userId: 'u-casey', name: 'Casey Park', roleLabel: 'sales manager override', amount: 1104, math: '$18,400 × 6% sales manager override = $1,104' },
    ] },
  ],
  waiting: [
    { jobId: 'j4', jobNumber: '26-0150', address: '5 Fictional Oak Dr', reason: 'Customer still owes $4,200 of $21,000', code: 'owes', who: [{ name: 'Jordan Vale', roleLabel: 'closer', estimate: 1470 }, { name: 'Riley Moss', roleLabel: 'setter', estimate: 1050 }] },
    { jobId: 'j5', jobNumber: '26-0152', address: '290 Mock Cedar Way', reason: 'Install not marked complete', code: 'not_installed', who: [{ name: 'Jordan Vale', roleLabel: 'closer', estimate: 1106 }] },
  ],
  earlier: [{ id: 'e1', weekEnding: '2026-10-14', payDate: '2026-10-16', status: 'locked' }],
  nextWeek: null,
  directory: [{ id: 'u-jordan', name: 'Jordan Vale' }, { id: 'u-riley', name: 'Riley Moss' }, { id: 'u-casey', name: 'Casey Park' }],
}

const PAY_WEEK_PAID = PAY_WEEK_SAMPLE.people.filter((p) => p.total > 0)
export const PAY_WEEK = { ...PAY_WEEK_SAMPLE, totals: { amount: Math.round(PAY_WEEK_PAID.reduce((s, p) => s + p.total, 0) * 100) / 100, people: PAY_WEEK_PAID.length } }

/** "Paid as" on the same week (made up): W-2, 1099 and not set, and who the one question is about. */
export const WEEK_PAID_AS = {
  ready: true,
  types: { 'u-jordan': '1099', 'u-riley': '1099', 'u-casey': 'w2', 'u-mia': '1099' },
  totals: [{ paidAs: 'w2', people: 1, amount: 1104 }, { paidAs: '1099', people: 3, amount: 3404.5 }, { paidAs: null, people: 2, amount: 1130 }],
  ask: [{ id: 'u-sky', name: 'Sky Arden', roleLabel: 'Field Marketer', salesRep: false }, { id: 'u-taylor', name: 'Taylor Finch with a long last name', roleLabel: 'Closer', salesRep: true }, { id: 'u-avery', name: 'Avery Lin', roleLabel: 'Canvasser', salesRep: false }],
}
export const PERSON_PAID_AS = { ready: true, now: '1099', lines: [{ paidAs: '1099', startsOn: '2000-01-01' }], w9: { onFile: false, onCrew: false }, hourly: true, today: '2026-10-25' }
export const PAY_YEAR = {
  year: 2026, thisYear: 2026, ready: true, limit: 2000,
  totals: [{ paidAs: 'w2', people: 2, amount: 48210.5 }, { paidAs: '1099', people: 3, amount: 1230684.25 }, { paidAs: 'owner', people: 1, amount: 9000 }, { paidAs: null, people: 1, amount: 640 }],
  outside: { unmatchedAmount: 410, byDayPaid: 1, unmatched: [{ id: 'x1', paidOn: '2026-08-28', jobId: 'j1', jobNumber: '26-0141', payee: 'Several people, as typed on the old sheet', amount: 300 }, { id: 'x2', paidOn: '2026-09-04', jobId: 'j2', jobNumber: '26-0144', payee: '', amount: 110 }] },
  // The weeks past payday come in their own request (PAY_YEAR_WEEKS).
  notApproved: [], late: [{ payDate: '2026-11-13', weekEnding: '2026-11-08', known: false }, { payDate: '2026-12-25', weekEnding: '2026-12-20', known: false }],
  outsideHidden: false,
  newYear: [{ payDate: '2026-01-02', countsIn: 2026, approved: true, checks: [{ name: 'Jordan Vale', amount: 980 }, { name: 'Riley Moss', amount: 420.5 }] }, { payDate: '2027-01-01', countsIn: 2027, approved: false, checks: [] }],
  liveUnits: { weeks: 3, amount: 85 },
  rows: [
    { userId: 'u-jordan', name: 'Jordan Vale', paidAs: '1099', payroll: 1218684.25, outside: 9900, paid: 1228584.25, extras: { count: 2, amount: 150, noValue: 1 }, w9: { onFile: true, onCrew: false }, limit: 'over' },
    { userId: 'u-riley', name: 'Riley Moss with quite a long last name', paidAs: '1099', payroll: 1950, outside: 0, paid: 1950, extras: { count: 1, amount: 75, noValue: 0 }, w9: { onFile: false, onCrew: false }, limit: 'extras' },
    { userId: 'u-mia', name: 'Mia Cruz', paidAs: '1099', payroll: 150, outside: 0, paid: 150, extras: { count: 0, amount: 0, noValue: 0 }, w9: { onFile: false, onCrew: false }, limit: 'under' },
    { userId: 'u-casey', name: 'Casey Park', paidAs: 'w2', payroll: 48210.5, outside: 0, paid: 48210.5, extras: { count: 0, amount: 0, noValue: 0 }, w9: { onFile: false, onCrew: false }, limit: null },
    { userId: 'u-sky', name: 'Sky Arden', paidAs: null, payroll: 640, outside: 0, paid: 640, extras: { count: 0, amount: 0, noValue: 0 }, w9: { onFile: false, onCrew: false }, limit: null },
  ],
}
export const PAY_YEAR_WEEKS = { year: 2026, weeks: [{ payDate: '2026-11-13', weekEnding: '2026-11-08', known: true }, { payDate: '2026-12-25', weekEnding: '2026-12-20', known: false }] }

/** The "Change who gets what" sheet for one job (fictional). */
export const JOB_SPLIT = {
  periodId: '00000000-0000-4000-8000-000000000001',
  job: { id: 'j1', number: '26-0141', address: '12 Example Maple Ln', base: 18400 },
  capPercent: 18,
  status: 'Pays on this check',
  lines: [
    { key: 'u-jordan|sales_rep', userId: 'u-jordan', name: 'Jordan Vale', role: 'sales_rep', storageRole: 'closer', word: 'closer', percent: 7, amount: 1288, setByOffice: false },
    { key: 'u-riley|setter', userId: 'u-riley', name: 'Riley Moss', role: 'setter', storageRole: 'setter', word: 'setter', percent: 5, amount: 920, setByOffice: true },
    { key: 'u-casey|closer_manager_override', userId: 'u-casey', name: 'Casey Park', role: 'closer_manager_override', storageRole: 'closer_manager_override', word: 'sales manager override', percent: 6, amount: 1104, setByOffice: false },
  ],
  people: [{ id: 'u-jordan', name: 'Jordan Vale' }, { id: 'u-riley', name: 'Riley Moss' }, { id: 'u-casey', name: 'Casey Park' }, { id: 'u-sky', name: 'Sky Arden' }],
}

/** Pay-week settings sheet: current schedule + the dates preview. */
export const PAY_WEEK_SCHEDULE = { schedule: { weekStartDay: 4, cutoffTime: '23:59', paydayWeekday: 5, lateFunding: null }, timeZone: 'America/New_York', words: 'Thursday–Wednesday · closes Wednesday 11:59 PM · paid Friday', canEdit: true }
export const PAY_WEEK_SCHEDULE_PREVIEW = {
  current: { schedule: PAY_WEEK_SCHEDULE.schedule, words: PAY_WEEK_SCHEDULE.words },
  next: { schedule: { weekStartDay: 1, cutoffTime: '23:59', paydayWeekday: 5, lateFunding: { weekday: 3, time: '23:59' } }, words: 'Monday–Sunday · closes Sunday 11:59 PM · paid Friday · money in by Wednesday 11:59 PM still pays that week' },
  unchanged: false,
  preview: { firstWeek: { start: '2026-11-12', end: '2026-11-15', payDate: '2026-11-20', days: 4 }, then: [{ start: '2026-11-16', end: '2026-11-22', payDate: '2026-11-27' }, { start: '2026-11-23', end: '2026-11-29', payDate: '2026-12-04' }] },
  blockers: [],
  oldWeeks: [{ periodId: 'w-old', weekEnding: '2026-11-11', movesTo: '2026-11-15', what: 'fixes' }],
}

export const MY_PAY = {
  name: 'Jordan Vale',
  headline: { amount: 2394, state: 'draft', payDate: '2026-10-30' },
  thisWeek: [
    { key: 't1', title: '26-0141 · 12 Example Maple Ln', why: "On Friday's check (2026-10-30).", amount: 1288, math: '$18,400 × 7% closer = $1,288', jobId: 'j1', lineKind: 'Commission' },
    { key: 't2', title: '26-0144 · 408 Sample Birch Ct, a very long address that has to wrap on a phone', why: "On Friday's check (2026-10-30).", amount: 882, math: '$12,600 × 7% closer = $882', jobId: 'j2', lineKind: 'Commission' },
    { key: 't3', title: '26-0129 · 19 Imaginary Elm Ave', why: "On Friday's check (2026-10-30).", amount: 224, math: '$9,200 × 7% closer = $644, reduced to $224 to stay inside the 18% pool', jobId: 'j3', lineKind: 'Commission' },
    { key: 't4', title: 'Weekly minimum', why: "On the Friday check (2026-10-30).", amount: 0, math: 'Greater of $500 or earnings: $500 − $2,394 earned = $0', lineKind: 'Minimum' },
  ],
  coming: [
    { key: 'c1', title: '26-0150 · 5 Fictional Oak Dr', why: 'Customer still owes $4,200 of $21,000', amount: 1470, math: 'Estimate: closer line on this job', jobId: 'j4', lineKind: 'Commission' },
    { key: 'c2', title: '26-0152 · 290 Mock Cedar Way', why: 'Install not marked complete', amount: 1106, math: 'Estimate: closer line on this job', jobId: 'j5', lineKind: 'Commission' },
  ],
  comingTotal: 2576,
  paid: [{ periodId: 'p-old', payDate: '2026-10-16', total: 980, lines: [{ key: 'p1', title: '26-0120 · 731 Pretend Spruce Ln', why: 'Paid 2026-10-16.', amount: 980, math: '$14,000 × 7% closer = $980', jobId: 'j6', lineKind: 'Commission' }] }],
  disputes: [{ id: 'd1', label: '26-0120 · 731 Pretend Spruce Ln', message: 'I closed this alone', status: 'open', reply: null, createdAt: '2026-10-20T12:00:00Z' }],
  nextWeekFixes: [],
}

const msg = (o: Record<string, unknown>) => ({ user_id: 'u2', author_name: 'Sam (closer)', type: 'note', body: '', created_at: '2026-10-21T16:12:00Z', audience: 'team', priority: null, restricted_pricing: false, origin: 'human', reply_to_id: null, mentioned_user_ids: [], pinned_at: null, pin_scope: null, pin_expires_at: null, edited_at: null, deleted: false, legacy: false, ...o })
export const HARNESS_THREAD = {
  messages: [
    msg({ id: 'm5', author_name: 'Riley (ops)', audience: 'production', body: 'Materials ordered, delivery Wed AM. Dumpster goes on the street, not the driveway.', created_at: '2026-10-22T13:02:00Z' }),
    msg({ id: 's1', origin: 'system', type: 'status_change', user_id: null, author_name: null, body: 'Status → Scheduled', created_at: '2026-10-22T12:00:00Z' }),
    msg({ id: 'm4', body: '@Riley Ops can you confirm the dumpster drop? She asked twice.', priority: 'needs_reply', mentioned_user_ids: ['u3'], created_at: '2026-10-21T21:40:00Z' }),
    msg({ id: 'm3', author_name: 'Sam (closer)', audience: 'sales', restricted_pricing: true, body: 'Signed at $18,400, gave $500 off for cash. Wife picked Onyx.', created_at: '2026-10-21T19:48:00Z' }),
    msg({ id: 'm1', user_id: 'u1', author_name: 'Jordan (setter)', body: 'Homeowner works nights, best time is after 2pm. Big dog, friendly.', created_at: '2026-10-21T16:12:00Z' }),
  ],
  pinned: [msg({ id: 'p1', body: 'Dog in back yard. Gate code 4471. Call before arrival.', pinned_at: '2026-10-21T16:20:00Z', pin_scope: 'customer' })],
  nextBefore: '2026-10-21T16:12:00Z',
  hiddenSalesCount: 0,
  writable: ['team', 'sales', 'production', 'crew'],
  defaultAudience: 'team',
  canAllowSetters: true,
  canPin: true,
  viewerId: 'u2',
  isOwner: true,
  seesSalesHistoryChip: false,
}

export const HARNESS_FILE_CTX = {
  // An office owner: may pin and unpin.
  viewer: { ownerLike: true, jobBoard: true, jobEdit: true, managerLike: false, setterLike: false, pricingBarred: false },
  customer: { id: 'c1', name: 'Ashley Gaines', phone: '(704) 555-0142', email: 'ashley@example.com', address_text: '1423 Maple Ridge Dr, Concord NC' },
  deal: { id: 'd2', owner_user_id: 'u2', setter_user_id: 'u1', customer_id: 'c1', lead_id: null, address_text: '1423 Maple Ridge Dr, Concord NC', status: 'won' },
  deals: [
    { id: 'd2', address_text: '1423 Maple Ridge Dr, Concord NC', status: 'won', created_at: '2026-10-01T12:00:00Z' },
    { id: 'd1', address_text: '1423 Maple Ridge Dr, Concord NC', status: 'won', created_at: '2016-04-01T12:00:00Z' },
  ],
  job: { id: 'j1', job_number: '26-0026', status: 'in_progress', project_id: 'p1', sale_amount: 18400, scheduled_date: '2026-10-29', completed_at: null, payroll_sent_at: null, materials_status: 'ordered', materials_eta: '2026-10-28' },
  stages: [
    { key: 'lead', label: 'Lead', tab: 'sales', state: 'done' },
    { key: 'inspection', label: 'Inspection', tab: 'sales', state: 'done' },
    { key: 'proposal', label: 'Proposal', tab: 'sales', state: 'done' },
    { key: 'signed', label: 'Signed', tab: 'sales', state: 'done' },
    { key: 'scheduled', label: 'Scheduled', tab: 'job', state: 'done' },
    { key: 'installed', label: 'Installed', tab: 'job', state: 'current' },
    { key: 'paid', label: 'Paid', tab: 'money', state: 'todo' },
  ],
  next: { label: 'Mark installed', tab: 'job' },
  proposalWord: 'Proposal',
  proposalCount: 1,
  acceptedProposalCount: 1,
  declinedProposalCount: 0,
  signedContract: true,
  tabs: ['overview', 'sales', 'job', 'money', 'files', 'notes'],
  pinned: [{ id: 'p1', body: 'Dog in back yard. Gate code 4471. Call before arrival.' }],
}

/** The lawn / service company's file (7 steps once CF-3 lands; no pinned alert). Same shape as the roofing one above. */
export const HARNESS_FILE_CTX_LAWN = {
  ...HARNESS_FILE_CTX,
  proposalWord: 'Quote',
  customer: { id: 'c1', name: 'Testing Tester', phone: '(704) 555-0142', email: 'tester@example.com', address_text: '12 Oak Ln, Concord NC' },
  deal: { ...HARNESS_FILE_CTX.deal, address_text: '12 Oak Ln, Concord NC' },
  deals: [HARNESS_FILE_CTX.deals[0]],
  job: { ...HARNESS_FILE_CTX.job, job_number: '26-0002', status: 'scheduled', completed_at: null },
  stages: HARNESS_FILE_CTX.stages.map((x) => (x.key === 'scheduled' ? { ...x, state: 'current' } : x.key === 'installed' ? { ...x, state: 'todo' } : x)),
  next: { label: 'Mark done', tab: 'job' },
  pinned: [],
}

/** The company's week the ticker harness screens are drawn on (Sun Sep 27 .. Sun Oct 4 2026; "so far" ends Oct 4 as if it were the last day). */
export const HARNESS_WEEK = { weekStart: '2026-09-27T04:00:00.000Z', soFarEnd: '2026-10-04T04:00:00.000Z', weekEnd: '2026-10-04T04:00:00.000Z', prevWeekStart: '2026-09-20T04:00:00.000Z', prevSoFarEnd: '2026-09-27T04:00:00.000Z' }
export const HARNESS_SIGNING_REQUESTS = {
  ready: true, limit: 100, windows: HARNESS_WEEK,
  requests: [
    { id: 'sr1', title: 'Photo release - Pat Lee', status: 'pending', created_at: '2026-09-29T14:00:00Z', completed_at: null, expires_at: '2099-10-29T14:00:00Z', signers: [{ role_label: 'Customer', name: 'Pat Lee', status: 'pending', order_index: 0 }] },
    { id: 'sr2', title: 'Service agreement - Dana Whitfield', status: 'completed', created_at: '2026-09-22T14:00:00Z', completed_at: '2026-09-30T16:00:00Z', expires_at: '2026-10-22T14:00:00Z', signers: [{ role_label: 'Customer', name: 'Dana Whitfield', status: 'signed', order_index: 0 }] },
    { id: 'sr3', title: 'Access form - Bill Cox', status: 'declined', created_at: '2026-09-10T14:00:00Z', completed_at: null, expires_at: '2026-10-10T14:00:00Z', signers: [{ role_label: 'Customer', name: 'Bill Cox', status: 'declined', order_index: 0 }] },
  ],
}
/** "Sign in order" (2026-12-21): one request waiting on its 2nd of 3 signers, with the company countersigning last. */
export const HARNESS_SIGNING_REQUESTS_IN_ORDER = {
  ready: true, limit: 100, windows: HARNESS_WEEK,
  requests: [
    { id: 'sr4', title: 'Lease - 12 Elm St', status: 'pending', signing_order: 'serial', created_at: '2026-09-29T14:00:00Z', completed_at: null, expires_at: '2099-10-29T14:00:00Z', signers: [{ id: 'a', role_label: 'Owner', name: 'Olive Owner', status: 'signed', order_index: 0 }, { id: 'b', role_label: 'Tenant', name: 'Tom Tenant', status: 'viewed', order_index: 1 }, { id: 'c', role_label: 'Company', name: 'Nathan Hall', status: 'pending', order_index: 2, is_company: true }] },
    ...HARNESS_SIGNING_REQUESTS.requests,
  ],
}
export const HARNESS_SIGNING_DETAIL_IN_ORDER = {
  id: 'sr4', title: 'Lease - 12 Elm St', status: 'viewed', statusLabel: 'Opened', signingOrder: 'serial',
  signers: [
    { id: 'a', role: 'Owner', name: 'Olive Owner', email: 'olive@example.com', order: 0, isCompany: false, status: 'signed', signedAt: '2026-09-30T14:00:00Z' },
    { id: 'b', role: 'Tenant', name: 'Tom Tenant', email: 'tom@example.com', order: 1, isCompany: false, status: 'viewed', signedAt: null },
    { id: 'c', role: 'Company', name: 'Nathan Hall', email: 'nathan@example.com', order: 2, isCompany: true, status: 'pending', signedAt: null },
  ],
  events: [], hasSigned: false, hasCertificate: false, pdfSha256: null, voidReason: null, declineReason: null,
}
export const HARNESS_SEND_TEMPLATES_IN_ORDER = { ready: true, canManage: false, saleFlow: true, templates: [{ id: 't2', name: 'Lease', page_count: 2, roles: [{ key: 'owner', label: 'Owner', order: 0 }, { key: 'tenant', label: 'Tenant', order: 1 }, { key: 'guarantor', label: 'Guarantor', order: 2 }] }] }
export const HARNESS_SEND_TEMPLATE_IN_ORDER = { id: 't2', name: 'Lease', pageCount: 2, roles: HARNESS_SEND_TEMPLATES_IN_ORDER.templates[0].roles, fields: [], signingOrder: 'serial' }
export const HARNESS_WORK_ORDERS = [
  { id: 'w1', work_order_number: 'WO-0015', title: 'Go-back: ridge cap lifting at rear slope', work_order_type: 'go_back', status: 'pending', priority: 'high', address: '12 Elm St', city: 'Concord', state: 'NC', scheduled_date: null, created_at: '2026-10-20T12:00:00Z', customers: { id: 'c1', name: 'Ashley Gaines' }, assigned_user: null, assigned_sub: { id: 's1', company_name: 'Carolina Roofing' } },
  { id: 'w2', work_order_number: 'WO-0014', title: 'Warranty: skylight leak', work_order_type: 'warranty', status: 'scheduled', priority: 'normal', address: '88 Oak Ave', city: 'Kannapolis', state: 'NC', scheduled_date: '2026-10-29', created_at: '2026-10-18T12:00:00Z', customers: { id: 'c2', name: 'Bill Cox' }, assigned_user: { id: 'u1', full_name: 'Steve Potts' }, assigned_sub: null },
  { id: 'w3', work_order_number: 'WO-0012', title: 'Punch list', work_order_type: 'punch_list', status: 'completed', priority: 'low', address: '4 Pine Rd', city: 'Concord', state: 'NC', scheduled_date: '2026-10-02', created_at: '2026-09-30T12:00:00Z', completed_at: '2026-10-01T15:00:00Z', customers: null, assigned_user: null, assigned_sub: null },
]
export const HARNESS_CUSTOMERS = [
  { id: 'c1', name: 'Ashley Gaines', phone: '(704) 555-0142', email: 'ashley@example.com', address_text: '1423 Maple Ridge Dr, Concord NC', bought: true },
  { id: 'c2', name: 'Bill Cox', phone: '(704) 555-0199', email: 'bill@example.com', address_text: '88 Oak Ave, Kannapolis NC', bought: true },
  { id: 'c3', name: 'Dana Whitfield', phone: null, email: null, address_text: '9 Birch Ln, Concord NC', bought: false },
]
export const HARNESS_PROPOSALS = {
  role: 'admin', current_user_id: 'u1', show_money: true, show_financials: true,
  windows: HARNESS_WEEK, today: '2026-10-03', time_zone: 'America/New_York',
  proposals: [
    { id: 'p1', proposal_number: 'P-00118', customer_name: 'Ashley Gaines', customer_address: '1423 Maple Ridge Dr, Concord NC', title: 'Roof replacement', status: 'accepted', total: 18400, created_at: '2026-10-01T12:00:00Z', sent_at: '2026-09-29T14:00:00Z', accepted_at: '2026-10-01T15:00:00Z', created_by: 'u1', users: { full_name: 'Nathan Hall' } },
    { id: 'p2', proposal_number: 'P-00121', customer_name: 'Dana Whitfield', customer_address: '9 Birch Ln, Concord NC', title: 'Roof + gutters', status: 'sent', total: 24310, created_at: '2026-10-19T12:00:00Z', sent_at: '2026-10-19T14:00:00Z', created_by: 'u1', users: { full_name: 'Nathan Hall' } },
    { id: 'p3', proposal_number: 'P-00122', customer_name: 'Lee Park', customer_address: '3 Cedar Ct, Concord NC', title: 'Repair', status: 'draft', total: 2300, created_at: '2026-10-21T12:00:00Z', sent_at: null, created_by: 'u2', users: { full_name: 'Sam Closer' } },
  ],
}
export const HARNESS_LEADS = {
  leads: [
    { id: 'l1', homeowner_name: 'Ashley Gaines', email: 'a@example.com', phone: '(704) 555-0142', address_text: '1423 Maple Ridge Dr', status: 'new', source: 'door', source_type: null, channel: 'outbound', campaign_id: null, lead_source_id: null, owner_user_id: 'u1', owner_display_name: 'Jordan Setter', created_at: '2026-10-20T12:00:00Z', users: { full_name: 'Jordan Setter' }, campaigns: null, lead_sources: null, opportunity_id: null },
    { id: 'l2', homeowner_name: 'Bill Cox', email: null, phone: '(704) 555-0199', address_text: '88 Oak Ave', status: 'appointment', source: 'web', source_type: null, channel: 'inbound', campaign_id: null, lead_source_id: null, owner_user_id: null, owner_display_name: null, created_at: '2026-10-19T12:00:00Z', users: null, campaigns: { name: 'Fall storm' }, lead_sources: { name: 'Website' }, opportunity_id: 'o1' },
  ],
  pagination: { page: 1, limit: 50, total: 2, totalPages: 1, hasMore: false },
}
export const HARNESS_PROFIT_ROWS = [
  { id: 'j1', jobNumber: '26-0041', customerName: 'Ashley Gaines', address: '1423 Maple Ridge Dr, Concord NC', saleDate: '2026-10-01', saleAmount: 18400, financeCost: 0, commissionBase: 18400, materials: 6100, labor: 4060, misc: 0, totalExpenses: 10160, commission: 2760, commissionNote: 'pays next week', grossProfit: 5480, profitBeforeCommission: 8240, grossPercent: 29.78, notes: 'Dumpster on the street', status: 'Deposit Received', unreviewed: true, stage: 'In progress', payment: 'Partially paid', jobStatus: 'in_progress', callCenter: false },
  { id: 'j2', jobNumber: '26-0038', customerName: 'Bill Cox', address: '88 Oak Ave, Kannapolis NC', saleDate: '2026-09-12', saleAmount: 16325, financeCost: 900, commissionBase: 16325, materials: 5200, labor: 4060, misc: 200, totalExpenses: 9460, commission: 4100, commissionNote: 'paid', grossProfit: 2765, profitBeforeCommission: 6865, grossPercent: 16.94, notes: null, status: 'Reconciled & Closed', unreviewed: false, stage: 'Done', payment: 'Paid in full', jobStatus: 'collected', callCenter: true },
  { id: 'j3', jobNumber: '26-0030', customerName: 'Dana Whitfield', address: '9 Birch Ln', saleDate: '2026-08-20', saleAmount: 9000, financeCost: 0, commissionBase: 9000, materials: 3000, labor: 2000, misc: 0, totalExpenses: 5000, commission: null, commissionNote: null, grossProfit: null, grossPercent: null, notes: null, status: 'Sold', unreviewed: false, stage: 'Sold / To schedule', payment: 'Unpaid', jobStatus: 'sold', callCenter: false },
  { id: 'j4', jobNumber: '26-0012', customerName: 'Sam Ortega', address: '5 Elm St', saleDate: '2026-09-02', saleAmount: 12000, financeCost: 0, commissionBase: 12000, materials: 0, labor: 0, misc: 0, totalExpenses: 0, commission: null, commissionNote: null, grossProfit: null, grossPercent: null, notes: null, status: 'Cancelled', unreviewed: false, stage: 'Cancelled', payment: null, jobStatus: 'cancelled', callCenter: false },
]

/** 45 made-up jobs for the tracker's layout: two losses, one with no costs, one with no commission, a long builder and lot name. */
export const HARNESS_PROFIT_MANY = Array.from({ length: 45 }, (_, i) => {
  const names = ['Ashley Gaines', 'Bill Cox', 'Dana Whitfield', 'Sam Ortega', 'Priya Natarajan', 'Marcus Bell', 'Lena Hoffman', 'Carlos Ibarra', 'Joyce Tan']
  const streets = ['Maple Ridge Dr', 'Oak Ave', 'Birch Ln', 'Elm St', 'Copperfield Blvd', 'Odell School Rd', 'Weddington Rd']
  const sale = i === 3 ? 148250.75 : 7400 + ((i * 1873) % 21000)
  const noCosts = i === 4
  const loss = i === 1 || i === 6
  const cost = noCosts ? 0 : loss ? Math.round(sale * 1.08) : Math.round(sale * (0.52 + (i % 5) * 0.04))
  const fee = i % 7 === 2 ? 640 : 0
  const commission = i === 5 || noCosts ? null : Math.round(sale * 0.08)
  const before = noCosts ? null : Math.round((sale - cost - fee) * 100) / 100
  const after = before == null || commission == null ? null : Math.round((before - commission) * 100) / 100
  const paid = i % 3 === 0
  return {
    id: `m${i}`, jobNumber: `26-0${String(145 - i).padStart(3, '0')}`,
    customerName: i === 2 ? 'Prestige Custom Homebuilders of the Carolinas, LLC · Lot 114, The Enclave at Weddington Chase Phase 3' : `${names[i % names.length]}${i >= names.length ? ` ${Math.floor(i / names.length) + 1}` : ''}`,
    address: `${100 + i * 17} ${streets[i % streets.length]}, ${i % 2 ? 'Concord' : 'Kannapolis'} NC`,
    saleDate: `2026-${String(10 - Math.floor(i / 15)).padStart(2, '0')}-${String(28 - (i % 15)).padStart(2, '0')}`,
    saleAmount: sale, financeCost: fee, commissionBase: sale, materials: Math.round(cost * 0.6), labor: cost - Math.round(cost * 0.6), misc: 0, totalExpenses: cost,
    commission, commissionNote: commission == null ? null : paid ? 'paid' : 'estimate', profitBeforeCommission: before, grossProfit: after, grossPercent: after == null ? null : (after / sale) * 100,
    costState: noCosts ? ('no_costs' as const) : paid ? ('finished' as const) : ('running' as const), notCollected: 0, notes: null,
    status: paid ? 'Reconciled & Closed' : i % 3 === 1 ? 'Deposit Received' : 'Sold', unreviewed: i === 0, stage: paid ? 'Done' : 'In progress', payment: paid ? 'Paid in full' : i % 3 === 1 ? 'Partially paid' : 'Unpaid',
    jobStatus: paid ? 'collected' : 'in_progress', callCenter: false,
  }
})

export const HARNESS_APPOINTMENTS = {
  canReassign: true,
  users: [{ id: 'u1', full_name: 'Sam Closer', role: 'sales_rep' }, { id: 'u2', full_name: 'Nathan Hall', role: 'admin' }],
  appointments: [
    { id: 'a1', lead_id: 'l1', opportunity_id: 'o1', scheduled_for: '2099-01-10T15:00:00Z', duration_minutes: 60, address_text: '1423 Maple Ridge Dr, Concord NC', notes: null, status: 'scheduled', closer_user_id: 'u1', canvasser_user_id: 'u2', leads: { homeowner_name: 'Ashley Gaines', phone: '(704) 555-0142' }, closer: { id: 'u1', full_name: 'Sam Closer' }, setter: { id: 'u2', full_name: 'Jordan Setter' }, feedback: null },
    { id: 'a2', lead_id: 'l2', opportunity_id: null, scheduled_for: '2026-10-01T15:00:00Z', duration_minutes: 45, address_text: '88 Oak Ave, Kannapolis NC', notes: null, status: 'scheduled', closer_user_id: 'u1', canvasser_user_id: null, leads: { homeowner_name: 'Bill Cox', phone: null }, closer: { id: 'u1', full_name: 'Sam Closer' }, setter: null, feedback: null },
    { id: 'a3', lead_id: 'l3', opportunity_id: 'o3', scheduled_for: '2026-09-20T15:00:00Z', duration_minutes: 60, address_text: '9 Birch Ln', notes: null, status: 'completed', closer_user_id: 'u1', canvasser_user_id: null, leads: { homeowner_name: 'Dana Whitfield', phone: null }, closer: { id: 'u1', full_name: 'Sam Closer' }, setter: null, feedback: { outcome: 'sale', notes: 'Moving forward', setter_feedback: null, completed_at: '2026-09-20T17:00:00Z' } },
  ],
}

/** The ticker counts + the company's week for the appointments page (the week holds Bill Cox, Oct 1; Dana Whitfield is last week). */
export const HARNESS_APPOINTMENT_STATS = {
  stats: { thisWeek: 1, lastWeek: 1, done: 0, donePrev: 1, lost: 0, lostPrev: 0, needsFeedback: 1, needsFeedbackCapped: false },
  windows: HARNESS_WEEK,
}

// Pipeline tickers (GET /api/pipeline/stats): leads and deals numbers, plus the ids behind a deals tile.
export const HARNESS_PIPELINE_STATS = {
  leads: { stats: { new_week: 14, new_prev: 9, not_contacted: 31, appt_week: 5, appt_prev: 6, deal_week: 3, deal_prev: 3 } },
  deals: { stats: { quotes_week: 6, quotes_prev: 4, waiting: 12, won_week: 2, won_prev: 1, lost_week: 1, lost_prev: 2 } },
  tile: { ids: ['o1'] },
}

// Operations Dashboard (components/ops/OpsDashboardView): long names and addresses on purpose, urgent + on-hold callouts.
export const HARNESS_OPS_DASHBOARD = {
  today: new Date('2026-10-26T14:00:00Z'),
  canJobBoard: true,
  canFixPayPlans: true,
  needsYou: HARNESS_NEEDS_YOU,
  needsYouAudience: 'owner' as const,
  pipelineStats: { sold: 7, materials: 4, scheduled: 9, in_progress: 3, complete: 12 },
  totalActive: 35,
  urgentJobs: 2,
  onHoldJobs: 1,
  todaysJobsList: [
    { id: 'j1', job_number: '26-0042', status: 'in_progress', priority: 'urgent', address_text: '4400 Very Long Boulevard Name Suite 200, Mooresville NC 28117', scheduled_time_start: '07:30', assigned_crew: { id: 'c1', name: 'Hernandez Roofing Crew A', color: '#2d6a4f' }, assigned_sub: null, customer: { name: 'Bartholomew Featherstonehaugh-Smythe', phone: '7049038092' } },
    { id: 'j2', job_number: '26-0043', status: 'scheduled', priority: 'normal', address_text: '12 Elm Street, Concord NC 28025', scheduled_time_start: null, assigned_crew: null, assigned_sub: { id: 's1', company_name: 'Sparky Gutters and Exteriors LLC' }, customer: { name: 'Ashley Gaines', phone: null } },
  ],
  upcomingJobsList: [
    { id: 'j3', job_number: '26-0044', status: 'scheduled', scheduled_date: '2026-10-28', address_text: '88 Oak Lane Extension Road, Kannapolis NC 28081', assigned_crew: { id: 'c2', name: 'Crew B', color: '#9d4edd' }, assigned_sub: null },
  ],
  crews: [{ id: 'c1', name: 'Hernandez Roofing Crew A', color: '#2d6a4f', crew_type: 'roofing' }, { id: 'c2', name: 'Crew B', color: '#9d4edd', crew_type: 'gutters' }],
  materialsNeeded: [{ id: 'j2', job_number: '26-0043', address_text: '12 Elm Street, Concord NC 28025', materials_status: 'not_ordered', materials_eta: null }],
  recentNotes: [{ id: 'n1', created_at: '2026-10-25T15:00:00Z', note: 'Customer asked for the crew to park on the street, not the driveway. Please confirm the dumpster drop for Tuesday morning.', production_job: { id: 'j1', job_number: '26-0042' }, user: { full_name: 'Nathan Hall' } }],
}


// Ops → Schedule (InstallScheduleClient): long names on purpose. Dated around SCHEDULE_TEST_DAY below.
const dayISO = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
/** The standard trades list as the server sends it (lib/org-trades.ts tradeOptions). */
export const HARNESS_ORG_TRADES = [
  { slug: 'roofing', label: 'Roofing', active: true },
  { slug: 'gutters', label: 'Gutters', active: true },
  { slug: 'siding', label: 'Siding', active: true },
  { slug: 'windows', label: 'Windows', active: true },
  { slug: 'other', label: 'Other', active: true },
]

/** Settings → Job setup → Trades (GET /api/admin/job-setup/trades). A long custom name and an inactive trade test wrapping. */
export const JOB_SETUP_TRADES = {
  editable: true,
  trades: [
    { slug: 'roofing', label: 'Roofing', sort: 10, active: true, matchKeywords: null },
    { slug: 'gutters', label: 'Gutters', sort: 20, active: true, matchKeywords: ['gutter', 'downspout'] },
    { slug: 'siding', label: 'Siding', sort: 30, active: true, matchKeywords: ['siding'] },
    { slug: 'windows', label: 'Windows', sort: 40, active: false, matchKeywords: ['\\bwindows?\\b'] },
    { slug: 'solar_panel_removal_reinstall', label: 'Solar panel removal & reinstall', sort: 50, active: true, matchKeywords: null },
    { slug: 'other', label: 'Other', sort: 60, active: true, matchKeywords: null },
  ],
}

/**
 * The day the Schedule screens' phone tests run on, a Tuesday (the harness takes it as `?today=`). With the real day the cards
 * landed outside the shown week on a Sunday, and on the day a test books on some other days.
 */
export const SCHEDULE_TEST_DAY = '2026-11-10'
export const HARNESS_INSTALL_SCHEDULE = {
  orgTrades: HARNESS_ORG_TRADES,
  subs: [
    { id: 's1', company_name: 'Hernandez Roofing and Exteriors LLC', services: ['roofing'], scheduling_email: 'crew@hernandez.test', phone: '7045550142' },
    { id: 's2', company_name: 'Sparky Gutters', services: ['gutters'], scheduling_email: null, phone: null },
  ],
  scheduled: [
    { id: 'w1', job_id: 'j1', job_number: '26-0042', trade: 'roofing', customer_name: 'Bartholomew Featherstonehaugh-Smythe', address_text: '4400 Very Long Boulevard Name Suite 200, Mooresville NC 28117', scheduled_date: SCHEDULE_TEST_DAY, scheduled_time_start: null, install_days: 1, assigned_sub_id: 's1', status: 'scheduled', job_status: 'scheduled', total_squares: 28.5, access_notes: 'Gate code 4421. Dog in the back yard.' },
    { id: 'w2', job_id: 'j2', job_number: '26-0043', trade: 'gutters', customer_name: 'Ashley Gaines', address_text: '12 Elm Street, Concord NC 28025', scheduled_date: '2026-11-11', scheduled_time_start: '07:30', install_days: 2, assigned_sub_id: 's2', status: 'scheduled', job_status: 'scheduled', total_squares: null },
  ],
  unscheduled: [
    { id: 'w3', job_id: 'j3', job_number: '26-0044', trade: 'roofing', customer_name: 'Bill Cox', address_text: '88 Oak Lane Extension Road, Kannapolis NC 28081', job_status: 'sold', total_squares: 31, sold_at: '2026-11-07' },
  ],
}

// Referral Partners list.
export const HARNESS_PARTNERS = {
  partners: [
    { id: 'rp1', org_id: 'org-1', type_id: 't1', other_type_text: null, name: 'Concord Realty Group of the Carolinas', phone: '7049038092', email: 'hello@concordrealty.test', company: 'Concord Realty Group', notes: null, assigned_user_id: 'u1', status: 'assigned', assigned_at: '2026-09-01T12:00:00Z', last_touched_at: '2026-10-10T12:00:00Z', created_by: 'u1', created_at: '2026-09-01T12:00:00Z', type: { id: 't1', name: 'Realtor', inactivity_days: 60 }, assignee: { id: 'u1', full_name: 'Nathan Hall' }, days_until_open: 3, is_mine: true, similar: false },
    { id: 'rp2', org_id: 'org-1', type_id: 't2', other_type_text: null, name: 'Mooresville Insurance Adjusters', phone: null, email: null, company: null, notes: null, assigned_user_id: null, status: 'open', assigned_at: null, last_touched_at: '2026-08-01T12:00:00Z', created_by: 'u1', created_at: '2026-08-01T12:00:00Z', type: { id: 't2', name: 'Adjuster', inactivity_days: 45 }, assignee: null, days_until_open: null, is_mine: false, similar: false },
  ],
}


// Inside Sales queue (app/inside-sales/page.tsx).
const iso = (offsetHours: number) => new Date(Date.now() + offsetHours * 3600_000).toISOString()
const insideItem = (id: string, name: string, phone: string | null, kind: 'didnt_sit' | 'handoff' | 'knockback' | 'storm') => ({
  id, customerName: name, customerPhone: phone, address_text: '4400 Very Long Boulevard Name Suite 200, Mooresville NC 28117',
  inspection_notes: 'Customer wants gutters quoted too.', follow_up_at: iso(-5), created_at: iso(-72), followUpKind: kind, followUpOutcomeLabel: 'Did not sit',
  knockback_reason: null, closerName: 'Sam Closer', assignedToName: null, callableNow: true, eligibleAtIso: null,
  story: 'Inspection was set for Tuesday but the homeowner was not home when the closer arrived.', objective: 'Get them rebooked',
  handoffContext: null, attemptCount: 2, lastAttemptAt: iso(-30), lastAttemptSummary: 'Left voicemail and sent a text about the insurance paperwork, will try again after the adjuster has been out on Friday', daysInQueue: 3, overdueDays: 1, priorityTier: 1,
  activities: [], adjusterMeetingSync: null,
})
export const HARNESS_INSIDE_SALES = {
  canView: true, canSelfAssign: true,
  counts: { total: 3, readyToCall: 3, didntSit: 2, handoff: 1, knockback: 0, storm: 0, dueNow: 3, neverAttempted: 0, overdue: 1 },
  items: [
    insideItem('o1', 'Bartholomew Featherstonehaugh-Smythe', '7049038092', 'didnt_sit'),
    insideItem('o2', 'Ashley Gaines', '(704) 707-6274', 'handoff'),
    insideItem('o3', 'Bill Cox', null, 'didnt_sit'),
  ],
}


// Incentives (app/sisu/IncentivesClient.tsx).
export const HARNESS_INCENTIVES = {
  profile: { id: 'u1', org_id: 'org-1', full_name: 'Bartholomew Featherstonehaugh-Smythe', role: 'sales_rep', email: 'b@example.test' },
  liveMetrics: { inspectionsSet: 6, doorsKnocked: 212, closedSales: 2, closedSalesMonth: 5 },
  goal: { id: 'g1', weekly_doors_target: 300, weekly_inspections_target: 8, weekly_sales_target: 3, weekly_revenue_target: 50000, effective_from: '2026-10-01', effective_to: null },
  activeSpiffs: [
    { id: 'h1', name: 'Fall Storm Sprint — Most Inspections Set This Week', description: 'Set the most inspections Monday to Friday.', trigger_metric: 'inspections_set', threshold: 10, reward_type: 'cash', reward_amount: 250, reward_note: null, eligible_roles: ['sales_rep'], starts_at: '2026-10-19T04:00:00Z', ends_at: '2026-10-31T04:00:00Z', status: 'active', currentValue: 6, qualified: false },
  ],
  earnedBadges: [],
  isSetterLike: false,
  photo: { url: null },
  approvedBonuses: [{ id: 'b1', bonus_type: 'spiff', amount: 250, source_id: null, status: 'approved', scheduled_pay_date: '2026-10-30' }],
  metricsAsOf: new Date().toISOString(),
}
// The trophy case: earned (one counted by the app, one handed out with a note) and one still up for grabs.
const sisuBadge = (id: string, name: string, over: Record<string, unknown>) => ({ id, org_id: 'org-1', name, description: null, icon_key: 'star', color_hex: '#B45309', criteria_type: 'first_closed_sale', criteria_value: null, is_active: true, sort_order: 1, image_url: null, earned: false, awarded_at: null, note: null, by_hand: false, ...over })
export const HARNESS_MY_BADGES = [
  sisuBadge('b1', 'First sale', { earned: true, awarded_at: '2026-12-01T02:30:00+00:00' }),
  sisuBadge('b3', 'Front porch favorite', { criteria_type: 'top_leaderboard', earned: true, awarded_at: '2026-12-10T15:00:00+00:00', by_hand: true, note: 'Three neighbors called about you.' }),
  sisuBadge('b2', 'Door machine', { criteria_type: 'doors_knocked_milestone', criteria_value: 300, icon_key: 'target' }),
]
/** A person's photo (made up): the phone spec answers these addresses with a picture. */
export const HARNESS_FACE = (id: string) => `/api/sisu/people/${id}/photo?v=1`
/**
 * GET /api/sisu/people/:id, made up: a person's page with `badges` badges. `me` = your own page (compared with the person
 * ahead, badges still to get listed). `wins` final contests on the winner badge; `lane: false` = not on any board.
 */
export function harnessPerson(opts: { id?: string; name?: string; badges?: number; me?: boolean; photo?: boolean; wins?: number; onBoard?: boolean } = {}) {
  const { id = 'u2', name = 'Dana Kim', badges = 12, me = false, photo = true, wins = 3, onBoard = true } = opts
  const KINDS = [['Contest winner', 'trophy', 'spiff_winner', null], ['Star week', 'star', 'top_leaderboard', null], ['Sprint', 'lightning', 'doors_knocked_milestone', 300], ['Closer', 'medal', 'first_closed_sale', null], ['On fire', 'fire', 'streak_weekly_inspections', 4], ['Top gun', 'crown', 'inspections_set_milestone', 10], ['10 sales', 'diamond', 'closed_sales_milestone', 10], ['Rocket', 'rocket', 'streak_weekly_sales', 3]] as const
  const day = (i: number) => new Date(Date.UTC(2026, 11, 28 - i, 18)).toISOString()
  const list = Array.from({ length: badges }, (_, i) => {
    const [label, icon_key, criteria_type, criteria_value] = KINDS[i % KINDS.length]
    return { id: `ub${i}`, badge_id: `b${i}`, awarded_at: day(i), by_hand: criteria_type === 'top_leaderboard', note: criteria_type === 'top_leaderboard' && me ? 'Three neighbors called about you.' : null, incentive_badges: { name: i < KINDS.length ? label : `${label} ${Math.floor(i / KINDS.length) + 1}`, description: null, icon_key, color_hex: '#B45309', image_url: null, criteria_type, criteria_value } }
  })
  const def = (bid: string, label: string, icon_key: string, criteria_type: string, criteria_value: number | null, progress: unknown) => ({ id: bid, name: label, description: null, icon_key, color_hex: '#B45309', image_url: null, criteria_type, criteria_value, progress })
  const next = def('n1', '15 Sales', 'diamond', 'closed_sales_milestone', 15, { have: 12, need: 15, noun: 'sale', when: 'this month' })
  const rival = me ? { id: 'u4', name: 'Luis Moreno', value: 8, photo: HARNESS_FACE('u4') } : { id, name, value: 12, photo: photo ? HARNESS_FACE(id) : null }
  const period = (place: number | null, value: number) => ({ place, value, matchup: onBoard ? { you: 7, them: { ...rival, photo: photo ? rival.photo : null } } : null })
  return {
    person: { id, name, photo_url: photo ? HARNESS_FACE(id) : null, isMe: me },
    viewerPhoto: photo ? HARNESS_FACE('u1') : null,
    metric: onBoard ? 'sales' : null,
    periods: onBoard ? { day: period(1, 2), week: period(3, 5), month: period(2, 12) } : null,
    badges: list,
    wins: list.length ? Array.from({ length: wins }, (_, i) => ({ name: ['Spring Sign-Up', 'Winter Push', 'Fall Finish'][i % 3], endsAt: day(i * 30) })) : [],
    next: onBoard ? next : null,
    locked: me ? [next, def('n2', 'Door machine', 'target', 'doors_knocked_milestone', 300, { have: 212, need: 300, noun: 'door', when: 'this week' }), def('n3', 'Comeback', 'shield', 'close_rate_threshold', 40, null)] : [],
  }
}
/** `/api/sisu/leaderboard?metric=points`: everyone on one board, a tie, long names, somebody at 0, some with a photo. */
export const HARNESS_POINTS_BOARD = (() => {
  const row = (user_id: string, full_name: string, role: string, points: number, rank: number, previous_rank: number, photo = false) => ({ user_id, full_name, role, primary_metric: points, points, doors_knocked: 0, rank, previous_rank, rank_change: previous_rank - rank, badge_count: rank === 1 ? 4 : 0, photo_url: photo ? HARNESS_FACE(user_id) : null })
  const all = [row('u9', 'Jordan Hernandez', 'setter', 1240, 1, 2, true), row('u1', 'Bartholomew Featherstonehaugh-Smythe', 'sales_rep', 985, 2, 1, true), row('u8', 'Sam Setter', 'setter', 985, 2, 3), row('u7', 'Priya Raman', 'sales_rep', 310, 4, 4, true), row('u6', 'Owen Pratt', 'canvasser', 0, 5, 5)]
  return { setters: all.filter((r) => r.role !== 'sales_rep'), closers: all.filter((r) => r.role === 'sales_rep'), all, metric: 'points', scope: 'national', movementWindow: 'today', asOf: new Date().toISOString() }
})()
export const HARNESS_LEADERBOARD = {
  setters: [
    { user_id: 'u9', full_name: 'Jordan Setter-Longname Hernandez', role: 'setter', primary_metric: 14, doors_knocked: 480, rank: 1, badge_count: 2 },
    { user_id: 'u8', full_name: 'Sam Setter', role: 'setter', primary_metric: 9, doors_knocked: 301, rank: 2 },
  ],
  closers: [{ user_id: 'u1', full_name: 'Bartholomew Featherstonehaugh-Smythe', role: 'sales_rep', primary_metric: 2, doors_knocked: 0, rank: 1 }],
  asOf: new Date().toISOString(),
}


// Projects list (components/projects/ProjectsView). Made-up rows: every status, long names, two trades, a passed date, no crew, no price, no recorded change.
const projectTrade = { roofing: { slug: 'roofing', label: 'Roofing' }, gutters: { slug: 'gutters', label: 'Gutters' }, soft: { slug: 'soft_wash', label: 'Soft wash / pressure washing' }, land: { slug: 'tractor_land_work', label: 'Tractor / land work' } }
type ProjectFixture = Record<string, unknown> & { bucket: string }
const projectRow = (id: string, customer: string, over: ProjectFixture) => ({ id, customer, address: '12 Elm Street, Concord NC 28025', closer: 'Nathan Hall', days: null, stuck: false, sitting: null, trades: [projectTrade.roofing], next: null, thisWeek: false, valueCents: null, owedCents: null, ...over })
const HARNESS_PROJECT_ROWS = [
  projectRow('p1', 'Bartholomew Featherstonehaugh-Smythe', { address: '4400 Very Long Boulevard Name Suite 200, Mooresville NC 28117', closer: 'Sam Closer-Longname Hernandez', bucket: 'active', status: 'in_progress', days: 3, trades: [projectTrade.roofing, projectTrade.gutters], next: { date: '2026-12-29', crew: 'Queen City Seamless Gutters LLC', started: true, passed: false }, valueCents: 12840000, owedCents: 6420050 }),
  projectRow('p2', 'Ashley Gaines', { bucket: 'done', status: 'collected', trades: [projectTrade.gutters], valueCents: 318000, owedCents: 0 }),
  projectRow('p3', 'Lot Fourteen Homes', { address: '9 Oak Ridge', bucket: 'active', status: 'on_hold', days: 21, stuck: true, sitting: 21, trades: [projectTrade.soft, projectTrade.land], valueCents: 940000, owedCents: 940000 }),
  projectRow('p4', 'Cancelled Carl', { address: null, closer: null, bucket: 'cancelled', status: 'cancelled', trades: [], valueCents: 1100000 }),
  projectRow('p5', 'Dana Whitfield', { bucket: 'active', status: 'sold', days: 12, stuck: true, sitting: 12, valueCents: 1632500, owedCents: 1469250 }),
  projectRow('p6', 'Marcus Okafor', { address: '88 Church Street N, Kannapolis, NC 28081', bucket: 'active', status: 'materials', days: 2, next: { date: '2027-01-08', crew: null, started: false, passed: false }, valueCents: 2210000, owedCents: 1105000 }),
  projectRow('p7', 'Priya Raman', { bucket: 'active', status: 'scheduled', days: 9, stuck: true, sitting: 9, next: { date: '2026-12-22', crew: 'Ace Roofing', started: false, passed: true }, valueCents: 1475000, owedCents: 737500 }),
  projectRow('p8', 'Grace Lin', { bucket: 'done', status: 'complete', days: 16, stuck: true, sitting: 16, valueCents: 1980000, owedCents: 412000 }),
  // Its status was never recorded: no number, and it is not stuck by the board's rule.
  projectRow('p9', 'Noor Haddad', { bucket: 'active', status: 'in_progress', valueCents: 760000, owedCents: 380000 }),
  projectRow('p10', 'Teresa Lindqvist', { bucket: 'active', status: 'scheduled', days: 1, next: { date: '2026-12-31', crew: 'Ace Roofing', started: false, passed: false }, thisWeek: true, valueCents: 1210000, owedCents: 605000 }),
  ...Array.from({ length: 28 }, (_, i) => projectRow(`m${i}`, ['Owen Pratt', 'Lena Brooks', 'Hugo Marsh', 'Tess Nolan', 'Ivan Cole', 'Rosa Vega', 'Neil Frost'][i % 7] + ` ${i + 1}`, {
    address: `${100 + i} Harbor View Drive, Huntersville NC 28078`, bucket: 'active', status: i % 3 ? 'scheduled' : 'sold', days: i % 4 === 3 ? null : i % 6, closer: i % 2 ? 'Nathan Hall' : 'Riley Setter',
    next: i % 3 ? { date: `2027-01-${String(4 + (i % 20)).padStart(2, '0')}`, crew: 'Ace Roofing', started: false, passed: false } : null, valueCents: 900000 + i * 41000, owedCents: 450000 + i * 20500 })),
]
export const HARNESS_PROJECTS = {
  rows: HARNESS_PROJECT_ROWS,
  trades: Object.values(projectTrade),
  projectsError: null,
  userId: 'u1',
  showWork: true,
  showOwed: true,
  showTotals: true,
}
/** The same list as other people get it (`?who=`): what they may not see is not on the row at all. */
export function harnessProjects(who?: string) {
  if (who === 'empty') return { ...HARNESS_PROJECTS, rows: [] }
  if (who === 'closer') return { ...HARNESS_PROJECTS, showOwed: false, showTotals: false, rows: HARNESS_PROJECT_ROWS.slice(0, 10).map(({ owedCents: _owed, ...r }) => ({ ...r, closer: 'Riley Setter' })) }
  if (who === 'ops') return { ...HARNESS_PROJECTS, showTotals: false }
  if (who === 'failed') return { ...HARNESS_PROJECTS, projectsError: 'What is owed could not be loaded. Reload to try again.', rows: HARNESS_PROJECT_ROWS.map((r) => ({ ...r, owedCents: null })) }
  return HARNESS_PROJECTS
}

/** Shaped like prod job 26-0037: roofing crew date already past with photos missing, gutters later, materials marked received but no supplier orders on file, balance owed. */
export const HARNESS_JOB_0037 = {
  ...HARNESS_JOB,
  // What JobView sends for a roofing job (loadJobRoofWork).
  roof_work: true,
  id: 'job-0037', job_number: '26-0037', status: 'scheduled', sale_amount: 16325, collected_cents: 163250,
  materials_status: 'received', materials_ordered_at: '2026-10-08T12:00:00Z', scheduled_date: '2026-10-20', completed_at: null, started_at: null,
  sold_scope: null, installation_agreement: { pdf_url: 'https://example.test/agreement.pdf', status: 'completed', agreement_type: 'installation' },
  roof_report: { id: 'rr1', pdf_generated_at: '2026-10-02T12:00:00Z' },
}
export const HARNESS_TRADES_0037 = {
  orgTrades: HARNESS_ORG_TRADES,
  trades: [
    { id: 't1', work_order_number: 'WO-0101', trade: 'roofing', trade_source: 'auto', status: 'scheduled', scheduled_date: '2026-10-20', scheduled_time_start: null, install_days: 1, completed_at: null,
      sub: { id: 's1', company_name: 'Sparky Roofing LLC', phone: '7045550101', has_scheduling_email: true }, calendar_sync_error: null, has_calendar_event: true,
      missing_photo_tags: ['left', 'right'], photo_count: 2, crew_link_url: 'https://example.test/crew/abc' },
    { id: 't2', work_order_number: 'WO-0102', trade: 'gutters', trade_source: 'auto', status: 'scheduled', scheduled_date: '2026-10-27', scheduled_time_start: null, install_days: 0.5, completed_at: null,
      sub: { id: 's2', company_name: 'Rain Gutters Co', phone: '7045550102', has_scheduling_email: false }, calendar_sync_error: null, has_calendar_event: false,
      missing_photo_tags: ['front', 'back', 'left', 'right'], photo_count: 0, crew_link_url: null },
  ],
}
export const HARNESS_PAYMENTS_0037 = { payments: [{ id: 'pay1', job_id: 'job-0037', paid_at: '2026-10-02', amount_cents: 163250, payment_type: 'deposit', method: 'check', payer: 'homeowner', note: null, created_at: '2026-10-02T12:00:00Z', created_by: 'u1', funding_status: 'cleared' }], collected_cents: 163250, collected_dollars: 1632.5, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 1469250, remaining_dollars: 14692.5, payment_count: 1, paid_in_full: false, paid_by_payments: false }
export const SUPPLIER_VIEW_0037 = { jobNumber: '26-0037', jobCancelled: false, canSend: true, rollup: { parts: [], covered: 0, total: 0, allCovered: false, summary: '' }, blockers: [], warnings: [], cards: [], nonPo: [], unassigned: [], trades: [], lines: [], suppliers: [], defaultDeliveryDate: null, defaultDeliveryAddress: null }

/** The harness viewer (board "My jobs"). */
export const HARNESS_VIEWER_ID = 'u-harness'
export const HARNESS_OWNER_CANDIDATES = { candidates: [{ id: 'u-harness', name: 'Dana Example' }, { id: 'u-steve', name: 'Steve Potts' }] }

/** Job catch-up (lib/job-catch-up.ts) as the server sends it: one moving, one stuck, one with the next crew date. */
const catchUp = (over: Record<string, unknown>) => ({
  jobId: 'job-1', threadHref: '/c/c1/d/o1/notes', stage: 'In Progress', nextStep: 'Roofing crew on site', owner: 'Steve', ownerKind: 'assigned', ownerUserId: 'u-steve',
  lastUpdate: { at: '2026-11-05T14:00:00Z', what: 'Roofing crew scheduled for Nov 5', who: 'Sparky Roofing LLC', kind: 'event' }, ageDays: 1, idleWorkingDays: 1, ageLabel: '1d',
  stuck: false, reasons: [] as string[], line: 'Steve · Roofing crew on site · 1d',
  lastContact: { at: '2026-11-03T15:30:00Z', what: 'Call: Customer asked if the crew can park on the street and start after 8am', who: 'Andrew Waltz', kind: 'contact' }, contactIsNote: false,
  recent: [
    { at: '2026-11-05T14:00:00Z', what: 'Roofing crew scheduled for Nov 5', who: 'Sparky Roofing LLC', kind: 'event' },
    { at: '2026-11-04T19:12:00Z', what: 'Permit office says it clears Monday; dumpster drop confirmed for the morning of install.', who: 'Steve Potts', kind: 'note' },
    { at: '2026-11-03T15:30:00Z', what: 'Call: Customer asked if the crew can park on the street and start after 8am', who: 'Andrew Waltz', kind: 'contact' },
  ],
  done: false,
  ...over,
})
export const HARNESS_CATCH_UP_STUCK = catchUp({
  jobId: 'job-2', stage: 'Sold', nextStep: 'Order materials', owner: 'No owner', ownerKind: 'unassigned', ownerUserId: null, ageDays: 9, idleWorkingDays: 7, ageLabel: '9d', stuck: true,
  reasons: ["Crew starts 2026-11-08 and materials aren't marked ordered.", 'Nothing has moved in 7 working days.'], line: 'No owner · Order materials · 9d',
  lastContact: { at: '2026-10-28T14:00:00Z', what: 'Waiting to hear back from the HOA about the shingle color before we order.', who: 'Steve Potts', kind: 'note' }, contactIsNote: true,
})
export const HARNESS_CATCH_UP_JOBS = HARNESS_OPS_JOBS.map((j, i) =>
  i === 0
    ? { ...j, catch_up: catchUp({}) }
    : i === 1
      ? { ...j, catch_up: HARNESS_CATCH_UP_STUCK }
      : i === 3
        ? { ...j, catch_up: catchUp({ jobId: 'job-4', stage: 'Scheduled', nextStep: 'Roofing crew Nov 12', ageLabel: 'today', ageDays: 0, idleWorkingDays: 0, owner: 'Dana', ownerKind: 'assigned', ownerUserId: HARNESS_VIEWER_ID, line: 'Dana · Roofing crew Nov 12 · today' }) }
        : j
)

/** Customer checkups list (components/checkups/CheckupList.tsx). */
export const HARNESS_CHECKUPS = [
  {
    id: 'ck-1', production_job_id: 'job-1', customer_id: 'cust-1', opportunity_id: 'opp-1', month_offset: 6, kind: 'inspection', due_on: '2026-09-09',
    status: 'due', booked_for: null, result: null, notes: null, attempts: 2, last_attempt_at: '2026-11-02T15:00:00Z', assigned_user_id: 'u1', done_at: null,
    label: '6-month inspection', jobNumber: '26-0003', address: '1840 Featherstonehaugh Crossing Ln NW, Concord NC 28025', installedOn: '2026-03-09',
    customerName: 'Bartholomew Featherstonehaugh-Montgomery', phone: '7045550142', email: 'bart.featherstonehaugh@example.com', assigneeName: 'Nathan Hall',
  },
  {
    id: 'ck-2', production_job_id: 'job-2', customer_id: 'cust-2', opportunity_id: 'opp-2', month_offset: 24, kind: 'touch', due_on: '2026-11-01',
    status: 'due', booked_for: null, result: null, notes: null, attempts: 0, last_attempt_at: null, assigned_user_id: 'u1', done_at: null,
    label: '2-year check-in call', jobNumber: '24-0110', address: '22 Oak St, Concord NC 28025', installedOn: '2024-11-01',
    customerName: 'Pat Customer', phone: '7045550100', email: null, assigneeName: 'Nathan Hall',
  },
  {
    id: 'ck-3', production_job_id: 'job-3', customer_id: 'cust-3', opportunity_id: 'opp-3', month_offset: 12, kind: 'inspection', due_on: '2026-11-20',
    status: 'booked', booked_for: '2026-12-09', booked_start: '09:00:00', booked_end: '11:00:00', booked_user_id: 'u1', calendar_event_id: null, calendar_error: 'The calendar did not accept the event',
    result: null, notes: null, attempts: 0, last_attempt_at: null, assigned_user_id: 'u1', done_at: null,
    label: '12-month inspection', jobNumber: '25-0044', address: '9 Maple Ct, Kannapolis NC 28081', installedOn: '2025-11-20',
    customerName: 'Lee Marlow', phone: '7045550111', email: null, assigneeName: 'Nathan Hall', bookedUserName: 'Nathan Hall', onCalendar: false,
  },
]

export const HARNESS_CHECKUP_TZ_LABEL = 'Eastern Time'

/** Who can do a checkup visit (the booking sheet's person list). */
export const HARNESS_CHECKUP_PEOPLE = [
  { id: 'u1', name: 'Nathan Hall' },
  { id: 'u2', name: 'Ida Inspector-Featherstonehaugh' },
]

/** Properties + custom fields harness (lawn / landscape company with a commercial account). */
export const HARNESS_CUSTOM_FIELDS = {
  ready: true,
  definitions: [
    { id: 'cf-gate', entity: 'customer', label: 'Billing contact', field_type: 'text', options: [], required: false, sort: 10, active: true, visible_to_field: false },
    { id: 'cf-terms', entity: 'customer', label: 'Payment terms', field_type: 'dropdown', options: ['Due on receipt', 'Net 15', 'Net 30'], required: true, sort: 20, active: true, visible_to_field: false },
    { id: 'pf-day', entity: 'property', label: 'Mowing day', field_type: 'dropdown', options: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], required: false, sort: 10, active: true, visible_to_field: true },
    { id: 'pf-acres', entity: 'property', label: 'Acres', field_type: 'number', options: [], required: false, sort: 20, active: true, visible_to_field: false },
    { id: 'pf-old', entity: 'property', label: 'Old irrigation note', field_type: 'text', options: [], required: false, sort: 30, active: false, visible_to_field: false },
    { id: 'jf-crew', entity: 'job', label: 'Crew size', field_type: 'number', options: [], required: false, sort: 10, active: true, visible_to_field: false },
  ],
}

export const HARNESS_PROPERTIES = [
  {
    id: 'prop-1', customer_id: 'cust-1', label: 'Main office', address_line1: '2410 Crawfordville Hwy', address_line2: null, city: 'Crawfordville', state: 'FL', zip: '32327',
    address_text: '2410 Crawfordville Hwy, Crawfordville, FL 32327', lat: 30.1763, lng: -84.3752, notes: 'Front beds get mulch every spring.',
    access_notes: 'Gate code 4421. Dog in the back yard on weekdays — use the side gate.', active: true, source: 'manual',
    custom_fields: { 'pf-day': 'Tuesday', 'pf-acres': 1.5 }, created_at: '2026-11-01T12:00:00Z', updated_at: '2026-11-01T12:00:00Z',
  },
  {
    id: 'prop-2', customer_id: 'cust-1', label: 'Rental on Oak', address_line1: null, address_line2: null, city: null, state: null, zip: null,
    address_text: '88 Oak Ridge Rd, Wakulla Springs, FL 32327', lat: null, lng: null, notes: null, access_notes: null, active: true, source: 'backfill',
    custom_fields: {}, created_at: '2026-11-01T12:00:00Z', updated_at: '2026-11-01T12:00:00Z',
  },
  {
    id: 'prop-3', customer_id: 'cust-1', label: null, address_line1: '5 Old Shell Rd', address_line2: null, city: 'Medart', state: 'FL', zip: '32327',
    address_text: '5 Old Shell Rd, Medart, FL 32327', lat: null, lng: null, notes: null, access_notes: null, active: false, source: 'manual',
    custom_fields: { 'pf-old': 'Drip line by the mailbox' }, created_at: '2026-11-01T12:00:00Z', updated_at: '2026-11-01T12:00:00Z',
  },
]

export const HARNESS_CUSTOMER_DOCUMENTS = [
  { id: 'doc-1', title: 'Annual maintenance agreement 2027', filename: 'agreement.pdf', category: 'contract', property_id: 'prop-1', created_at: '2026-11-02T15:00:00Z' },
  { id: 'doc-2', title: 'Certificate of insurance', filename: 'coi.pdf', category: 'insurance', property_id: null, created_at: '2026-10-20T15:00:00Z' },
]

/** Service plans (a lawn company + a roof & gutter care plan with a follow-on inspection), from plan templates. */
const GYR = [
  { key: 'green', label: 'Green — looks good', tone: 'good' },
  { key: 'yellow', label: 'Yellow — watch / minor repair', tone: 'watch' },
  { key: 'red', label: 'Red — needs repair', tone: 'bad' },
]
const LAWN_SEASONS = [
  { from: '03-01', to: '03-31', frequency: 'every_2_weeks' },
  { from: '04-01', to: '10-31', frequency: 'weekly' },
  { from: '11-01', to: '11-30', frequency: 'every_2_weeks' },
  { from: '12-01', to: '02-29', frequency: 'monthly' },
]
const LAWN_PRICING = { fields: [{ key: 'lawn_sqft', label: 'Lawn size (sq ft)' }], tiers: [{ key: 'standard', label: 'Standard yard', price: 45, billingBasis: 'per_visit', conditions: [{ field: 'lawn_sqft', op: 'lte', value: 15000 }] }], allowCustom: true }
const CARE_PRICING = { fields: [{ key: 'stories', label: 'Stories' }, { key: 'pitch', label: 'Roof pitch (/12)' }], tiers: [{ key: 'standard', label: 'Standard home', price: 39, billingBasis: 'per_month', conditions: [{ field: 'stories', op: 'lte', value: 3 }, { field: 'pitch', op: 'lte', value: 10 }] }], allowCustom: true }
const CARE_STEPS = [{ key: 'inspection', label: 'Roof inspection', daysAfter: 2, assignTo: 'person', userId: 'u-insp', subId: null, results: GYR }]

export const HARNESS_PLAN_TEMPLATES = {
  ready: true,
  canEdit: true,
  templates: [
    { id: 'tpl-1', org_id: 'org-1', name: 'Lawn maintenance', trade: 'lawn', description: null, seasons: LAWN_SEASONS, billing_basis: 'per_visit', taxable: false, pricing: LAWN_PRICING, steps: [], active: true, version: 3, updated_at: '2026-11-01T12:00:00Z' },
    { id: 'tpl-2', org_id: 'org-1', name: 'Roof & gutter care', trade: 'gutters', description: null, seasons: [{ from: '04-01', to: '04-30', frequency: 'monthly' }], billing_basis: 'per_month', taxable: true, pricing: CARE_PRICING, steps: CARE_STEPS, active: true, version: 1, updated_at: '2026-11-01T12:00:00Z' },
  ],
  starters: [],
  trades: [{ slug: 'lawn', label: 'Lawn care' }, { slug: 'gutters', label: 'Gutters' }],
  crews: [{ id: 'sub-1', name: 'Green Team' }, { id: 'sub-2', name: 'Blue Team' }],
  people: [{ id: 'u-insp', name: 'Dana Inspector' }],
}

export const HARNESS_TEMPLATE_DETAIL = {
  template: HARNESS_PLAN_TEMPLATES.templates[0],
  plans: 12,
  behind: 4,
  history: [{ id: 'h1', action: 'updated', at: '2026-11-01T12:00:00Z', by: 'Owner', lines: ['Price rules: Standard yard $40 → Standard yard $45'] }],
}

const plan = (over: Record<string, unknown>) => ({
  org_id: 'org-1', customer_id: 'cust-1', description: null, taxable: false, pricing_inputs: {}, end_date: null, paused_until: null, route_position: null,
  created_by: 'u1', created_at: '2026-03-01T12:00:00Z', updated_at: '2026-03-01T12:00:00Z', priceHidden: false, template_version: 1, ...over,
})

export const HARNESS_SERVICE_PLANS = {
  ready: true,
  canEdit: true,
  emergencyReady: true,
  prices: true,
  properties: [{ id: 'prop-1', name: 'Main office · 2410 Crawfordville Hwy' }, { id: 'prop-2', name: 'Rental on Oak · 88 Oak Ridge Rd' }],
  trades: HARNESS_PLAN_TEMPLATES.trades,
  crews: HARNESS_PLAN_TEMPLATES.crews,
  machines: [{ id: 'm1', name: 'Zero-turn mower' }, { id: 'm2', name: 'Backpack blower' }],
  people: HARNESS_PLAN_TEMPLATES.people,
  templates: HARNESS_PLAN_TEMPLATES.templates,
  plans: [
    plan({ id: 'plan-1', property_id: 'prop-1', template_id: 'tpl-1', trade: 'lawn', name: 'Weekly mowing & edging', price: 55, billing_basis: 'per_visit', pricing: LAWN_PRICING, tier_key: null, steps: [], status: 'active', start_date: '2026-03-03', preferred_weekday: 2, default_sub_id: 'sub-1', route_position: 4, seasons: LAWN_SEASONS }),
    plan({ id: 'plan-2', property_id: 'prop-2', template_id: 'tpl-2', trade: 'gutters', name: 'Roof & gutter care', price: 39, billing_basis: 'per_month', taxable: true, pricing: CARE_PRICING, pricing_inputs: { stories: 2, pitch: 6 }, tier_key: 'standard', steps: CARE_STEPS, status: 'paused', start_date: '2026-04-01', paused_until: '2026-12-01', preferred_weekday: 3, default_sub_id: 'sub-2', seasons: [{ from: '04-01', to: '04-30', frequency: 'monthly' }, { from: '10-01', to: '11-30', frequency: 'monthly' }] }),
  ],
}

const visit = (over: Record<string, unknown>) => ({
  id: 'v', workOrderNumber: 'WO-00100', planId: 'plan-1', planName: 'Weekly mowing & edging', status: 'scheduled', scheduledDate: '2026-11-10', plannedDate: '2026-11-10', moved: false,
  trade: 'lawn', customerId: 'cust-1', customerName: 'Gulf Coast Property Group', propertyId: 'prop-1', address: '2410 Crawfordville Hwy, Crawfordville, FL 32327', lat: 30.17, lng: -84.37,
  accessNotes: 'Gate code 4421. Dog in back yard.', subId: 'sub-1', subName: 'Green Team', routePosition: 4, step: 'service', stepLabel: null, result: null, resultOptions: [], userId: null, userName: null,
  skipReason: null, notes: null, completedAt: null, photoCount: 0, updatedAt: '2026-11-09T12:00:00Z', ...over,
})

export const HARNESS_VISITS = {
  today: '2026-11-10',
  from: '2026-11-10',
  to: '2026-11-16',
  canEdit: true,
  emergencyReady: true,
  crews: [{ id: 'sub-1', name: 'Green Team', hasPhoneLink: true, phone: '(850) 555-0101' }, { id: 'sub-2', name: 'Blue Team', hasPhoneLink: false, phone: null }],
  visits: [
    // A same-day emergency with an arrival window (Service trades, 2026-12-22).
    visit({ id: 'v1', arriveStart: '08:00', arriveEnd: '10:00', emergency: true }),
    visit({ id: 'v2', planName: 'Biweekly mowing', address: '88 Oak Ridge Rd, Crawfordville, FL 32327', routePosition: 5, status: 'completed', photoCount: 3, accessNotes: null }),
    visit({ id: 'v3', planName: 'Hedges', status: 'skipped', skipReason: 'rain', routePosition: null, accessNotes: null }),
    visit({ id: 'v4', planName: 'Roof & gutter care', step: 'inspection', stepLabel: 'Roof inspection', resultOptions: GYR, subId: null, subName: null, userId: 'u-insp', userName: 'Dana Inspector', scheduledDate: '2026-11-12', plannedDate: '2026-11-10', routePosition: null }),
    visit({ id: 'v5', scheduledDate: '2026-11-13', plannedDate: '2026-11-11', moved: true }),
  ],
}

export const HARNESS_CREW_DAY = [
  { id: 'v1', planName: 'Weekly mowing & edging', address: '2410 Crawfordville Hwy, Crawfordville, FL 32327', lat: 30.17, lng: -84.37, accessNotes: 'Gate code 4421. Dog in back yard.', status: 'scheduled', skipReason: null, photoCount: 0, routePosition: 1, resultOptions: [], arrive: '8:00 AM – 10:00 AM', emergency: true },
  { id: 'v2', planName: 'Biweekly mowing', address: '88 Oak Ridge Rd, Crawfordville, FL 32327', lat: null, lng: null, accessNotes: null, status: 'completed', skipReason: null, photoCount: 2, routePosition: 2, resultOptions: [] },
  { id: 'v3', planName: 'Clean-up check — Hedges', address: '5 Old Shell Rd, Medart, FL 32327', lat: null, lng: null, accessNotes: null, status: 'scheduled', skipReason: null, photoCount: 0, routePosition: null, resultOptions: [{ key: 'pass', label: 'Passed', tone: 'good' }, { key: 'fail', label: 'Needs a return trip', tone: 'bad' }] },
].map((v) => ({ officeNotes: null, checklist: [], money: null, ...v })) // the v2 fields every real visit carries

/** A grading project stop on a clocking crew's day (lib/crew-day-projects.ts): job work order, not a service visit. */
export const HARNESS_CREW_DAY_PROJECTS = [
  { id: 'wo-grade-1', jobId: 'job-grade-1', jobNumber: '26-0141', tradeLabel: 'Grading', address: '412 Pasture Ln, Crawfordville, FL 32327', lat: 30.18, lng: -84.4, status: 'scheduled', photoLinkPath: '/crew/harness-grading-token-aaaaaaaa', dayNumber: 2, dayCount: 2, lot: 'Lot 14 · Oak Ridge', scheduledDate: '2026-11-09', before: [{ trade: 'tractor', label: 'Tractor work', done: true, date: '2026-11-12' }, { trade: 'sod', label: 'Sod', done: false, date: null }] },
]

/** A builder's lot stop with the lot pieces (pallets, extra items, required after photos): keyed by job id / stop id like the real page. */
export const HARNESS_CREW_LOT = {
  pallets: { 'job-grade-1': { sold: 10, used: null, note: null } },
  lotItems: { 'job-grade-1': { catalog: [
    { id: 'it1', name: 'Pine straw bale, long-lasting premium blend for beds', unit: 'bale', options: [] },
    { id: 'it2', name: 'Sod pallet', unit: 'pallet', options: [{ key: 's', label: 'Small' }, { key: 'l', label: 'Large' }] },
    { id: 'it3', name: 'Topsoil', unit: 'yard', options: [] },
  ], mine: [{ id: 'l1', description: 'Mulch, dark brown', unit: 'yard', qty: 2, note: 'Corner lot needed more', canChange: true }] } },
  afterTags: { 'wo-grade-1': ['final_front', 'final_back'] },
}

/** The office's run sheet for a lot stop as a crew sees it: notes + scope counts, no prices. */
export const HARNESS_CREW_RUN_SHEETS = {
  'job-grade-1': {
    headsUp: [{ label: 'Septic', body: 'Septic line is 1 ft under grade at the back corner. Hand dig there.' }, { label: null, body: 'Park on the street, not the driveway.' }],
    scopeText: null,
    scope: [{ name: 'Small plant package', count: '1 ea' }, { name: 'Pine straw', count: '24 bales' }, { name: 'Sod pallet', count: '10 pallets' }],
  },
}

/** The crew day flow (2026-12-19): three lots today — Lots 14 and 15 next to each other in Oak Ridge (side by side), Lot 3 in Pine Hill. */
const flowLot = (n: number, lot: string, development: string, address: string) => ({ id: `wo-lot-${n}`, jobId: `job-lot-${n}`, jobNumber: `26-02${n}`, tradeLabel: 'Sod', address, lat: 35.4 + n / 1000, lng: -80.58, status: 'scheduled', photoLinkPath: `/crew/harness-lot-token-${n}aaaaaaaaaaaa`, dayNumber: null, dayCount: null, lot, scheduledDate: '2026-11-10', before: [], position: n, development })
export const HARNESS_CREW_FLOW_PROJECTS = [
  flowLot(1, 'Lot 14 · Oak Ridge', 'oak ridge', '114 Oak Ridge Dr, Concord, NC 28027'),
  flowLot(2, 'Lot 15 · Oak Ridge', 'oak ridge', '116 Oak Ridge Dr, Concord, NC 28027'),
  flowLot(3, 'Lot 3 · Pine Hill', 'pine hill', '3 Pine Hill Ct, Concord, NC 28027'),
]
export const HARNESS_CREW_FLOW = {
  pallets: { 'job-lot-1': { sold: 10, used: null, note: null }, 'job-lot-2': { sold: 8, used: null, note: null }, 'job-lot-3': { sold: 12, used: null, note: null } },
  afterTags: { 'wo-lot-1': ['final_front', 'final_back', 'final_left', 'final_right'], 'wo-lot-2': [], 'wo-lot-3': [] },
  runSheets: {
    'job-lot-1': { headsUp: [{ label: 'Septic', body: 'Septic line 1 ft under grade at the back corner. Hand dig there.' }, { label: 'Irrigation', body: 'Heads along the front walk — flag before you cut.' }], scopeText: null, scope: [{ name: 'Sod pallet - Zoysia', count: '10 pallets', qty: 10, unit: 'pallet' }, { name: 'Pine straw', count: '12 bales', qty: 12, unit: 'bale' }] },
    'job-lot-2': { headsUp: [{ label: 'Ditch', body: 'Open ditch on the left side. Keep the trailer off it.' }], scopeText: null, scope: [{ name: 'Sod pallet - Zoysia', count: '8 pallets', qty: 8, unit: 'pallet' }] },
    'job-lot-3': { headsUp: [], scopeText: null, scope: [{ name: 'Sod pallet - Bermuda', count: '12 pallets', qty: 12, unit: 'pallet' }, { name: 'Small plant package', count: '1', qty: 1, unit: 'each' }] },
  },
}
/** Crew day with the v2 pieces: office notes, a checklist (one unchecked) and money owed (card payment ready). */
export const HARNESS_CREW_DAY_MONEY = [
  { ...HARNESS_CREW_DAY[0], officeNotes: 'Customer wants the side beds done first.', checklist: [{ label: 'Mow', done: true }, { label: 'Edge', done: true }, { label: 'Blow off drive', done: false }], money: { dueCents: 7000, pendingCents: 0, canPayOnline: true } },
  { ...HARNESS_CREW_DAY[1], officeNotes: null, checklist: [{ label: 'Mow', done: true }], money: null },
]

/** Ready to bill (components/billing/ReadyToBill.tsx): October done, November waiting, one unpriced visit. */
const billUnit = (key: string, kind: 'visit' | 'month', customerId: string, propertyId: string, planName: string, month: string, date: string, cents: number, taxable: boolean, visits: string[]) => ({
  key, kind, customerId, propertyId, planId: `plan-${planName}`, planName, month, date, amountCents: cents, taxable, visits: visits.map((d, i) => ({ visitId: `${key}-${i}`, date: d })),
})
export const HARNESS_READY_TO_BILL = {
  today: '2026-11-11',
  currentMonth: '2026-11',
  lookbackDays: 120,
  maxPerRequest: 25,
  units: [
    billUnit('v:a1', 'visit', 'c1', 'p1', 'Weekly mowing', '2026-10', '2026-10-06', 4500, false, ['2026-10-06']),
    billUnit('v:a2', 'visit', 'c1', 'p1', 'Weekly mowing', '2026-10', '2026-10-13', 4500, false, ['2026-10-13']),
    billUnit('m:care:2026-10', 'month', 'c1', 'p1', 'Gutter care', '2026-10', '2026-10-01', 10000, true, ['2026-10-20']),
    billUnit('v:b1', 'visit', 'c2', 'p2', 'Weekly mowing', '2026-10', '2026-10-07', 4000, false, ['2026-10-07']),
    billUnit('v:a3', 'visit', 'c1', 'p1', 'Weekly mowing', '2026-11', '2026-11-03', 4500, false, ['2026-11-03']),
  ],
  notBillable: [{ visitId: 'z1', customerId: 'c2', planName: 'Shrub trim', date: '2026-10-09', reason: 'no_price' }],
  customers: { c1: { name: 'Pat Lee', email: 'pat@example.com', exempt: false }, c2: { name: 'Sam Ortiz', email: null, exempt: false } },
  addresses: { p1: '14 Oak Hollow Rd, Crawfordville', p2: '2 Elm St, Crawfordville' },
  salesTax: { enabled: true, rates: [{ id: 'fl', name: 'Florida', percent: 6, active: true }, { id: 'wak', name: 'Wakulla', percent: 1, active: true }], defaultRateIds: ['fl', 'wak'] },
}

export const HARNESS_CUSTOMER_INVOICES = {
  ready: true,
  customerEmail: 'pat@example.com',
  invoices: [
    { id: 'inv-1', job_id: null, customer_id: 'c1', invoice_number: 'INV-26-00012', invoice_kind: 'service', status: 'sent', issued_at: '2026-11-01', due_at: '2026-11-01', sent_at: '2026-11-01T14:00:00Z', sent_to_email: 'pat@example.com', subtotal_cents: 19000, tax_cents: 700, total_cents: 19700, applied_cents: 0, balance_cents: 19700, created_at: '2026-11-01T14:00:00Z' },
    { id: 'inv-2', job_id: null, customer_id: 'c1', invoice_number: 'INV-26-00004', invoice_kind: 'service', status: 'paid', issued_at: '2026-10-01', due_at: '2026-10-01', sent_at: '2026-10-01T14:00:00Z', sent_to_email: 'pat@example.com', subtotal_cents: 18000, tax_cents: 0, total_cents: 18000, applied_cents: 18000, balance_cents: 0, created_at: '2026-10-01T14:00:00Z' },
    { id: 'inv-3', job_id: null, customer_id: 'c1', invoice_number: 'INV-26-00015', invoice_kind: 'service', status: 'draft', issued_at: null, due_at: null, sent_at: null, sent_to_email: null, subtotal_cents: 4500, tax_cents: 0, total_cents: 4500, applied_cents: 0, balance_cents: 4500, created_at: '2026-11-10T14:00:00Z' },
  ],
}

/** Billing → All invoices (GET /api/invoices): job and service invoices, every status, owed and late computed server side. */
export const HARNESS_ALL_INVOICES = {
  today: '2026-11-11',
  capped: false,
  canExport: true,
  rows: [
    { id: 'inv-1', invoiceNumber: 'INV-26-00012', customerId: 'c1', customerName: 'Pat Lee', jobId: null, jobNumber: null, status: 'sent', createdAt: '2026-11-01T14:00:00Z', createdDay: '2026-11-01', issuedAt: '2026-11-01', dueAt: '2026-11-01', totalCents: 19700, paidCents: 0, balanceCents: 19700, daysOverdue: 10 },
    { id: 'inv-2', invoiceNumber: 'INV-26-00004', customerId: 'c1', customerName: 'Pat Lee', jobId: null, jobNumber: null, status: 'paid', createdAt: '2026-10-01T14:00:00Z', issuedAt: '2026-10-01', dueAt: '2026-10-31', totalCents: 18000, paidCents: 18000, balanceCents: 0, daysOverdue: 0 },
    { id: 'inv-3', invoiceNumber: 'INV-26-00015', customerId: 'c2', customerName: 'Sam Ortiz', jobId: null, jobNumber: null, status: 'draft', createdAt: '2026-11-10T14:00:00Z', issuedAt: null, dueAt: null, totalCents: 4500, paidCents: 0, balanceCents: 0, daysOverdue: 0 },
    { id: 'inv-4', invoiceNumber: 'INV-26-00016', customerId: 'c3', customerName: 'Hollis Property Management LLC', jobId: 'j1', jobNumber: '26-0030', status: 'sent', createdAt: '2026-11-05T14:00:00Z', issuedAt: '2026-11-05', dueAt: '2026-12-05', totalCents: 1632500, paidCents: 816250, balanceCents: 816250, daysOverdue: 0 },
  ],
}

/** The New invoice sheet (GET /api/customers/[id]/invoices/new): this customer's price book, properties, tax on. */
export const HARNESS_NEW_INVOICE_OFFER = {
  salesTaxOn: true,
  properties: [{ id: 'p1', address: '14 Oak Hollow Rd, Crawfordville' }, { id: 'p2', address: '2 Elm St, Crawfordville' }],
  items: [
    { id: 'mow', name: 'Standard yard mowing', unit: 'visit', unitPriceCents: 4000, taxable: true, options: [{ key: 's', label: 'Small lot', priceCents: 3000 }, { key: 'l', label: 'Large lot', priceCents: 6000 }], breaks: [], smallOrder: null },
    { id: 'edge', name: 'Edging', unit: 'each', unitPriceCents: 1550, taxable: false, options: [], breaks: [], smallOrder: null },
  ],
}

// ---- Time clock (lib/time-tracking-db.ts ClockState / TimeWeek shapes) ----
const CLOCK_PEOPLE = [
  { userId: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'Marcus Lead', isLead: true, open: null, onBreak: false, travelling: false, shift: null, shiftLate: false },
  { userId: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'Dee Crew', isLead: false, open: null, onBreak: false, travelling: false, shift: null, shiftLate: false },
  { userId: 'aaaaaaaa-0000-4000-8000-000000000003', name: 'Tony Crew', isLead: false, open: null, onBreak: false, travelling: false, shift: null, shiftLate: false },
]
export const HARNESS_CLOCK_STATE = {
  ready: true,
  people: CLOCK_PEOPLE,
  equipment: [],
  equipmentChoices: [{ id: 'cccccccc-0000-4000-8000-000000000001', name: 'Compact tractor' }],
  finishQuestions: [{ entryId: 'bbbbbbbb-0000-4000-8000-000000000001', userId: CLOCK_PEOPLE[1].userId, name: 'Dee Crew', day: '2026-11-09', startedAt: '2026-11-09T12:00:00.000Z', stoppedAt: '2026-11-09T17:30:00.000Z' }],
  captureLocation: false,
  timeZone: 'UTC',
}
export const HARNESS_CLOCK_STATE_IN = {
  ...HARNESS_CLOCK_STATE,
  finishQuestions: [],
  people: CLOCK_PEOPLE.map((p, i) => ({ ...p, open: { entryId: `bbbbbbbb-0000-4000-8000-00000000001${i}`, workOrderId: 'v1', jobId: null, startedAt: '2026-11-10T12:02:00.000Z' } })),
  equipment: [{ entryId: 'bbbbbbbb-0000-4000-8000-000000000020', name: 'Compact tractor', workOrderId: 'v1', startedAt: '2026-11-10T13:00:00.000Z' }],
}
// The day clock running for the whole crew since 6:02 (one person not started yet), and one running late.
export const HARNESS_CLOCK_STATE_DAY = {
  ...HARNESS_CLOCK_STATE,
  finishQuestions: [],
  people: CLOCK_PEOPLE.map((p, i) => (i === 2 ? p : { ...p, shift: { entryId: `bbbbbbbb-0000-4000-8000-00000000003${i}`, startedAt: '2026-11-10T11:02:00.000Z' } })),
}
export const HARNESS_CLOCK_STATE_DAY_LATE = {
  ...HARNESS_CLOCK_STATE_DAY,
  people: HARNESS_CLOCK_STATE_DAY.people.map((p) => (p.shift ? { ...p, shiftLate: true } : p)),
}
/** A plain crew member: their lead started the day, they get a status and no buttons. */
export const HARNESS_CLOCK_STATE_MEMBER = {
  ...HARNESS_CLOCK_STATE_DAY,
  people: [{ ...HARNESS_CLOCK_STATE_DAY.people[1], readOnly: true, shift: { entryId: 'bbbbbbbb-0000-4000-8000-000000000039', startedAt: '2026-11-10T11:42:00.000Z', startedBy: 'Marcus Lead' } }],
}
export const HARNESS_JOB_CLOCK_SELF = {
  ...HARNESS_CLOCK_STATE,
  finishQuestions: [],
  equipmentChoices: [],
  people: [{ userId: 'aaaaaaaa-0000-4000-8000-000000000009', name: 'Pat Office', isLead: false, open: null, onBreak: false, travelling: false, shift: null, shiftLate: false }],
}
/** The day running, nobody at a stop yet. */
export const HARNESS_CLOCK_STATE_FLOW = {
  ...HARNESS_CLOCK_STATE,
  finishQuestions: [],
  dayFirst: true,
  people: CLOCK_PEOPLE.map((p, i) => ({ ...p, shift: { entryId: `bbbbbbbb-0000-4000-8000-00000000005${i}`, startedAt: '2026-11-10T12:02:00.000Z' }, paidTodaySeconds: 7200 })),
}
/** Clocked in on Lots 14 + 15 side by side (one shared entry). */
export const HARNESS_CLOCK_STATE_FLOW_IN = {
  ...HARNESS_CLOCK_STATE_FLOW,
  people: HARNESS_CLOCK_STATE_FLOW.people.map((p, i) => ({ ...p, open: { entryId: `bbbbbbbb-0000-4000-8000-00000000006${i}`, workOrderId: 'wo-lot-1', jobId: 'job-lot-1', startedAt: '2026-11-10T13:12:00.000Z', workOrderIds: ['wo-lot-1', 'wo-lot-2'] } })),
}

export const HARNESS_TIME_WEEK = {
  ready: true,
  dayFirst: true,
  weekStart: '2026-11-05',
  weekEnd: '2026-11-11',
  cutoffAt: '2026-11-12T04:59:59.999Z',
  editable: true,
  timeZone: 'UTC',
  staff: CLOCK_PEOPLE.map((p) => ({ userId: p.userId, name: p.name })),
  equipment: [{ id: 'eq1', kind: 'equipment', startedAt: '2026-11-10T13:00:00.000Z', endedAt: '2026-11-10T15:30:00.000Z', where: 'Grading — 5 Old Shell Rd', workOrderId: 'v3', jobId: null, source: 'lead_tap', endSource: 'lead_tap', needsReview: false, reviewNote: null, tappedBy: 'Marcus Lead', equipment: 'Compact tractor' }],
  people: [
    {
      userId: CLOCK_PEOPLE[1].userId,
      name: 'Dee Crew',
      paidSeconds: 31 * 3600 + 20 * 60,
      travelSeconds: 50 * 60,
      breakSeconds: 2 * 3600,
      regularHours: 31.333333,
      overtimeHours: 0,
      payrollHours: 31.33,
      typedHours: 30,
      warnings: [{ code: 'needs_review', day: '2026-11-09', text: 'Forgot to clock out — stopped at the last tap. Ask what time they finished.' }],
      days: [{ day: '2026-11-10', startedAt: '2026-11-10T11:30:00.000Z', endedAt: '2026-11-10T20:45:00.000Z', daySeconds: 8 * 3600 + 45 * 60, breakSeconds: 30 * 60, jobs: [{ label: 'Job 26-0141', seconds: 8 * 3600 + 13 * 60 }], shopSeconds: 32 * 60 }],
      entries: [
        { id: 'bbbbbbbb-0000-4000-8000-000000000001', kind: 'work', startedAt: '2026-11-09T12:00:00.000Z', endedAt: '2026-11-09T17:30:00.000Z', where: 'Weekly mowing — 2410 Crawfordville Hwy', workOrderId: 'v1', jobId: null, source: 'lead_tap', endSource: 'auto_closed', needsReview: true, reviewNote: 'Forgot to clock out — stopped at the last tap. Ask what time they finished.', tappedBy: 'Marcus Lead', equipment: null },
        { id: 'bbbbbbbb-0000-4000-8000-000000000002', kind: 'work', startedAt: '2026-11-10T12:02:00.000Z', endedAt: '2026-11-10T20:15:00.000Z', where: 'Job 26-0141', workOrderId: null, jobId: 'dddddddd-0000-4000-8000-000000000001', source: 'lead_tap', endSource: 'lead_tap', needsReview: false, reviewNote: null, tappedBy: 'Marcus Lead', equipment: null },
      ],
    },
    {
      userId: CLOCK_PEOPLE[0].userId,
      name: 'Marcus Lead',
      paidSeconds: 44 * 3600,
      travelSeconds: 0,
      breakSeconds: 0,
      regularHours: 40,
      overtimeHours: 4,
      payrollHours: null,
      typedHours: null,
      warnings: [{ code: 'no_break', day: '2026-11-10', text: '9 h with no break' }, { code: 'overtime', day: null, text: 'Overtime: 4 h' }],
      days: [],
      entries: [{ id: 'bbbbbbbb-0000-4000-8000-000000000003', kind: 'work', startedAt: '2026-11-10T11:00:00.000Z', endedAt: '2026-11-10T20:00:00.000Z', where: 'Job 26-0141', workOrderId: null, jobId: 'dddddddd-0000-4000-8000-000000000001', source: 'self_tap', endSource: 'self_tap', needsReview: false, reviewNote: null, tappedBy: 'Marcus Lead', equipment: null }],
    },
  ],
}
export const HARNESS_CREW_SETUP = {
  roster: { subId: 's1', name: 'Green Team', tracksTime: true, members: [{ userId: CLOCK_PEOPLE[0].userId, name: 'Marcus Lead', isLead: true }, { userId: CLOCK_PEOPLE[1].userId, name: 'Dee Crew', isLead: false }] },
  people: CLOCK_PEOPLE.map((p) => ({ userId: p.userId, name: p.name })),
}

// Move from Jobber (components/jobber-import/MoveFromJobber.tsx): a draft import that has been checked.
const JOBBER_COUNTS = { create: 0, update: 0, link: 0, skip: 0 }
export const HARNESS_JOBBER_RUN = {
  id: '11111111-2222-3333-4444-555555555555',
  status: 'draft',
  mapping: {},
  options: { dateOrder: null, trade: 'lawn', skipArchived: false },
  checked_at: '2026-11-11T15:00:00Z',
  created_at: '2026-11-11T14:00:00Z',
  finished_at: null,
  summary: {
    files: [{ id: 'f1', name: 'clients-1.csv', kind: 'clients', rows: 412 }],
    dateOrder: { order: 'mdy', ambiguous: true, conflicting: false, chosen: false },
    counts: {
      custom_field: { ...JOBBER_COUNTS, create: 4 },
      price_item: { ...JOBBER_COUNTS, create: 18 },
      customer: { ...JOBBER_COUNTS, create: 396, link: 12 },
      property: { ...JOBBER_COUNTS, create: 431 },
      plan: { ...JOBBER_COUNTS, create: 211 },
      invoice: { ...JOBBER_COUNTS, create: 1290 },
      history: { ...JOBBER_COUNTS, create: 77 },
    },
    newFields: [{ entity: 'customer', label: 'Gate code' }, { entity: 'customer', label: 'Tags' }, { entity: 'customer', label: 'Lead source' }, { entity: 'property', label: 'Mowing height' }],
    invoices: { open: 41, openBalanceCents: 1284500, paid: 1236, draft: 9, void: 4 },
    plans: {
      total: 211,
      fromVisits: 9,
      ended: 13,
      bySource: { column: 198, visits: 9, words: 2, default: 2 },
      guessed: [
        { label: 'Job #41 · Spring cleanup', how: 'visits' },
        { label: 'Job #77 · Mowing', how: 'default' },
      ],
      crewMatched: 182,
      crewFromHistory: 8,
      crewUnmatched: [{ label: 'Job #12 · Mowing', names: ['Bob Smith'] }],
      priceBlank: 6,
      visitHistory: { jobs: 180, visits: 5210 },
    },
    fileTotals: { clients: 412, properties: 431, plans: 211, invoices: 1290, openInvoices: 41, openBalanceCents: 1284500 },
    autopay: 37,
    pilot: null,
    duplicates: [{ reason: 'Already in your customers (same phone) — linked, only blank details filled', names: ['Jane Smith', 'J. Smith'] }],
    problems: [
      { severity: 'error', file: 'invoices.csv', row: 88, message: 'No total — left out' },
      { severity: 'warning', file: 'recurring.csv', row: 4, message: 'How often was worked out from 31 visits in Jobber — check it.' },
    ],
    problemCount: { errors: 1, warnings: 1 },
    nothingToImport: false,
  },
}
export const HARNESS_JOBBER_STATE = {
  run: HARNESS_JOBBER_RUN,
  files: [
    { id: 'f1', name: 'clients-1.csv', kind: 'clients', headers: ['J-ID', 'Display Name', 'E-mails', 'Mowing height'], row_count: 412, first_row: ['101_201', 'Jane Smith', 'jane@example.com', '3 inch'] },
    { id: 'f2', name: 'Recurring_jobs_report_2026-11-11.csv', kind: 'recurring_jobs', headers: ['Job #', 'Job title'], row_count: 211, first_row: ['7', 'Weekly lawn maintenance'] },
  ],
  progress: { total: 2444, pending: 2444, done: 0, failed: 0, skipped: 0, undone: 0, kept: 0 },
  trades: [{ slug: 'lawn', label: 'Lawn care' }, { slug: 'pressure_washing', label: 'Pressure washing' }],
  needsALook: [],
  reviewPlans: [],
}
export const HARNESS_JOBBER_DONE = {
  ...HARNESS_JOBBER_STATE,
  run: { ...HARNESS_JOBBER_RUN, status: 'done', finished_at: '2026-11-11T15:10:00Z' },
  progress: { total: 2444, pending: 0, done: 2440, failed: 4, skipped: 0, undone: 0, kept: 0 },
  needsALook: [{ id: 'i1', kind: 'invoice', label: 'Invoice #1088', status: 'failed', problems: [], error: 'Its customer wasn’t brought over', undo_note: null }],
  reviewPlans: [
    { planId: 'p2', customerId: 'c2', name: 'HOA grounds', priceBlank: true, crewUnmatched: [], review: ['No price: Jobber billed it “Fixed price” — set the price and how it’s billed.', 'Tax is off — turn it on if this service is taxable.'] },
    { planId: 'p1', customerId: 'c1', name: 'Weekly lawn maintenance', priceBlank: false, crewUnmatched: [], crewGuessed: true, review: ['How often was worked out from 31 visits in Jobber — check it.', 'Tax is off — turn it on if this service is taxable.'] },
  ],
  reconciliation: {
    rows: [
      { key: 'clients', label: 'Clients', files: 412, imported: 408 },
      { key: 'properties', label: 'Properties', files: 431, imported: 431 },
      { key: 'plans', label: 'Recurring jobs → plans', files: 211, imported: 211 },
      { key: 'invoices', label: 'Invoices', files: 1290, imported: 1286 },
      { key: 'openInvoices', label: 'Open invoices', files: 41, imported: 41 },
      { key: 'owed', label: 'Total owed', files: 1284500, imported: 1284500, money: true },
    ],
    fromReports: 3,
    pilot: false,
    archivedLeftOut: 4,
  },
  autopay: {
    available: false,
    featureOn: false,
    customers: [
      { customerId: 'c1', name: 'Jane Smith', email: 'jane@example.com' },
      { customerId: 'c3', name: 'A very long customer name for a narrow phone screen LLC', email: null },
    ],
    total: 2,
  },
}
export const HARNESS_JOBBER_DONE_CARDS = {
  ...HARNESS_JOBBER_DONE,
  run: { ...HARNESS_JOBBER_DONE.run, options: { ...HARNESS_JOBBER_RUN.options, pilot: true } },
  reconciliation: { ...HARNESS_JOBBER_DONE.reconciliation, pilot: true },
  autopay: { ...HARNESS_JOBBER_DONE.autopay, available: true, featureOn: true },
}

// Move signed documents (components/signed-import/MoveSignedDocuments.tsx): files added and read, one matched, one to pick, one not finished.
export const HARNESS_SIGNED_RUN = { id: '66666666-2222-3333-4444-555555555555', status: 'draft', created_at: '2026-11-11T14:00:00Z' }
const signedMatch = (customerId: string | null, how: string | null, candidates: Array<{ id: string; name: string }>) => ({ customerId, how, candidates })
export const HARNESS_SIGNED_STATE = {
  run: HARNESS_SIGNED_RUN,
  indexFiles: [{ id: 'x1', name: 'envelopes-2026.csv', row_count: 212 }],
  progress: { total: 214, pending: 214, done: 0, failed: 0, skipped: 0, undone: 0, kept: 0 },
  provider: '',
  summary: null,
  review: {
    ready: true, unfinished: 0, unread: 0, duplicates: [{ name: 'Smith roof contract.pdf', title: 'Smith roof contract' }],
    groups: [
      { key: 'env:ENV-12345678', title: 'Jane Smith — Roof replacement agreement', fileNames: ['Jane Smith Roof replacement agreement.pdf', 'Certificate.pdf'], certificates: 1, completedOn: '2025-06-03', provider: 'docusign', notCompleted: false, match: signedMatch('c1', 'exact', [{ id: 'c1', name: 'Jane Smith' }]), pick: null, signers: ['Jane Smith'] },
      { key: 'env:ENV-22222222', title: 'Wakulla HOA — Repair agreement', fileNames: ['Wakulla HOA repair.pdf'], certificates: 0, completedOn: null, provider: null, notCompleted: false, match: signedMatch(null, null, []), pick: null, signers: [] },
      { key: 'env:ENV-33333333', title: 'J. Smith — Change order', fileNames: ['J Smith change order.pdf'], certificates: 0, completedOn: '2025-07-01', provider: 'docusign', notCompleted: false, match: signedMatch('c1', 'close', [{ id: 'c1', name: 'Jane Smith' }, { id: 'c3', name: 'John Smith' }]), pick: null, signers: [] },
      { key: 'env:ENV-44444444', title: 'Declined by signer', fileNames: ['declined.pdf'], certificates: 0, completedOn: null, provider: null, notCompleted: true, match: signedMatch(null, null, []), pick: null, signers: [] },
    ],
  },
}
export const HARNESS_SIGNED_HELD = {
  ready: true,
  customers: [{ id: 'c1', name: 'Jane Smith' }, { id: 'c2', name: 'Wakulla HOA' }],
  groups: [{ key: 'held:1', title: 'Pat Jones — Roof agreement', documentIds: ['d1'], fileNames: ['Pat Jones roof.pdf'], completedOn: '2025-02-10', source: 'docusign', signers: ['Pat Jones'], match: { customerId: null, how: null, candidates: [] } }],
}

// Hours to bill (components/billing/HoursToBill.tsx): a grading job with two clocked days + a running one, a per-hour plan visit
// with no clock time, and a billed day whose invoice was voided.
const HB_LABOR = { itemId: 'pb-labor', name: 'Grading labor', rateCents: 6500, taxable: false }
export const HARNESS_HOURS_TO_BILL = {
  today: '2026-11-06',
  lookbackDays: 45,
  timeZone: 'UTC',
  settings: { rounding: 'up15', minimumHours: 2, travel: 'trip_charge', tripChargeItemId: 'pb-trip', basis: 'person', equipmentFromOperator: true },
  customers: { c1: { name: 'Pat Lee', email: 'pat@example.com', exempt: false }, c2: { name: 'Sam Ortiz', email: null, exempt: false } },
  equipment: [HB_LABOR, { itemId: 'pb-tractor', name: 'Tractor', rateCents: 9500, taxable: true }, { itemId: 'pb-skid', name: 'Skid steer', rateCents: 11000, taxable: true }],
  trip: { itemId: 'pb-trip', name: 'Trip charge', rateCents: 3500, taxable: false },
  salesTax: { enabled: true, rates: [{ id: 'fl', name: 'Florida', percent: 7, active: true }], defaultRateIds: ['fl'] },
  maxDaysPerApproval: 31,
  targets: [
    {
      key: 'job:j1', kind: 'job', id: 'dddddddd-0000-4000-8000-000000000001', title: 'Job 26-0141', customerId: 'c1', customerName: 'Pat Lee', address: '12 Oak St, Crawfordville',
      labor: HB_LABOR, estimatedHours: 20, billedHours: 6.5, visitDate: null, visitBilled: false,
      days: [
        { date: '2026-11-06', status: 'open', clockedSeconds: 0, lines: [], needsReview: false, approval: null },
        { date: '2026-11-04', status: 'ready', clockedSeconds: 22020, needsReview: true, approval: null, lines: [
          { kind: 'labor', itemId: 'pb-labor', name: 'Grading labor', people: 1, split: 'each', hours: 6.25, rateCents: 6500, taxable: false, reasons: ['Clocked 6 h 7 min (1 person), each person rounded up to the next 15 min'] },
          { kind: 'trip', itemId: 'pb-trip', name: 'Trip charge', people: null, hours: 1, rateCents: 3500, taxable: false, reasons: ['Flat trip charge per visit'] },
        ] },
        { date: '2026-11-03', status: 'ready', clockedSeconds: 42240, needsReview: false, approval: null, lines: [
          { kind: 'labor', itemId: 'pb-labor', name: 'Grading labor', people: 2, split: null, hours: 12, rateCents: 6500, taxable: false, reasons: ['Clocked 11 h 44 min (2 people), each person rounded up to the next 15 min'] },
          { kind: 'equipment', itemId: 'pb-tractor', name: 'Tractor', people: null, hours: 5.75, rateCents: 9500, taxable: true, reasons: ["Operator's time 5 h 37 min (machine ran 8 h), rounded up to the next 15 min"] },
          { kind: 'trip', itemId: 'pb-trip', name: 'Trip charge', people: null, hours: 1, rateCents: 3500, taxable: false, reasons: ['Flat trip charge per visit'] },
        ] },
        { date: '2026-10-30', status: 'voided', clockedSeconds: 23400, needsReview: false, lines: [
          { kind: 'labor', itemId: 'pb-labor', name: 'Grading labor', people: 1, split: 'each', hours: 6.5, rateCents: 6500, taxable: false, reasons: [] },
        ], approval: { id: 'ap1', date: '2026-10-30', source: 'edited', editReason: 'Clock left on over lunch', billableHours: 6.5, invoiceId: 'inv1', invoiceNumber: 'INV-26-26-0141-001', invoiceStatus: 'void' } },
      ],
    },
    {
      key: 'visit:v1', kind: 'visit', id: 'dddddddd-0000-4000-8000-000000000002', title: 'Bush hogging', customerId: 'c2', customerName: 'Sam Ortiz', address: '4 Pine Rd',
      labor: { itemId: null, name: 'Bush hogging', rateCents: 7500, taxable: false }, estimatedHours: null, billedHours: 0, visitDate: '2026-11-05', visitBilled: false,
      days: [{ date: '2026-11-05', status: 'no_time', clockedSeconds: 0, lines: [], needsReview: false, approval: null }],
    },
  ],
}

export const HARNESS_JOB_HOURLY = {
  mode: 'fixed',
  estimatedHours: null,
  rateItemId: null,
  rateChoices: [
    { id: 'pb-labor', name: 'Grading labor', rateCents: 6500, isLabor: true },
    { id: 'pb-tractor', name: 'Tractor', rateCents: 9500, isLabor: false },
  ],
  fromQuote: { estimatedHours: 20, rateItemId: 'pb-labor', lines: [{ name: 'Grading labor', hours: 20 }, { name: 'Tractor', hours: 8 }] },
  billedHours: 0,
  canEdit: true,
  canBill: true,
}

export const HARNESS_HOURLY_SETTINGS = {
  settings: { rounding: 'up15', minimumHours: 2, travel: 'trip_charge', tripChargeItemId: 'pb-trip', basis: 'person', equipmentFromOperator: true },
  tripChoices: [{ id: 'pb-trip', name: 'Trip charge', rateCents: 3500 }],
}

// Purchase orders (components/ops/PurchaseOrdersCard.tsx)
export const PO_VENDORS = [
  { id: 'pv1', name: 'Gravel Guys Hauling', vendorType: 'sub', email: 'orders@gravelguys-hauling.example.test', phone: null, trades: ['hauling'], connectionType: 'email', lastUsedAt: '2026-11-01T12:00:00Z' },
  { id: 'pv2', name: 'Concord Lumber Supply', vendorType: 'supplier', email: 'orders@concord-lumber.example.test', phone: null, trades: [], connectionType: 'email', lastUsedAt: null },
]
const PO_LINE = { id: 'pl1', position: 0, description: 'Dumpster haul-off, 30 yd', quantity: 2, unit: 'ea', unitCostCents: 45000, costType: 'dump', costCode: null, pricebookItemId: null, receivedQuantity: 0 }
export const PO_LIST = {
  orders: [
    {
      id: 'po1', kind: 'general', vendorId: 'pv1', vendorName: 'Gravel Guys Hauling', vendorType: 'sub', poNumber: '26-0042-B', revision: 0, label: '26-0042-B', status: 'sent', title: null,
      date: '2026-11-20', dateKind: 'start', address: '12 Elm Street, Concord NC 28025', note: null, jobId: 'job-1', workOrderId: null, lines: [PO_LINE], totalCents: 90000, billedCents: 0, bills: [],
      firstSentAt: '2026-11-10T12:00:00Z', lastSentAt: '2026-11-10T12:00:00Z', lastSentTo: 'orders@gravelguys-hauling.example.test', acknowledgedAt: null, acknowledgedBy: null, receivedAt: null, changedSinceSent: false,
    },
  ],
  vendors: PO_VENDORS,
  canEdit: true, canBill: true, showMoney: true,
  target: { reference: '26-0042', address: '12 Elm Street, Concord NC 28025', scheduledDate: '2026-11-20', cancelled: false, jobId: 'job-1', workOrderId: null },
}
// A job with something sold that needs ordering and no purchase order yet: the "Order what was sold" banner.
export const PO_LIST_SOLD = {
  ...PO_LIST,
  orders: [],
  suggestedLines: [{ description: 'Sod, Bermuda (pallet)', quantity: 6, unit: 'pallet', unitCost: 0, pricebookItemId: 'pb-sod' }],
  target: { ...PO_LIST.target, jobId: 'job-sold' },
}
export const PO_PREVIEW = {
  preview: {
    vendorName: 'Concord Lumber Supply', kind: 'order', poLabel: '26-0042-C', to: 'orders@concord-lumber.example.test', cc: ['crm@green.example.test'], subject: 'Purchase order 26-0042-C',
    body: 'Hi Concord Lumber Supply,\n\nPlease see the attached purchase order 26-0042-C for job 26-0042.\n\nPlease confirm you have it: https://crm.example.test/po/abc', changes: [], totalCents: 12000, lineCount: 1,
    confirmMessage: null, blockers: [], previewToken: 'tok', sendButtonLabel: 'Send to Concord Lumber Supply', hasPdf: true,
  },
}
export const PO_DRAFT_SAVED = { ok: true, id: 'po2', created: true }

/* ---- Project tools (budget, selections, schedule, daily log) ---- */
export const HARNESS_BUDGET = {
  ready: true,
  canEdit: true,
  codes: [
    { code: 'materials', label: 'Materials', costType: 'material', active: true },
    { code: 'labor', label: 'Labor', costType: 'labor', active: true },
    { code: 'sub', label: 'Sub', costType: 'subcontractor', active: true },
    { code: 'permit', label: 'Permit', costType: 'permit', active: true },
    { code: 'dump', label: 'Dump', costType: 'other', active: true },
    { code: 'equipment', label: 'Equipment', costType: 'other', active: true },
    { code: 'other', label: 'Other', costType: 'other', active: true },
  ],
  view: {
    rows: [
      { code: 'materials', label: 'Materials', budget: 42000, actual: 31000, variance: 11000, state: 'under', active: true },
      { code: 'labor', label: 'Labor', budget: 18000, actual: 17100, variance: 900, state: 'near', active: true },
      { code: 'sub', label: 'Sub', budget: 30000, actual: 33500, variance: -3500, state: 'over', active: true },
      { code: 'permit', label: 'Permit', budget: null, actual: 850, variance: null, state: 'none', active: true },
    ],
    totalBudget: 90000,
    totalActual: 82450,
    totalVariance: 7550,
    state: 'near',
  },
  history: [{ id: 'h1', cost_code: 'sub', old_amount: 28000, new_amount: 30000, reason: 'Added the retaining wall', changed_at: '2026-11-09T15:00:00Z', changed_by_name: 'Nathan Hall' }],
}

export const HARNESS_SELECTIONS = {
  ready: true,
  canEdit: true,
  repName: 'Nathan Hall',
  selections: [
    { id: 's1', item: 'Kitchen faucet', allowance: 500, options: [{ id: 'o1', label: 'Brushed nickel', price: 450 }, { id: 'o2', label: 'Matte black', price: 750 }], chosen_option_id: null, chosen_label: null, chosen_price: null, difference: null, due_date: '2026-11-20', status: 'sent', state: 'waiting_customer', link: 'https://acme.example.test/s/abcdefghijklmnopqrstuvwx', change_order_number: null, change_order_url: null, chosen_by_name: null, chosen_source: null, needs_attention: false },
    { id: 's2', item: 'Master bath tile', allowance: 3200, options: [{ id: 'o3', label: 'Porcelain 12x24', price: 4100 }], chosen_option_id: 'o3', chosen_label: 'Porcelain 12x24', chosen_price: 4100, difference: 900, due_date: null, status: 'chosen', state: 'waiting_signature', link: null, change_order_number: 'CO-002', change_order_url: 'https://acme.example.test/change-orders/sign/tok', chosen_by_name: 'Pat Lee', chosen_source: 'customer', needs_attention: false },
    { id: 's3', item: 'Front door', allowance: 1800, options: [{ id: 'o4', label: 'Fiberglass', price: 1650 }], chosen_option_id: 'o4', chosen_label: 'Fiberglass', chosen_price: 1650, difference: -150, due_date: null, status: 'chosen', state: 'approved', link: null, change_order_number: null, change_order_url: null, chosen_by_name: 'Pat Lee', chosen_source: 'customer', needs_attention: false },
    { id: 's4', item: 'Interior paint', allowance: 2400, options: [{ id: 'o5', label: 'Sherwin-Williams', price: 2400 }], chosen_option_id: null, chosen_label: null, chosen_price: null, difference: null, due_date: '2026-11-01', status: 'draft', state: 'overdue', link: null, change_order_number: null, change_order_url: null, chosen_by_name: null, chosen_source: null, needs_attention: false },
    { id: 's5', item: 'Cabinet pulls', allowance: 300, options: [{ id: 'o6', label: 'Black iron', price: 540 }], chosen_option_id: 'o6', chosen_label: 'Black iron', chosen_price: 540, difference: 240, due_date: null, status: 'chosen', state: 'waiting_signature', link: null, change_order_number: 'CO-003', change_order_url: null, chosen_by_name: 'Pat Lee', chosen_source: 'customer', needs_attention: true },
  ],
}

const stage = (id: string, key: string, name: string, start: string, workdays: number, dependsOn: string[], extra: Record<string, unknown> = {}) => ({ id, key, name, trade: null, start, workdays, dependsOn, doneAt: null, end: start, tradeName: null, bookedDate: null, bookedStatus: null, ...extra })
export const HARNESS_SCHEDULE = {
  ready: true,
  canEdit: true,
  templates: [{ id: 'new_home', label: 'New home build', stageCount: 13 }],
  stages: [
    stage('g1', 'permits', 'Permits', '2026-11-02', 10, [], { doneAt: '2026-11-13T00:00:00Z' }),
    stage('g2', 'site_work', 'Site work', '2026-11-16', 5, ['permits'], { tradeName: 'Site work', bookedDate: '2026-11-16', bookedStatus: 'scheduled' }),
    stage('g3', 'foundation', 'Foundation', '2026-11-23', 7, ['site_work'], { tradeName: 'Foundation' }),
    stage('g4', 'framing', 'Framing', '2026-12-02', 15, ['foundation']),
  ],
}
export const HARNESS_SCHEDULE_EMPTY = { ...HARNESS_SCHEDULE, stages: [] }

export const HARNESS_DAILY_LOGS = {
  ready: true,
  logs: [
    { id: 'd1', log_date: '2026-11-10', note: 'Framing crew finished the second-floor deck. Rain stopped work at 2.', weather: 'Light rain, 48°F, wind 8 mph', photo_ids: ['p1', 'p2'], author_name: 'Nathan Hall', source: 'staff', summary_sent_at: null, created_at: '2026-11-10T20:00:00Z' },
    { id: 'd2', log_date: '2026-11-09', note: 'Delivered trusses.', weather: 'Sunny, 61°F', photo_ids: [], author_name: 'Crew', source: 'crew', summary_sent_at: '2026-11-09T22:00:00Z', created_at: '2026-11-09T21:00:00Z' },
  ],
}

export const HARNESS_PUBLIC_SELECTION = {
  state: 'open',
  company: { name: 'Acme Builders', phone: '(555) 010-2030', email: 'office@acme.example.test', logoHref: null },
  item: 'Kitchen faucet',
  allowance: 500,
  dueDate: '2026-11-20',
  options: [{ id: 'o1', label: 'Brushed nickel', price: 450 }, { id: 'o2', label: 'Matte black', price: 750 }],
  chosenLabel: null,
  signingUrl: null,
}

// Crew incentives (lawn_landscape): the owner's rules card and a crew's scoreboard.
export const HARNESS_CREW_INCENTIVES = {
  settings: {
    enabled: true,
    enabledAt: '2026-11-01T12:00:00.000Z',
    doneRight: { on: true, onSince: '2026-11-01T12:00:00.000Z', amount: 10, split: 'even', holdDays: 3, minPhotos: 1 },
    beatTime: { on: true, onSince: '2026-11-01T12:00:00.000Z', mode: 'percent', amount: 0, percent: 50, ratePerHour: 40, split: 'full' },
    review: { on: true, onSince: '2026-11-01T12:00:00.000Z', amount: 25, split: 'even' },
    weeklyTarget: { on: true, onSince: '2026-11-01T12:00:00.000Z', basis: 'visits', target: 12, amount: 60, split: 'even' },
    deduction: { on: true, onSince: '2026-11-01T12:00:00.000Z', amount: 15, split: 'even' },
  },
}
export const HARNESS_CREW_SCOREBOARD = {
  weekEnding: '2026-11-18',
  crews: [
    {
      subId: 'sub-1',
      name: 'Green Team',
      target: { basis: 'visits', goal: 12, done: 7, percent: 58, hit: false, amount: 60 },
      totals: { earned: 30, pending: 15 },
      people: [
        { userId: 'u1', name: 'Maria Lopez', earned: 15, pending: 22.5, isMe: true },
        { userId: 'u2', name: 'Chris Walker', earned: 15, pending: -7.5, isMe: false },
      ],
    },
  ],
}
/** Saved yard measurements for the Customer File card: Home has two (newest + one older), Rental on Oak has none. */
export const HARNESS_YARD_ROWS = [
  { id: 'm2', customer_id: 'cust-1', property_id: 'p1', opportunity_id: null, lead_id: null, address_text: '1 Harness Way', lat: 30.176, lng: -84.375, shapes: [], lawn_sqft: 12400, bed_sqft: 1080, cutout_sqft: 2600, line_feet: 340, totals: { materials: { mulchCuYd: 10, strawBales: 22, mulchDepthIn: 3, strawSqftPerBale: 50 }, house: { count: 1, wallSqft: 2660, eavesFt: 140, perimeterFt: 140, stories: [2], storyHeightFt: 9.5, wallCalibration: 1 } }, settings: { mulchDepthIn: 3, strawSqftPerBale: 50, storyHeightFt: 9.5, wallCalibration: 1 }, created_by: 'u1', created_at: '2026-11-10T15:00:00Z' },
  { id: 'm1', customer_id: 'cust-1', property_id: 'p1', opportunity_id: null, lead_id: null, address_text: '1 Harness Way', lat: 30.176, lng: -84.375, shapes: [], lawn_sqft: 11800, bed_sqft: 900, cutout_sqft: 2600, line_feet: 300, totals: {}, settings: {}, created_by: 'u1', created_at: '2026-06-02T15:00:00Z' },
]

export const HARNESS_CATEGORIES = [
  { slug: 'residential', label: 'Residential', sort: 10, active: true },
  { slug: 'commercial', label: 'Commercial', sort: 20, active: true },
  { slug: 'new_build', label: 'New build', sort: 30, active: true },
]

const workItem = (o: Record<string, unknown>) => ({ endDate: o.date, time: null, subtitle: '2410 Crawfordville Hwy', crewId: 'sub-1', crewName: 'Green Team', techId: null, techName: null, customerId: 'c1', customerName: 'Pat Lee', community: null, status: 'scheduled', rolls: 0, statuses: ['scheduled'], text: 'Pat Lee', ...o })
export const HARNESS_ALL_WORK = {
  today: '2026-11-10',
  from: '2026-10-26',
  to: '2026-12-06',
  myCrewIds: [],
  appointments: true,
  canBill: true,
  trades: [{ slug: 'lawn', label: 'Lawn care', active: true }, { slug: 'grading', label: 'Grading', active: true }, { slug: 'softwash', label: 'Soft wash', active: true }],
  items: [
    workItem({ key: 'visit:v1', kind: 'visit', type: 'visit', date: '2026-11-10', title: 'Weekly mowing', trade: 'lawn', href: '/ops/schedule?view=visits' }),
    workItem({ key: 'visit:v2', kind: 'visit', type: 'visit', date: '2026-11-10', title: 'Biweekly mowing', trade: 'lawn', crewId: 'sub-2', crewName: 'Blue Team', customerName: 'Sam Roe', rolls: 2, statuses: ['scheduled', 'rolled'], href: '/ops/schedule?view=visits' }),
    workItem({ key: 'wo:w1', kind: 'install', type: 'job', date: '2026-11-10', endDate: '2026-11-11', title: 'Grading · 26-0201', trade: 'grading', customerName: 'Builder Co', lot: { lead: 'Lot 204', under: 'Wakulla Station · Builder Co' }, access: 'Gate code 4421. Use the side gate.', text: 'Grading 26-0201 Builder Co', href: '/ops/jobs/j1#job-trades' }),
    workItem({ key: 'visit:v3', kind: 'visit', type: 'visit', date: '2026-11-12', title: 'Final grade', trade: 'grading', status: 'completed', statuses: ['done', 'ready_to_bill'], href: '/ops/schedule?view=visits' }),
    workItem({ key: 'appt:a1', kind: 'appointment', type: 'appointment', date: '2026-11-12', time: '10:00', title: 'Inspection', trade: null, crewId: null, crewName: null, techId: 'u9', techName: 'Dana Closer', href: '/appointments?view=calendar' }),
  ],
}

/** Master invoices (bill finished jobs): billable houses across two developments, one with a draft that disagrees; one sent master invoice. */
export const HARNESS_BILLABLE = {
  developmentsAvailable: true,
  jobs: [
    { jobId: 'j1', jobNumber: '26-0101', address: '220 Oak Ln, Crawfordville FL', lot: '14', community: 'Oak Ridge', customerPo: 'PO-5521', amountCents: 1850000, completedAt: '2026-11-10T12:00:00Z', draftInvoiceId: null, draftCents: null },
    { jobId: 'j2', jobNumber: '26-0102', address: '222 Oak Ln, Crawfordville FL', lot: '15', community: 'Oak Ridge', customerPo: 'PO-5522', amountCents: 1850000, completedAt: '2026-11-11T12:00:00Z', draftInvoiceId: 'd2', draftCents: 1700000 },
    { jobId: 'j3', jobNumber: '26-0103', address: '9 Pine Glen Way, Crawfordville FL', lot: '2', community: 'Pine Glen', customerPo: null, amountCents: 2100000, completedAt: '2026-11-12T12:00:00Z', draftInvoiceId: null, draftCents: null },
  ],
}
export const HARNESS_BATCH_DOC = {
  batch: { id: 'b1', number: 'B-0003', sentAt: '2026-11-15T12:00:00Z', sentToEmail: 'ap@acmehomes.test', publicNote: null, createdAt: '2026-11-14T12:00:00Z' },
  lines: [
    { invoiceId: 'i1', invoiceNumber: 'INV-26-00031', jobId: 'j1', jobNumber: '26-0101', address: '220 Oak Ln, Crawfordville FL', lot: '14', community: 'Oak Ridge', customerPo: 'PO-5521', amountCents: 1850000, paidCents: 0, rollCount: 12 },
    { invoiceId: 'i2', invoiceNumber: 'INV-26-00032', jobId: 'j2', jobNumber: '26-0102', address: '222 Oak Ln, Crawfordville FL', lot: '15', community: 'Oak Ridge', customerPo: 'PO-5522', amountCents: 1850000, paidCents: 0 },
  ],
  totalCents: 3700000, paidCents: 0, balanceCents: 3700000, development: 'Oak Ridge', taxCents: 0, dueAt: '2026-12-15', issued: true,
  billTo: { name: 'Acme Homes LLC', email: 'ap@acmehomes.test' },
  company: { legalName: 'Precision Maintenance LLC', address: '', phone: '', email: '' },
}

/** D.R. Horton's 13 lots in Legacy Oaks (Precision): every stage once or twice, built with the real stage and landing rules. */
function board13(): BoardData {
  const job = (id: string, o: Partial<LotJobFact> = {}): LotJobFact => ({ id, status: 'sold', scheduled_date: null, started_at: null, completed_at: null, created_at: '2026-12-14T12:00:00Z', invoiced: false, paid: false, invoicedCents: null, ...o })
  const crew = (id: string, jobId: string, propertyId: string, trade: string, o: Partial<BoardCrew> = {}): BoardCrew => ({ id, job_id: jobId, property_id: propertyId, trade, status: 'pending', scheduled_date: null, completed_at: null, assigned_sub_id: null, created_at: '2026-12-14T12:00:00Z', ...o })
  const doneCrew = (id: string, jobId: string, propertyId: string, trade: string) => crew(id, jobId, propertyId, trade, { status: 'completed', completed_at: '2026-12-10T15:00:00Z' })
  const F: Record<number, LotFacts> = {
    1: { jobs: [], crews: [], mowing: false },
    2: { jobs: [], crews: [], mowing: false },
    3: { jobs: [job('j3')], crews: [], mowing: false }, // a job with no crews yet
    4: { jobs: [job('j4')], crews: [crew('c4', 'j4', 'p4', 'grading', { scheduled_date: '2026-12-18' })], mowing: false },
    5: { jobs: [job('j5')], crews: [crew('c5', 'j5', 'p5', 'sod', { scheduled_date: '2026-12-16', assigned_sub_id: 's1' })], mowing: false },
    6: { jobs: [job('j6')], crews: [doneCrew('c6a', 'j6', 'p6', 'grading'), crew('c6b', 'j6', 'p6', 'sod')], mowing: false },
    7: { jobs: [job('j7', { created_at: '2026-11-20T12:00:00Z' })], crews: [crew('c7', 'j7', 'p7', 'grading', { scheduled_date: '2026-12-02', created_at: '2026-11-20T12:00:00Z' })], mowing: false },
    8: { jobs: [job('j8', { status: 'complete' })], crews: [doneCrew('c8', 'j8', 'p8', 'grading')], mowing: false },
    9: { jobs: [job('j9', { status: 'complete' })], crews: [doneCrew('c9', 'j9', 'p9', 'grading')], mowing: true },
    10: { jobs: [job('j10', { status: 'complete', invoiced: true })], crews: [doneCrew('c10', 'j10', 'p10', 'grading')], mowing: false },
    11: { jobs: [job('j11', { status: 'collected', invoiced: true, paid: true })], crews: [doneCrew('c11', 'j11', 'p11', 'grading')], mowing: false },
    12: { jobs: [job('j12')], crews: [doneCrew('c12a', 'j12', 'p12', 'grading'), crew('c12b', 'j12', 'p12', 'interior_clean')], mowing: false },
    13: { jobs: [], crews: [], mowing: false },
  }
  const trades = [{ slug: 'grading', label: 'Final grade and cleanup' }, { slug: 'sod', label: 'Sod and irrigation' }, { slug: 'interior_clean', label: 'Interior cleaning' }]
  const properties: BoardProperty[] = Array.from({ length: 13 }, (_, i) => ({ id: `p${i + 1}`, customer_id: 'c1', community: 'Legacy Oaks', lot: String(i + 1), address_text: `${100 + i * 4} Legacy Oaks Dr` }))
  const lots = buildBoard(properties, new Map(properties.map((p, i) => [p.id, F[i + 1]])), new Map([['c1', 'D.R. Horton']]), trades, (at) => at.slice(0, 10)).map((l) => ({ ...l, po: l.jobId && l.propertyId !== 'p3' ? '4471' : null }))
  const landing = buildLanding(lots.map((l) => ({ propertyId: l.propertyId, customerId: l.customerId, customerName: l.customerName, community: l.community, lot: l.lot, address: l.address, facts: F[Number(l.propertyId.slice(1))] })), {
    today: '2026-12-16', stuckDays: 7, tradeLabel: (s) => trades.find((t) => t.slug === s)?.label ?? s, crewName: (id) => (id === 's1' ? 'Green Crew' : null), toDay: (at) => at.slice(0, 10),
  })
  return { trades, lots, landing, total: 13, truncated: false, agreements: { 'c1|legacy oaks': { state: 'signed', signedYmd: '2026-11-30', requestId: 'r1' } }, canSendAgreement: true, canEditPo: true, withMoney: false, canMakeJobs: true, canSchedule: true }
}
export const HARNESS_BOARD_13: BoardData = board13()
/** The same board for someone who may open it but is not an owner, admin or operations: no Make jobs, no tap-to-schedule. */
export const HARNESS_BOARD_13_OFFICE: BoardData = { ...HARNESS_BOARD_13, canMakeJobs: false, canSchedule: false }

// Sisu Phase 2: contest board, contests list (with the create form), prize store (components/sisu/*).
const SISU_ROW = (userId: string, name: string, rank: number, value: number, extra: Record<string, unknown> = {}) => ({ userId, name, rank, value, place: null, isMe: false, team: null, ...extra })
export const HARNESS_SISU_CONTEST = {
  available: true,
  board: {
    id: 'c1', name: 'Friday door blitz — Featherstonehaugh district', format: 'blitz', formatLabel: 'Blitz', metric: 'doors', metricLabel: 'Doors',
    startsAt: '2026-12-18T21:00:00.000Z', endsAt: '2026-12-19T00:00:00.000Z', phase: 'live', timeZone: 'America/New_York',
    rows: [
      SISU_ROW('u2', 'Bartholomew Featherstonehaugh-Smythe', 1, 41, { photoUrl: HARNESS_FACE('u2') }),
      SISU_ROW('u1', 'Riley Setter', 2, 38, { isMe: true }),
      SISU_ROW('u3', 'Jordan Canvasser', 3, 22, { photoUrl: HARNESS_FACE('u3') }),
      SISU_ROW('u4', 'Sam Closer', 3, 22),
    ],
    teams: null,
    rewards: [{ place: 1, label: '300 points · Yeti cup' }, { place: 2, label: '150 points' }],
    myReward: null, valueLabel: 'Doors', weeks: [], parent: null, canCancel: true, asOf: '2026-12-18T22:00:00.000Z',
  },
}
/** Every state of the contest page, from made-up people (app/dev-harness `sisu-look`, lib/__tests__/sisu-look.test.tsx). */
export const SISU_STATES = ['live', 'upcoming', 'zero', 'tie', 'two', 'team', 'season', 'nophoto', 'ended', 'finished', 'finished-team', 'nowinner', 'cancelled'] as const
export function harnessSisuState(state: string, opts: { banner?: string; prizePhoto?: boolean } = {}) {
  const hour = 3_600_000
  const now = Date.now()
  const at = (h: number) => new Date(now + h * hour).toISOString()
  const who: Array<[string, string]> = [['u2', 'Marcus Reed'], ['u3', 'Tyler Brooks'], ['u4', 'Dana Kim'], ['u5', 'Chris Park'], ['u1', 'Riley Morgan'], ['u6', 'Alex Moreno']]
  const rows = (values: number[], ranks: number[], extra: (i: number) => Record<string, unknown> = () => ({})) =>
    values.map((v, i) => SISU_ROW(who[i][0], who[i][1], ranks[i], v, { isMe: who[i][0] === 'u1', photoUrl: state === 'nophoto' ? null : HARNESS_FACE(who[i][0]), ...extra(i) }))
  const live = rows([14, 12, 11, 8, 7, 5], [1, 2, 3, 4, 5, 6])
  const board: Record<string, unknown> = {
    id: 'c1', name: 'New Year Bash', format: 'blitz', formatLabel: 'Blitz', metric: 'sat', metricLabel: 'Appointments sat',
    startsAt: at(-20), endsAt: at(3.7), phase: 'live', timeZone: 'America/New_York', rows: live, teams: null,
    banner: opts.banner ?? 'stopwatch', prize: { name: 'Yeti Mug', imageUrl: opts.prizePhoto === false ? null : '/harness-photos/tumbler.jpg' },
    rewards: [{ place: 1, label: 'Yeti Mug' }, { place: 2, label: '150 points' }, { place: 3, label: '75 points' }],
    myReward: null, valueLabel: 'Appointments sat', weeks: [], parent: null, canCancel: true, asOf: at(0),
  }
  const zero = rows([0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1])
  const over = { startsAt: at(-200), endsAt: at(-3) }
  if (state === 'upcoming') Object.assign(board, { phase: 'upcoming', startsAt: at(30), endsAt: at(54), rows: zero })
  if (state === 'zero') Object.assign(board, { rows: zero })
  if (state === 'tie') Object.assign(board, { rows: rows([12, 12, 9, 7, 7, 2], [1, 1, 3, 4, 4, 6]) })
  if (state === 'two') Object.assign(board, { format: 'h2h', formatLabel: 'Rep vs rep', banner: opts.banner ?? 'head-to-head', rows: [live[0], { ...live[1], isMe: true, name: 'Riley Morgan', userId: 'u1', photoUrl: HARNESS_FACE('u1') }], startsAt: at(-20), endsAt: at(80) })
  if (state === 'team' || state === 'finished-team') {
    Object.assign(board, {
      format: 'team', formatLabel: 'Team vs team', banner: opts.banner ?? 'podium', endsAt: at(120),
      rows: rows([14, 12, 11, 8, 7, 5], [1, 2, 3, 4, 5, 6], (i) => ({ team: i % 2 ? 'Jordan’s team' : 'Sam’s team' })),
      teams: [{ teamManagerId: 'm1', name: 'Sam’s team', value: 32, rank: 1, members: 3, photoUrl: HARNESS_FACE('u7') }, { teamManagerId: 'm2', name: 'Jordan’s team', value: 25, rank: 2, members: 3, photoUrl: HARNESS_FACE('u8') }],
    })
    if (state === 'finished-team') Object.assign(board, { ...over, phase: 'settled', canCancel: false })
  }
  if (state === 'season') {
    Object.assign(board, {
      format: 'season', formatLabel: 'Season', banner: opts.banner ?? 'roofline', startsAt: at(-24 * 23), endsAt: at(24 * 5), valueLabel: 'Appointments sat (season total)',
      weeks: [0, 1, 2, 3].map((i) => ({ id: `w${i}`, name: `New Year Bash · week ${i + 1}`, startsAt: at(-24 * (23 - 7 * i)), endsAt: at(-24 * (16 - 7 * i)), phase: i < 3 ? 'settled' : 'live', winners: i < 3 ? [{ name: who[[1, 0, 0][i]][1], photoUrl: HARNESS_FACE(who[[1, 0, 0][i]][0]) }] : [] })),
    })
  }
  if (state === 'ended') Object.assign(board, { ...over, phase: 'ended' })
  if (state === 'finished') Object.assign(board, { ...over, phase: 'settled', canCancel: false, rows: live.map((r, i) => ({ ...r, place: i < 3 ? i + 1 : null })), myReward: null })
  if (state === 'nowinner') Object.assign(board, { ...over, phase: 'settled', canCancel: false, rows: zero })
  if (state === 'cancelled') Object.assign(board, { phase: 'cancelled', rows: [], canCancel: false })
  // Counted on sales, with the newest gain: the viewer at 7 behind Luis at 8.
  if (state === 'sales') {
    const names = ['Marcus Reed', 'Dana Kim', 'Tyler Brooks', 'Luis Moreno', 'Riley Morgan', 'Kate Hollingsworth-Vandermeer']
    Object.assign(board, {
      name: 'Spring Sign-Up', metric: 'sales', metricLabel: 'Sales', valueLabel: 'Sales', endsAt: at(49),
      rows: rows([14, 12, 11, 8, 7, 5], [1, 2, 3, 4, 5, 6], (i) => ({ name: names[i] })),
      latest: { name: 'Dana', did: 'sold a job', at: at(-2 / 60) },
    })
  }
  // A big field with the viewer in 27th place.
  if (state === '27th') {
    Object.assign(board, { rows: Array.from({ length: 30 }, (_, i) => SISU_ROW(i === 26 ? 'u1' : `u${i + 2}`, i === 26 ? 'Riley Morgan' : `Person ${String.fromCharCode(65 + (i % 26))}. Number${i + 1}`, i + 1, 40 - i, { isMe: i === 26, photoUrl: HARNESS_FACE(i === 26 ? 'u1' : `u${(i % 5) + 2}`) })) })
  }
  return { available: true, board }
}
export const HARNESS_SISU_CONTESTS = {
  available: true,
  contests: [
    { id: 'c1', name: 'Friday door blitz — Featherstonehaugh district', formatLabel: 'Blitz', metric: 'doors', metricLabel: 'Doors', startsAt: '2026-12-18T21:00:00.000Z', endsAt: '2026-12-19T00:00:00.000Z', phase: 'live', entered: true, entrants: 12, leader: { userId: 'u2', name: 'Bartholomew', value: 41, photoUrl: '/api/sisu/people/u2/photo?v=1' }, prize: '300 points · Yeti cup', banner: 'stopwatch', prizeImageUrl: '/harness-photos/tumbler.jpg' },
    { id: 'c2', name: 'December season', formatLabel: 'Season', metricLabel: 'Sales', startsAt: '2026-12-07T05:00:00.000Z', endsAt: '2027-01-04T05:00:00.000Z', phase: 'live', entered: false, entrants: 8, banner: 'roofline' },
  ],
  form: { canCreate: true, canSetCash: true, reps: [{ id: 'u1', name: 'Riley Setter' }, { id: 'u2', name: 'Bartholomew Featherstonehaugh-Smythe' }, { id: 'u3', name: 'Jordan Canvasser' }], teams: [{ id: 'm1', name: 'Steve’s team' }, { id: 'm2', name: 'Andrew’s team' }], timeZone: 'America/New_York' },
}
/** Prize photos for the store screens: served by the phone spec from e2e/assets/prizes (never stored data). */
const PRIZE_PHOTO = (name: string) => `/harness-photos/${name}.jpg`
// One rep (Riley Setter, u1), arithmetic that checks: earned 300 + 140 + 100 + 100 = 640; Yeti cup waiting holds 200 → 440 to spend.
// The declined Company hat was never taken off (declined = points back). Items in the server's order (lib/sisu-store-db.ts storeOrder).
export const HARNESS_SISU_STORE = {
  available: true,
  items: [
    { id: 'i6', name: 'Company hat', points: 100, active: true, image_url: PRIZE_PHOTO('cap'), left: null, short: 0, pct: 100 },
    { id: 'i1', name: 'Yeti cup', points: 200, active: true, image_url: PRIZE_PHOTO('tumbler'), left: null, short: 0, pct: 100, myOpen: 'requested' },
    { id: 'i7', name: 'Coffee gift card', points: 400, active: true, image_url: PRIZE_PHOTO('gift-card'), left: 5, short: 0, pct: 100 },
    { id: 'i3', name: 'Cooler backpack', points: 600, active: true, image_url: PRIZE_PHOTO('cooler-backpack'), left: 2, short: 160, pct: 73 },
    { id: 'i2', name: 'Half day off on a Friday afternoon of your choosing', points: 1200, active: true, image_url: null, left: null, short: 760, pct: 36 },
    { id: 'i4', name: 'Grill', points: 1500, active: true, image_url: PRIZE_PHOTO('grill'), left: 0, short: 1060, pct: 29 },
  ],
  mine: [
    { id: 'r1', user_id: 'u1', item_id: 'i1', item_name: 'Yeti cup', points: 200, status: 'requested', requested_at: '2026-12-15T15:00:00Z', decided_at: null, handed_out_at: null, image_url: PRIZE_PHOTO('tumbler') },
    { id: 'r0', user_id: 'u1', item_id: 'i6', item_name: 'Company hat', points: 100, status: 'declined', reason: 'Out of hats until January', requested_at: '2026-12-01T15:00:00Z', decided_at: '2026-12-02T15:00:00Z', handed_out_at: null, image_url: PRIZE_PHOTO('cap') },
  ],
  points: {
    balance: 640,
    held: 200,
    available: 440,
    history: [
      { id: 'l2', delta: 300, reason: '1st place — Friday door blitz', created_at: '2026-12-12T17:00:00Z' },
      { id: 'l1', delta: 140, reason: '2nd place — November door sprint', created_at: '2026-11-28T17:00:00Z' },
      { id: 'l0', delta: 100, reason: '3rd place — Thanksgiving week blitz', created_at: '2026-11-21T17:00:00Z' },
      { id: 'lm', delta: 100, reason: 'Adjustment: Welcome bonus', created_at: '2026-11-14T17:00:00Z' },
    ],
  },
  next: { id: 'i3', name: 'Cooler backpack', points: 600, need: 160, pct: 73, image_url: PRIZE_PHOTO('cooler-backpack') },
  canGet: { id: 'i7', name: 'Coffee gift card', points: 400, image_url: PRIZE_PHOTO('gift-card') },
  activity: [
    { id: 'r:r1', at: '2026-12-15T15:00:00Z', kind: 'request', request: { id: 'r1', user_id: 'u1', item_id: 'i1', item_name: 'Yeti cup', points: 200, status: 'requested', requested_at: '2026-12-15T15:00:00Z', decided_at: null, handed_out_at: null, image_url: PRIZE_PHOTO('tumbler') } },
    { id: 'l:l2', at: '2026-12-12T17:00:00Z', kind: 'points', delta: 300, label: '1st place — Friday door blitz' },
    { id: 'r:r0', at: '2026-12-02T15:00:00Z', kind: 'request', request: { id: 'r0', user_id: 'u1', item_id: 'i6', item_name: 'Company hat', points: 100, status: 'declined', reason: 'Out of hats until January', requested_at: '2026-12-01T15:00:00Z', decided_at: '2026-12-02T15:00:00Z', handed_out_at: null, image_url: PRIZE_PHOTO('cap') } },
    { id: 'l:l1', at: '2026-11-28T17:00:00Z', kind: 'points', delta: 140, label: '2nd place — November door sprint' },
    { id: 'l:l0', at: '2026-11-21T17:00:00Z', kind: 'points', delta: 100, label: '3rd place — Thanksgiving week blitz' },
    { id: 'l:lm', at: '2026-11-14T17:00:00Z', kind: 'points', delta: 100, label: 'Adjustment: Welcome bonus' },
  ],
  earn: [
    { id: 'c2', name: 'Holiday door blitz', metricLabel: 'Doors', upcoming: false, startsAt: '2026-12-20T13:00:00.000Z', endsAt: '2026-12-31T23:00:00.000Z', places: [{ place: '1st', points: 300 }, { place: '2nd', points: 150 }] },
    { id: 'c3', name: 'December sales sprint', metricLabel: 'Sales', upcoming: false, startsAt: '2026-12-01T05:00:00.000Z', endsAt: '2027-01-01T04:59:00.000Z', places: [{ place: '1st', points: 500 }, { place: '2nd', points: 250 }] },
  ],
  earnTop: 500,
  work: { on: false, waitDays: 3, canEdit: true, earns: true, focus: [], actions: [] },
  timeZone: 'America/New_York',
  canRunStore: true,
  canEditItems: true,
  // Everything that needs the owner: 2 to approve + 1 to deliver (the Requests tab shows the same 3).
  waiting: 3,
}
/** What earns points, on My Sisu and in the store: a focus on, and points for work off. */
export const HARNESS_EARN_WORK = {
  on: true, waitDays: 3, canEdit: true, earns: true, focus: ['Appointments sat are worth double through Sun, Jan 10.'],
  actions: [
    { metric: 'doors', label: 'Door knocked', points: 1, usual: 1, cap: 100 },
    { metric: 'contacts', label: 'Contact made', points: 2, usual: 2, cap: 25 },
    { metric: 'set', label: 'Appointment set', points: 10, usual: 10, cap: 5 },
    { metric: 'sat', label: 'Appointment sat', points: 40, usual: 20, cap: 5 },
    { metric: 'sales', label: 'Sale', points: 50, usual: 50, cap: 3 },
  ],
}
export const HARNESS_POINTS_SETTINGS = {
  ready: true, message: null, version: '2027-01-03T12:00:00.000Z', on: true,
  values: { doors: 1, contacts: 2, set: 10, sat: 20, sales: 50 }, caps: { doors: 100, contacts: 25, set: 5, sat: 5, sales: 3 },
  metrics: ['doors', 'contacts', 'set', 'sat', 'sales'],
  words: { doors: { one: 'Door knocked', many: 'doors' }, contacts: { one: 'Contact made', many: 'contacts' }, set: { one: 'Appointment set', many: 'appointments set' }, sat: { one: 'Appointment sat', many: 'appointments sat' }, sales: { one: 'Sale', many: 'sales' } },
  focuses: [
    { metrics: ['sat'], times: 2, startsOn: '2027-01-05', endsOn: '2027-01-10', live: true, text: 'Appointments sat are worth double through Sun, Jan 10.' },
    { metrics: ['doors', 'contacts'], times: 3, startsOn: '2027-01-11', endsOn: '2027-01-17', live: false, text: 'Doors and contacts are worth triple through Sun, Jan 17.' },
  ],
  noSat: null, lateSince: 'Mon, Jan 4', prizes: [{ name: 'Yeti Mug', points: 100 }, { name: 'Grill', points: 1500 }], today: '2027-01-07', waitDays: 3,
}
// The same company from the owner's side: Riley's Yeti cup is in the queue; balances and free points match the rep page.
export const HARNESS_SISU_STORE_MANAGE = {
  available: true,
  items: [
    { id: 'i6', name: 'Company hat', points: 100, active: true, image_url: PRIZE_PHOTO('cap'), left: null, cost_cents: 1800 },
    { id: 'i1', name: 'Yeti cup', points: 200, active: true, image_url: PRIZE_PHOTO('tumbler'), left: null, cost_cents: 3500 },
    { id: 'i7', name: 'Coffee gift card', points: 400, active: true, image_url: PRIZE_PHOTO('gift-card'), left: 5, cost_cents: 2500 },
    { id: 'i3', name: 'Cooler backpack', points: 600, active: true, image_url: PRIZE_PHOTO('cooler-backpack'), left: 2, cost_cents: 6000 },
    { id: 'i2', name: 'Half day off on a Friday afternoon of your choosing', points: 1200, active: true, image_url: null, left: 4, cost_cents: null },
    { id: 'i4', name: 'Grill', points: 1500, active: true, image_url: PRIZE_PHOTO('grill'), left: 0, cost_cents: 18000 },
    { id: 'i5', name: 'Old hoodie', points: 300, active: false, image_url: PRIZE_PHOTO('hoodie'), left: null, cost_cents: 2800 },
  ],
  toDo: 3,
  queue: [
    { id: 'r2', user_id: 'u3', who: 'Jordan Canvasser', item_id: 'i1', item_name: 'Yeti cup', points: 200, status: 'approved', requested_at: '2026-12-14T15:00:00Z', decided_at: '2026-12-14T16:00:00Z', handed_out_at: null, image_url: PRIZE_PHOTO('tumbler') },
    { id: 'r3', user_id: 'u2', who: 'Bartholomew Featherstonehaugh-Smythe', item_id: 'i2', item_name: 'Half day off on a Friday afternoon of your choosing', points: 1200, status: 'requested', requested_at: '2026-12-15T10:00:00Z', decided_at: null, handed_out_at: null, image_url: null },
    { id: 'r1', user_id: 'u1', who: 'Riley Setter', item_id: 'i1', item_name: 'Yeti cup', points: 200, status: 'requested', requested_at: '2026-12-15T15:00:00Z', decided_at: null, handed_out_at: null, image_url: PRIZE_PHOTO('tumbler') },
  ],
  recent: [{ id: 'r0', user_id: 'u1', who: 'Riley Setter', item_id: 'i6', item_name: 'Company hat', points: 100, status: 'declined', reason: 'Out of hats until January', requested_at: '2026-12-01T15:00:00Z', decided_at: '2026-12-02T15:00:00Z', handed_out_at: null }],
  people: [
    { id: 'u2', name: 'Bartholomew Featherstonehaugh-Smythe', balance: 1500, available: 300 },
    { id: 'u1', name: 'Riley Setter', balance: 640, available: 440 },
    { id: 'u3', name: 'Jordan Canvasser', balance: 200, available: 0 },
  ],
  history: [
    { id: 'l2', who: 'Riley Setter', delta: 300, reason: '1st place — Friday door blitz', created_at: '2026-12-12T17:00:00Z' },
    { id: 'l3', who: 'Jordan Canvasser', delta: 200, reason: '2nd place — Friday door blitz', created_at: '2026-12-12T17:00:00Z' },
    { id: 'l4', who: 'Bartholomew Featherstonehaugh-Smythe', delta: 1500, reason: '1st place — November sales sprint', created_at: '2026-11-30T17:00:00Z' },
    { id: 'l1', who: 'Riley Setter', delta: 140, reason: '2nd place — November door sprint', created_at: '2026-11-28T17:00:00Z' },
    { id: 'l0', who: 'Riley Setter', delta: 100, reason: '3rd place — Thanksgiving week blitz', created_at: '2026-11-21T17:00:00Z' },
    { id: 'lm', who: 'Riley Setter', delta: 100, reason: 'Adjustment: Welcome bonus', created_at: '2026-11-14T17:00:00Z' },
  ],
  // Approved this month: Jordan's Yeti cup ($35). Waiting: Riley's Yeti cup ($35); the half day has no cost.
  budget: { budgetCents: 50000, approvedCents: 3500, waitingCents: 3500, month: 'December' },
  timeZone: 'America/New_York',
  canRunStore: true,
  extrasReady: true,
}

/** Job checklists (lib/job-checklist.ts) on the crew day page: lot 14's job, two items ticked, a photo item, the super's sign-off still to do. */
export const HARNESS_JOB_CHECKLISTS = {
  'job-lot-1': [
    { label: 'Before photos', done: true, kind: 'photo' as const, hasPhoto: true, by: 'Green Team', at: '2026-11-10T13:05:00.000Z' },
    { label: 'Confirm elevations', done: true, by: 'Green Team', at: '2026-11-10T13:20:00.000Z' },
    { label: 'Final grade done', done: false },
    { label: 'Ditch cleaned out', done: false },
    { label: 'After photos', done: false, kind: 'photo' as const, hasPhoto: false },
    { label: 'Super sign-off', done: false, kind: 'signoff' as const },
  ],
}
/** The office's view of the same checklist (GET /api/ops/jobs/[id]/checklist), times already in the company zone. */
export const HARNESS_JOB_CHECKLIST_API = {
  ready: true,
  started: true,
  canEdit: true,
  items: [
    { label: 'Confirm materials on site', done: true, by: 'Dana Harness', at: '2026-11-10T12:00:00.000Z', atText: 'Tue, Nov 10 at 7:00 AM', signedText: null },
    { label: 'Before photos', done: true, kind: 'photo', hasPhoto: true, by: 'Green Team', at: '2026-11-10T13:05:00.000Z', atText: 'Tue, Nov 10 at 8:05 AM', signedText: null },
    { label: 'Work done to scope', done: false, atText: null, signedText: null },
    { label: 'After photos', done: false, kind: 'photo', hasPhoto: false, atText: null, signedText: null },
    { label: 'Super sign-off', done: true, kind: 'signoff', by: 'Green Team', at: '2026-11-10T20:14:00.000Z', signoff: { name: 'Mark Ellis', at: '2026-11-10T20:14:00.000Z' }, atText: 'Tue, Nov 10 at 3:14 PM', signedText: 'Tue, Nov 10 at 3:14 PM' },
  ],
}
// ---------------------------------------------------------------------------------------------------------------------------------
// Builders view (Sell → Builders): the list as the owner (money) and as a closer (no money), and one builder's panel.
// ---------------------------------------------------------------------------------------------------------------------------------
const builderCards = (money: boolean): BuildersList['builders'] =>
  [
    { id: 'b-pafford', name: 'Pafford Construction', status: 'active' as const, developmentCount: 2, lotCount: 4, percentDone: 25, owes: { owedCents: 319000, overdueCents: 120000, count: 2 } },
    { id: 'b-golden', name: 'Golden Construction', status: 'active' as const, developmentCount: 1, lotCount: 2, percentDone: 50, owes: { owedCents: 820000, overdueCents: 0, count: 1 } },
    { id: 'b-horton', name: 'DR Horton', status: 'active' as const, developmentCount: 1, lotCount: 2, percentDone: 0, owes: { owedCents: 550000, overdueCents: 0, count: 1 } },
    { id: 'b-riverbend', name: 'Riverbend Builders', status: 'prospect' as const, developmentCount: 0, lotCount: 0, percentDone: null, owes: { owedCents: 0, overdueCents: 0, count: 0 } },
  ].map(({ owes, ...c }) => (money ? { ...c, owes } : c))
export const HARNESS_BUILDERS_OWNER: BuildersList = { builders: builderCards(true), truncated: false, money: true }
export const HARNESS_BUILDERS_CLOSER: BuildersList = { builders: builderCards(false), truncated: false, money: false }

const bJob = (id: string, name: string, detail: string, stage: LotStage): BuilderPanel['drill']['jobsWithoutLot'][number] => ({ id, name, detail, stage, stageLabel: LOT_STAGE_LABELS[stage] })
const bLot = (propertyId: string, name: string, stage: LotStage, jobs: BuilderPanel['drill']['jobsWithoutLot']): BuilderPanel['drill']['lotsWithoutDevelopment'][number] => ({
  propertyId, name, address: `${propertyId.replace('p', '')} Summerfield Dr`, stage, stageLabel: LOT_STAGE_LABELS[stage], jobs, detail: jobs.length ? `${jobs.length} job${jobs.length === 1 ? '' : 's'}` : 'No job yet',
})
const pafford = (money: boolean): BuilderPanel => ({
  id: 'b-pafford',
  name: 'Pafford Construction',
  phone: '7045550100',
  email: 'office@pafford.test',
  status: 'active',
  drill: {
    developments: [
      { key: 'crawford oaks', name: 'Crawford Oaks', percentDone: 0, detail: '1 lot', lots: [bLot('p3', 'Lot 3', 'not_started', [bJob('j3', 'Job 26-0103', 'Final clean · Not scheduled', 'not_started')])] },
      {
        key: 'summerfield', name: 'Summerfield', percentDone: 33, detail: '3 lots', lots: [
          bLot('p12', 'Lot 12', 'in_progress', [bJob('j12', 'Job 26-0112', 'Landscaping · Tue, Dec 22', 'in_progress')]),
          bLot('p16', 'Lot 16', 'scheduled', [bJob('j16', 'Job 26-0116', 'Sod · Wed, Dec 23', 'scheduled'), bJob('j17', 'Job 26-0117', 'Final grade · Not scheduled', 'not_started')]),
          bLot('p22', 'Lot 22', 'done', [bJob('j22', 'Job 26-0122', 'Landscaping', 'done')]),
        ],
      },
    ],
    lotsWithoutDevelopment: [bLot('p40', '40 Mill Rd', 'scheduled', [bJob('j40', 'Job 26-0140', 'Sod · Mon, Dec 28', 'scheduled')])],
    jobsWithoutLot: [bJob('j50', 'Job 26-0150', 'Model home cleanup · Not scheduled', 'not_started')],
    percentDone: 25,
  },
  quotes: [{ id: 'q1', number: 'Q-2041', status: 'sent', href: '/proposals/q1' }, { id: 'q2', number: 'Q-2044', status: 'draft', href: '/proposals/q2' }],
  changeOrders: [{ id: 'co1', number: 'CO-001', description: 'Extra pallet of sod, Lot 16', jobId: 'j16' }],
  contacts: [
    { name: 'Mark Ellis', role: 'Super', development: 'Summerfield', phone: '7045550101', email: null },
    { name: 'Dana Price', role: 'Purchasing', development: null, phone: null, email: 'dana@pafford.test' },
    { name: 'AP office', role: 'AP', development: null, phone: null, email: 'ap@pafford.test' },
  ],
  notes: [{ id: 'n1', author: 'Nathan Hall', body: 'Mark wants Lot 16 sod before the walk on the 28th.', at: 'Mon, Dec 21 at 4:12 PM' }],
  ...(money ? { money: { owedCents: 319000, overdueCents: 120000, count: 2, invoices: [{ id: 'i1', number: 'INV-1042', balanceCents: 120000, due: 'Tue, Dec 1', overdue: true }, { id: 'i2', number: 'INV-1057', balanceCents: 199000, due: 'Fri, Jan 1', overdue: false }] } } : {}),
  actions: { quoteHref: '/proposals/builder?opportunity_id=d1', logDealId: 'd1', statement: money, openJobs: money, addLotWork: money },
})
export const HARNESS_BUILDER_PANEL_OWNER = pafford(true)
export const HARNESS_BUILDER_PANEL_CLOSER = pafford(false)

/* ---- Fleet & equipment (2026-12-22) ---------------------------------------------------------------------------------- */
const fleetRow = (o: Record<string, unknown>) => ({
  id: 'f0', name: 'Piece', kind: null, serial: null, notes: null, holderId: null, holderName: null, serviceEveryDays: null, serviceDueOn: null, lastServicedOn: null,
  serviceAssigneeId: null, serviceAssigneeName: null, serviceDue: false, assetKind: null, plate: null, vin: null, registrationExpiresOn: null, insuranceExpiresOn: null,
  odometer: null, hourMeter: null, serviceEveryMiles: null, serviceEveryHours: null, lastServiceOdometer: null, lastServiceHours: null, crewId: null, crewName: null,
  machineItemId: null, status: 'in_shop', why: 'In the shop', dueSoon: false, due: [], openProblems: [], today: null, ...o,
})
export const HARNESS_FLEET = {
  ready: true,
  fleet: true,
  today: '2026-12-22',
  manage: true,
  people: [{ id: 'u1', name: 'Dana Office' }, { id: 'u2', name: 'Juan Rivera' }],
  crews: [{ id: 'c1', name: 'Green Team' }, { id: 'c2', name: 'Blue Team' }],
  machines: [{ id: 'm-mower', name: 'Mower' }, { id: 'm-washer', name: 'Pressure washer' }],
  crewChecks: [{ crewId: 'c1', crewName: 'Green Team', checkedAt: '2026-12-22T12:02:00Z', late: false }, { crewId: 'c2', crewName: 'Blue Team', checkedAt: null, late: true }],
  rows: [
    fleetRow({ id: 'f1', name: 'Truck 3', kind: 'Ford F-250', assetKind: 'vehicle', plate: 'PMX 4471', odometer: 48210, crewId: 'c1', crewName: 'Green Team', status: 'out_on_jobs', why: 'Out on jobs with Green Team', today: 'Lot 14, Oak Ridge · 8:00 AM', due: [{ item: 'service', by: 'miles', due: false, soon: true, text: 'Service at 48,500 mi (now 48,210 mi)' }, { item: 'registration', by: 'date', due: false, soon: false, text: 'Registration expires Apr 30' }], dueSoon: true, serviceEveryMiles: 5000, lastServiceOdometer: 43500, registrationExpiresOn: '2027-04-30', insuranceExpiresOn: '2027-06-01' }),
    fleetRow({ id: 'f2', name: 'Trailer B', assetKind: 'trailer', plate: 'TRL 220', crewId: 'c1', crewName: 'Green Team', status: 'out_on_jobs', why: 'Out on jobs with Green Team', today: 'Lot 14, Oak Ridge · 8:00 AM' }),
    fleetRow({ id: 'f3', name: 'Washer 03', kind: 'Simpson 4200 psi', assetKind: 'machine', hourMeter: 412.5, crewId: 'c2', crewName: 'Blue Team', status: 'out_of_service', why: 'Out of service: pump won’t prime, reported by Blue Team Tue', openProblems: [{ id: 'p1', canUse: false, note: 'pump won’t prime', reportedBy: 'Blue Team', loggedOn: '2026-12-22' }] }),
    fleetRow({ id: 'f4', name: 'Mower 2', kind: 'Scag Turf Tiger', assetKind: 'machine', hourMeter: 96, crewId: 'c1', crewName: 'Green Team', status: 'service_due', why: 'Service at 100 h (now 96 h)', due: [{ item: 'service', by: 'hours', due: true, soon: false, text: 'Service at 100 h (now 96 h)' }], dueSoon: true }),
    fleetRow({ id: 'f5', name: 'Truck 5', kind: 'Chevy Silverado', assetKind: 'vehicle', plate: 'PMX 1290', odometer: 61020, status: 'in_shop', why: 'In the shop' }),
    fleetRow({ id: 'f6', name: 'Blower 4', assetKind: 'machine', holderId: 'u2', holderName: 'Juan Rivera', status: 'needs_attention', why: 'Problem: pull cord sticking, reported by Juan Rivera Mon', openProblems: [{ id: 'p2', canUse: true, note: 'pull cord sticking', reportedBy: 'Juan Rivera', loggedOn: '2026-12-21' }] }),
    fleetRow({ id: 'f7', name: 'Ladder 28 ft', assetKind: 'tool', status: 'in_shop', why: 'In the shop' }),
  ],
}
export const HARNESS_FLEET_LOGS = [
  { id: 'l1', kind: 'problem', loggedOn: '2026-12-22', meter: null, note: 'pump won’t prime', by: 'Blue Team', canUse: false, resolvedAt: null, createdAt: '2026-12-22T13:00:00Z' },
  { id: 'l2', kind: 'service', loggedOn: '2026-11-02', meter: 380, note: 'Pump oil and filter', by: 'Dana Office', canUse: null, resolvedAt: null, createdAt: '2026-11-02T15:00:00Z' },
  { id: 'l3', kind: 'inspection', loggedOn: '2026-10-20', meter: null, note: 'Daily check: all good', by: 'Blue Team', canUse: null, resolvedAt: null, createdAt: '2026-10-20T12:00:00Z' },
]
const crewGear = (o: Record<string, unknown>) => ({ id: 'g', name: 'G', assetKind: 'machine', machineItemId: null, status: 'assigned', why: 'With Green Team', dueSoon: null, asksReading: false, meter: null, ...o })
export const HARNESS_CREW_FLEET = {
  gear: [
    crewGear({ id: 'f1', name: 'Truck 3', assetKind: 'vehicle', asksReading: true, meter: 'miles' }),
    crewGear({ id: 'f2', name: 'Trailer B', assetKind: 'trailer' }),
    crewGear({ id: 'f4', name: 'Mower 2', machineItemId: 'm-mower', dueSoon: 'service in 4 h' }),
    crewGear({ id: 'f8', name: 'Washer 03', machineItemId: 'm-washer', status: 'out_of_service', why: 'Out of service: pump won’t prime, reported by Blue Team Tue' }),
  ],
  checkedAt: null,
  fixed: [],
  needed: [{ itemId: 'm-mower', name: 'mower' }, { itemId: 'm-washer', name: 'pressure washer' }, { itemId: 'm-blower', name: 'blower' }],
}

// Admin → Sisu → Heats / Prizes to hand out / Badges (app/admin/sisu/incentives): GET /api/admin/incentives.
const heat = (id: string, name: string, over: Record<string, unknown>) => ({ id, org_id: 'org-1', created_by: 'u1', name, description: null, trigger_metric: 'inspections_set', threshold: 10, reward_type: 'cash', reward_amount: 250, reward_note: null, eligible_roles: ['setter'], is_public: true, starts_at: '2026-12-01T05:00:00Z', ends_at: '2026-12-31T23:00:00Z', starts_on: '2026-12-01', ends_on: '2026-12-31', status: 'active', ...over })
const badge = (id: string, name: string, over: Record<string, unknown>) => ({ id, org_id: 'org-1', name, description: null, icon_key: 'star', color_hex: '#B45309', criteria_type: 'first_closed_sale', criteria_value: null, is_active: true, sort_order: 1, image_url: null, ...over })
export const HARNESS_ADMIN_INCENTIVES = {
  heats: [
    heat('h1', 'Winter Storm Sprint: most inspections set this month', { description: 'Set the most inspections Monday to Friday. Ties go to the earlier booking.' }),
    heat('h2', 'Gift card for five closed sales', { trigger_metric: 'closed_sales', threshold: 5, reward_type: 'gift_card', reward_amount: 100, status: 'draft', eligible_roles: ['sales_rep', 'sales_manager'] }),
    heat('h3', 'Hat for 300 doors', { trigger_metric: 'doors_knocked', threshold: 300, reward_type: 'prize', reward_amount: null, reward_note: 'Company hat', status: 'completed', starts_at: '2026-11-01T04:00:00Z', ends_at: '2026-11-30T23:00:00Z', starts_on: '2026-11-01', ends_on: '2026-11-30', eligible_roles: [] }),
    heat('h4', 'Old close rate shout-out', { trigger_metric: 'close_rate', threshold: 35.5, reward_type: 'recognition', reward_amount: null, status: 'cancelled', is_public: false }),
  ],
  heatOptions: { canSetMoneyReward: true, metrics: ['inspections_set', 'inspections_sat', 'closed_sales', 'closed_revenue', 'doors_knocked', 'close_rate', 'upgrade_attached'], rewardTypes: ['cash', 'gift_card', 'recognition', 'prize'], prizeItems: [{ id: 'i1', name: 'Company hat' }, { id: 'i2', name: 'Cooler' }] },
  badges: [
    badge('b1', 'First sale', { description: 'Given once, for the first closed sale.' }),
    badge('b2', 'Door machine', { criteria_type: 'doors_knocked_milestone', criteria_value: 300, icon_key: 'door', color_hex: '#1D4ED8' }),
    badge('b3', 'Retired badge with a very long name that has to wrap on a phone', { criteria_type: 'spiff_winner', is_active: false }),
  ],
  users: [{ id: 'u1', full_name: 'Bartholomew Featherstonehaugh-Smythe', role: 'sales_rep' }, { id: 'u2', full_name: 'Jordan Vale', role: 'setter' }],
}
export const HARNESS_HAND_OUT = {
  canMark: true,
  wins: [
    { id: 'a1', who: 'Jordan Vale', what: 'Gift card · $100', detail: 'Amazon gift card from Sam', heat: 'Gift card for five closed sales', won_on: '2026-12-28', paid_at: null, handed_out_on: null, handed_out_by: null, locked: false, note: null },
    { id: 'a2', who: 'Bartholomew Featherstonehaugh-Smythe', what: '$250 Cash', detail: null, heat: 'Winter Storm Sprint: most inspections set this month', won_on: '2026-11-30', paid_at: null, handed_out_on: null, handed_out_by: null, locked: false, note: 'A sale behind this win was cancelled.' },
  ],
}
