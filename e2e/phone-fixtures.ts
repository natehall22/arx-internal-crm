/**
 * Long, realistic data for the phone screens in app/dev-harness/[screen]/phone-screens.tsx and e2e/mobile.spec.ts (the owner's view,
 * long names and addresses, six-figure amounts, 60+ rows). Fictional only.
 */
import { HARNESS_BUILDERS_OWNER, HARNESS_DASHBOARD_CARDS_API, HARNESS_FLEET } from './fixtures'

export const LONG_NAMES = ['Bartholomew Featherstonehaugh-Vanderbilt', 'Hollis Property Management & Restoration LLC', 'Maria-Fernanda de la Cruz Santibañez', 'Dana Whitfield', 'Sam Closer']
export const LONG_ADDRESS = '4400 Very Long Boulevard Name Extension, Suite 200, Mooresville NC 28117'
const LONG_NOTE = 'Gate code 4471, park on the street, the dog is friendly but loud and the back fence latch sticks when it rains'
const many = <T,>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))
const name = (i: number) => LONG_NAMES[i % LONG_NAMES.length]

export const PHONE_INVENTORY = {
  ready: true,
  vendors: [{ id: 'v1', name: 'Piedmont Professional Landscape & Irrigation Supply' }],
  rows: many(62, (i) => ({ id: `inv${i}`, name: i % 3 === 0 ? 'Commercial-grade slow release fertilizer 24-0-11 with iron, 50 lb bag' : `Trimmer line ${i}`, unit: i % 3 === 0 ? 'bag' : 'each', onHand: i === 1 ? 125000 : i % 9, lowAt: 3, reorderQty: 12, defaultVendorId: 'v1', defaultVendorName: 'Piedmont Professional Landscape & Irrigation Supply', notes: null, low: i % 4 === 0, orderQty: 12 })),
}

export const PHONE_PRICEBOOK = many(60, (i) => ({
  id: `item${i}`, category: ['roofing', 'gutters and downspouts', 'repairs'][i % 3], name: i % 4 === 0 ? 'Architectural shingle roof replacement with synthetic underlayment and ridge vent' : `Item ${i}`,
  description: i % 5 === 0 ? LONG_NOTE : null, type: 'material', unit: 'square', price: i % 7 === 0 ? 'Small $1,250.00 · Medium $12,500.00 · Extra large $125,000.00' : '$128,450.00', labor: i % 2 === 0, taxable: true, imageUrl: null,
}))

export const PHONE_NOTIFICATIONS = many(40, (i) => ({
  id: `n${i}`, type: i % 3 === 0 ? 'inspection_outcome' : 'thread_mention', title: i % 2 === 0 ? `${name(i)} mentioned you on ${LONG_ADDRESS}` : 'New inspection outcome: Sale', body: i % 2 === 0 ? LONG_NOTE : null,
  data: { outcome: 'sale', lead_id: 'l1', opportunity_id: 'o1' }, link_url: '/customers', created_at: '2026-10-19T12:00:00Z', read_at: i < 12 ? null : '2026-10-20T12:00:00Z',
}))

export const PHONE_SUB_COMPANY = 'Queen City Seamless Gutter & Exterior Specialists LLC'
export const PHONE_SUB_JOBS = many(30, (i) => ({
  id: `sj${i}`, job_number: `26-0${140 + i}`, job_type: i % 2 ? 'roofing' : 'siding', status: ['scheduled', 'in_progress', 'complete'][i % 3], address_text: LONG_ADDRESS, scheduled_date: '2026-11-13', scheduled_time_start: '07:30', estimated_duration_hours: 12,
  customer_name: name(i), customer_phone: '(704) 555-0100', scope_of_work: LONG_NOTE, product_summary: 'IKO Dynasty Granite Black, 42 squares',
}))
export const PHONE_SUB_JOB = {
  ...PHONE_SUB_JOBS[0], scheduled_time_end: '17:00', permit_required: true, permit_number: 'BLD-2026-000184726-RES', permit_status: 'approved', special_instructions: LONG_NOTE, job_packet_pdf_path: null,
  line_items: many(8, (i) => ({ id: `li${i}`, name: 'Architectural shingle roof replacement with synthetic underlayment', description: LONG_NOTE, category: 'roofing', quantity: 42.5, unit: 'square' })),
  notes: [{ id: 'n1', note: LONG_NOTE, created_at: '2026-10-19T12:00:00Z' }], files: [],
}
export const PHONE_SUB_WORK_ORDERS = many(30, (i) => ({
  id: `wo${i}`, work_order_number: `WO-26-${1000 + i}`, work_order_type: 'repair', status: ['pending', 'assigned', 'scheduled', 'in_progress', 'completed'][i % 5], priority: i % 4 === 0 ? 'urgent' : 'normal', title: 'Replace damaged ridge cap and reseal every pipe boot on the rear slope', description: LONG_NOTE,
  full_address: LONG_ADDRESS, scheduled_date: '2026-11-13', scheduled_time_start: '07:30', estimated_hours: 6, materials: null, completion_notes: null, sub_completion_notes: null, completed_at: null, job_id: null, customer_name: name(i), customer_phone: '(704) 555-0100', photo_counts: { work_done: 3, cleanup: 1 },
}))

export const PHONE_WORK_ORDER = {
  id: 'wo1', work_order_number: 'WO-26-001284', work_order_type: 'repair', status: 'scheduled', priority: 'high', title: 'Replace damaged ridge cap and reseal every pipe boot on the rear slope', description: LONG_NOTE, scope_of_work: LONG_NOTE, address: '4400 Very Long Boulevard Name Extension, Suite 200', city: 'Mooresville', state: 'NC', zip: '28117',
  scheduled_date: '2026-11-13', scheduled_time_start: '07:30', estimated_hours: 6, materials: [], completed_at: null, completion_notes: null, created_at: '2026-10-19T12:00:00Z', projects: { id: 'p1', address_text: LONG_ADDRESS }, customers: { id: 'c1', name: LONG_NAMES[1], phone: '(704) 555-0100' },
  assigned_user: { id: 'u1', full_name: LONG_NAMES[2], email: 'maria.fernanda.de.la.cruz@example.test' }, assigned_sub: { id: 's1', company_name: PHONE_SUB_COMPANY, contact_name: LONG_NAMES[0], phone: '(704) 555-0111' }, created_by_user: { full_name: LONG_NAMES[0] },
}
export const PHONE_NEW_WORK_ORDER = {
  customers: [{ id: 'c1', name: LONG_NAMES[1], address_text: LONG_ADDRESS }], projects: [{ id: 'p1', address_text: LONG_ADDRESS, customer_id: 'c1' }], users: [{ id: 'u1', full_name: LONG_NAMES[0], role: 'field_tech' }], today: '2026-12-28', subs: [{ papers: { insurance_expiry: '2026-12-01', workers_comp_expiry: '2026-12-15', license_expiry: null }, id: 's1', company_name: PHONE_SUB_COMPANY, contact_name: LONG_NAMES[2], services: ['gutters'] }],
}

const periods = many(30, (i) => ({ id: `pp${i}`, period_label: `Week of October ${(i % 27) + 1} to November ${(i % 27) + 1}, 2026`, cutoff_at: '2026-10-25T23:59:00Z', lock_at: '2026-10-28T23:59:00Z', scheduled_pay_date: '2026-10-30', status: ['open', 'locked', 'paid'][i % 3], locked_at: i % 3 ? '2026-10-28T23:59:00Z' : null, paid_at: i % 3 === 2 ? '2026-10-30T12:00:00Z' : null }))
const people = many(24, (i) => ({ id: `u${i}`, full_name: name(i), email: `person.with.a.long.address${i}@example.test`, role: ['closer', 'setter', 'regional_manager', 'field_tech'][i % 4], active: true }))
const subs = many(20, (i) => ({ id: `s${i}`, company_name: i % 2 ? PHONE_SUB_COMPANY : `Crew ${i}`, contact_name: name(i), phone: '(704) 555-0100', email: `scheduling.department${i}@queencityseamlessgutter.example.test`, scheduling_email: null, scheduling_calendar_id: null, calendar_share_verified_at: null, services: ['roofing', 'gutters', 'siding'], active: i % 7 !== 6, portal_access_enabled: i % 3 === 0, rating: 5, created_at: '2026-01-01T12:00:00Z' }))
const teams = many(8, (i) => ({ id: `t${i}`, name: i % 2 ? 'Charlotte North and Lake Norman door-to-door team' : `Team ${i}`, region_id: 'r1', manager_user_id: 'u0', manager: { id: 'u0', full_name: LONG_NAMES[0] }, region: { id: 'r1', name: 'Greater Charlotte and the Upstate' }, members: people.slice(0, 6), member_count: 6 }))

export const PHONE_FLEET = {
  ...HARNESS_FLEET,
  rows: many(63, (i) => ({ ...HARNESS_FLEET.rows[i % HARNESS_FLEET.rows.length], id: `f${i}`, name: i % 3 === 0 ? 'Ford F-350 crew cab dump body with the long ladder rack' : `Truck ${i}` })),
}
export const PHONE_BUILDERS = { ...HARNESS_BUILDERS_OWNER, builders: many(60, (i) => ({ ...HARNESS_BUILDERS_OWNER.builders[i % 4], id: `b${i}`, name: name(i), owes: { owedCents: 128450000, overdueCents: 120000, count: 12 } })) }

export const PHONE_REVIEWS = many(8, (i) => ({ jobId: `rv${i}`, jobNumber: `26-0${210 + i}`, customerName: name(i), address: LONG_ADDRESS, completedAt: '2026-10-12T15:00:00Z', repName: LONG_NAMES[4], ageDays: 3 + i }))

/** GET answers for the phone screens' own /api calls, by exact path. */
/** The single project page (components/projects/ProjectDetailView), every card showing. */
export const PHONE_PROJECT = {
  project: {
    id: 'p1', customer_id: 'c1', customers: { name: LONG_NAMES[1] }, leads: null, address_text: LONG_ADDRESS, status: 'open', roof_squares: 128.4, siding_squares: 42, vents_count: 14, layers: 2, total_windows: 36,
    windows_by_type: { double_hung_vinyl_with_grids_between_the_glass: 24, picture: 12 }, notes: LONG_NOTE, sold_roof_squares: 128.4, scope_of_work: LONG_NOTE, product_summary: 'IKO Dynasty Granite Black architectural shingle with ridge vent', permits_status: 'Approved BLD-2026-000184726-RES', install_date: '2026-11-13', ops_notes: LONG_NOTE,
  },
  productionJob: { id: 'j1', job_number: '26-0141', sale_amount: 1230684, status: 'scheduled' },
  profile: { role: 'owner', full_name: LONG_NAMES[0] },
  showOpsJobLinks: true, canViewJobBilling: true, reviewEligible: false, canEditProjectAddress: true, suggestedSendToOpsSale: 1230684, projectReviewStored: null, tradeNames: 'Roofing, Siding, Gutters and downspouts, Windows',
  showPayrollAttribution: { opportunity_id: 'o1', setter_user_id: 'u1', closer_user_id: 'u2', setter_name: LONG_NAMES[2], closer_name: LONG_NAMES[0] }, canEditPayrollAttribution: true,
  installationAgreement: { pdf_url: 'contracts/a.pdf' }, agreementLabel: 'Roofing & Exterior Installation Agreement',
  originalContract: { id: 'ct1', created_at: '2026-10-19T12:00:00Z', payment_method: 'finance' }, currentContractTotal: 1230684, amountCollected: 615342,
  changeOrders: many(3, (i) => ({ id: `co${i}`, co_number: `CO-${i + 1}`, signed_at: '2026-10-21T12:00:00Z', customer_signed_at: i ? '2026-10-21T12:00:00Z' : null, updated_total: 1230684, pdf_url: null, pdf_storage_path: 'co/a.pdf', status: i ? 'completed' : 'pending_customer', signing_token: 't' })),
  customerName: LONG_NAMES[1], customerEmail: 'accounts.payable@hollis-property-management-and-restoration.example.test',
  activities: many(62, (i) => ({ id: `a${i}`, users: { full_name: name(i) }, created_at: '2026-10-19T12:00:00Z', type: 'status_change', body: i % 2 ? LONG_NOTE : `Status changed: Sold to Scheduled for ${LONG_ADDRESS}` })),
  files: many(62, (i) => ({ id: `fl${i}`, storage_path: 'files/a.jpg', mime_type: i % 3 ? 'image/jpeg' : 'application/pdf', tag: 'before', file_name: i % 2 ? 'IMG_20261019_rear_slope_damaged_ridge_cap_and_pipe_boot_closeup_0001234.jpeg' : `photo-${i}.jpg` })),
}

const metric = (actual: number, projectedTotal: number, goal: number) => ({ actual, projectedTotal, goal, gapToGoal: projectedTotal - goal })
const range = (start: string, end: string) => ({
  rangeStart: start, rangeEnd: end, goalCoverage: { months: ['2026-10'], monthsMissingGoal: [], partialMonths: [] },
  weeklyTrend: many(8, (i) => ({ weekStart: `2026-10-${String(i + 1).padStart(2, '0')}`, sets: 40 + i, sits: 30 + i, sales: 12 + i })),
  metrics: { doors: metric(12480, 18400, 20000), sets: metric(420, 610, 650), sits: metric(300, 440, 500), sales: metric(96, 141, 160), revenueSigned: metric(1230684, 1894220, 2100000), revenueCollected: metric(615342, 947110, 1050000) },
  assumptions: [{ key: 'setToSit', label: 'Set to sit', value: 0.71, sampleSize: 1240, window: 'last 90 days', kind: 'rate', note: LONG_NOTE }],
})
const GOAL = { doors_target: 20000, sets_target: 650, sits_target: 500, sales_target: 160, revenue_target: 2100000, notes: LONG_NOTE, updated_at: '2026-10-19T12:00:00Z', updater: { full_name: LONG_NAMES[0] } }

const PHONE_STATEMENT = {
  period: { id: 'p0', label: 'Week of October 19', startAt: '2026-10-19T04:00:00Z', endAt: '2026-10-26T04:00:00Z', payDate: '2026-10-30', status: 'open' },
  rep: { id: 'u0', name: LONG_NAMES[0] },
  deals: many(60, (i) => ({ jobId: `j${i}`, role: 'closer', customerName: name(i), jobNumber: `26-0${140 + i}`, address: LONG_ADDRESS, holdStatus: 'ready', ntpDate: '2026-10-12', installDate: '2026-10-20', commissionableAmount: 1230684, revenueCommission: 123068.4, premierPricingCommission: 1500, overrideAmount: null, dealTotal: 124568.4 })),
  periodUnits: { total: 4200, components: [{ unitType: 'sit', label: 'Sits', count: 42, rate: 50, amount: 2100 }, { unitType: 'sale', label: 'Sales', count: 21, rate: 100, amount: 2100 }], lines: many(8, (i) => ({ unitType: 'sit', opportunityId: `o${i}`, contractId: null, customerName: name(i), payTypeLabel: 'Sit pay', eventDate: '2026-10-20', amount: 50 })) },
  hourly: { regularHours: 40, overtimeHours: 6, hourlyRate: 22.5, regularEarnings: 900, overtimeEarnings: 202.5, total: 1102.5, notes: LONG_NOTE },
  totals: { netPayout: 1230684, grossCommission: 1230684, hourlyEarnings: 1102.5, periodUnitEarnings: 4200, bonusEarnings: 500, adjustments: 0, chargebacksApplied: 250, hasDeficit: false },
  chargebacks: [{ chargebackId: 'c1', jobLabel: LONG_ADDRESS, reason: LONG_NOTE, appliedAmount: 250 }], bonuses: [{ id: 'b1', description: LONG_NOTE, bonusType: 'spiff', amount: 500 }], adjustments: [],
}
const PHONE_HOURS = {
  period: { id: 'p0', period_label: 'Week of October 19', status: 'open', scheduled_pay_date: '2026-10-30' }, readOnly: false,
  rows: many(62, (i) => ({ user_id: `u${i}`, full_name: name(i), role: 'inside_sales', plan_name: 'Hourly plus sit and sale pay for inside sales', plan_type: 'hybrid', hourly_rate: 22.5, regular_hours: 40, overtime_hours: 6, hourly_earnings: 1102.5, notes: null })),
}

const PHONE_REPS = many(62, (i) => ({ user_id: `u${i}`, full_name: name(i), role: 'field_marketer', doors_knocked: [460, 250, 80][i % 3], inspections_set: [5, 3, 0][i % 3], doors_goal: i % 4 === 3 ? null : 500, inspections_goal: i % 4 === 3 ? null : 6, sales_goal: null, doors_pct: i % 4 === 3 ? null : [92, 50, 16][i % 3], inspections_pct: i % 4 === 3 ? null : [83, 50, 0][i % 3], on_pace_doors: i % 4 === 3 ? null : i % 3 === 0, on_pace_inspections: i % 4 === 3 ? null : i % 3 === 0 }))

const PHONE_CAMPAIGNS = many(60, (i) => ({ id: `cm${i}`, name: i % 2 ? 'Spring roof replacement search campaign for Cabarrus and Rowan counties' : `Campaign ${i}`, description: i % 3 ? LONG_NOTE : null, source_type: 'google_ads', channel: 'inbound', budget: 1230684, spent: 615342, utm_source: null, utm_medium: null, utm_campaign: null, google_campaign_id: null, facebook_campaign_id: null, is_active: i % 4 !== 0, start_date: null, end_date: null, total_leads: 1240, total_appointments: 0, total_sales: 0, total_revenue: 0, cost_per_lead: 496.2, created_at: '2026-10-19T12:00:00Z' }))
const PHONE_SOURCES = many(12, (i) => ({ id: `src${i}`, name: i % 2 ? 'Website contact form on the storm damage landing page' : `Source ${i}`, source_type: 'google_ads', webhook_token: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', webhook_enabled: true, default_campaign_id: null, auto_assign_user_id: null, service_options: [], public_form: false, form_daily_cap: null, is_active: true, total_leads_received: 1240, last_lead_at: '2026-10-19T12:00:00Z', campaigns: { id: 'cm1', name: PHONE_CAMPAIGNS[1].name }, auto_assign_user: { id: 'u0', full_name: LONG_NAMES[0], email: 'a@example.test' } }))

const PHONE_PERMS = many(30, (i) => ({ id: `pm${i}`, name: `perm_${i}`, display_name: i % 2 ? 'See every customer, job and money total in the company' : `Permission ${i}`, description: i % 3 ? LONG_NOTE : undefined, category: ['Leads', 'Opportunities', 'Scheduling'][i % 3] }))
const PHONE_PRESETS = many(12, (i) => ({ id: `ps${i}`, name: i % 2 ? 'Regional production and warranty coordinator' : `Preset ${i}`, description: LONG_NOTE, base_role: 'regional_manager', color: 'blue', is_system: i % 3 === 0, sort_order: i, preset_permissions: PHONE_PERMS.slice(0, 14).map((p) => ({ permission_id: p.id, permissions: p })) }))
const PHONE_TYPES = many(60, (i) => ({ id: `rt${i}`, name: i % 2 ? 'Architectural shingle replacement with synthetic underlayment' : `Service ${i}`, pricing_unit: ['square', 'sqft', 'lf'][i % 3], unit_price: 1230684, material_cost: 615342, labor_cost: 207000, profit_margin_percent: 35, default_warranty_years: 25, color: '#2563eb', is_default: i === 0 }))
const PHONE_APPTS = many(12, (i) => ({ id: `at${i}`, name: i % 2 ? 'Full exterior inspection with drone photos and attic check' : `Type ${i}`, duration_minutes: 90, buffer_after_minutes: 30, color: '#3b82f6', description: i % 3 ? LONG_NOTE : null, category: ['inspection', 'close', 'other'][i % 3], active: i % 4 > 1, sort_order: i }))

export const PHONE_API: Record<string, unknown> = {
  '/api/admin/presets': { permissions: PHONE_PERMS, presets: PHONE_PRESETS },
  '/api/admin/roofing-types': { roofingTypes: PHONE_TYPES },
  '/api/admin/scheduling': { teams: many(5, (i) => ({ id: `t${i}`, name: i % 2 ? 'Greater Charlotte and the Upstate closers' : `Team ${i}` })) },
  '/api/admin/appointment-types': { appointmentTypes: PHONE_APPTS },
  '/api/campaigns': { campaigns: PHONE_CAMPAIGNS },
  '/api/lead-sources': { leadSources: PHONE_SOURCES },
  '/api/admin/sisu/accountability': { accountability: PHONE_REPS, summary: { total_reps: 62, on_pace_doors: 16, on_pace_inspections: 16, reps_with_door_goal: 47, reps_with_insp_goal: 47, needs_attention: 31, close_to_goal: 16 } },
  '/api/commissions/statement': PHONE_STATEMENT,
  '/api/admin/payroll/p0/hours': PHONE_HOURS,
  '/api/admin/payroll/undefined/hours': PHONE_HOURS,
  '/api/admin/goals/scorecard': {
    kpis: ['Doors knocked', 'Inspections set', 'Inspections sat', 'Sales', 'Revenue sold', 'Cash collected', 'Gross profit', 'Net profit after commissions'].map((label, i) => ({ key: `k${i}`, label, value: i > 3 ? 1230684 : 12480, goal: i > 3 ? 2100000 : 20000, attainmentPct: [104, 82, 41, null][i % 4], format: i > 3 ? 'currency' : 'integer' })),
    funnel: ['Doors', 'Sets', 'Sits', 'Sales'].map((label, i) => ({ key: `f${i}`, label, value: 12480 >> (i * 2), conversionFromPrevious: i ? 0.25 : null, trailing90Conversion: i ? 0.31 : null })),
    channels: ['Door to door canvassing', 'Referral partners and past customers', 'Google Local Services Ads', 'Website'].map((label, i) => ({ channel: `c${i}`, label, sets: 420, sales: 96, revenue: 1230684 })),
    channelFootnote: 'Channel comes from the lead source on each opportunity.', dataQuality: { jobsMissingCostData: 14, jobsInMonth: 62, commissionError: false, jobsNotPriced: 3 },
  },
  '/api/admin/goals': { goal: GOAL },
  '/api/admin/goals/forecast': { forecast: range('2026-10-01', '2026-10-31'), compare: range('2026-07-01', '2026-09-30'), deltas: { doors: 1200, sets: -40, sits: 12, sales: 9, revenueSigned: 184220, revenueCollected: -92110 } },
  '/api/ops/jobs/j1/payments': { payments: [], collected_cents: 61534200, collected_dollars: 615342, sale_amount_cents: 123068400, sale_amount_dollars: 1230684, remaining_cents: 61534200, remaining_dollars: 615342, payment_count: 3, paid_in_full: false, paid_by_payments: false },
  '/api/ops/jobs/j1/notes': { notes: many(10, (i) => ({ id: `jn${i}`, note: LONG_NOTE, created_at: '2026-10-19T12:00:00Z', is_internal: i % 2 === 0, users: { full_name: name(i) }, author_name: name(i) })) },
  '/api/notifications': { notifications: PHONE_NOTIFICATIONS },
  '/api/settings': { profile: { role: 'owner', full_name: LONG_NAMES[0], isOwner: true }, aiConnector: { address: 'https://very-long-company-name.example.test/api/mcp', companyName: LONG_NAMES[1] }, userSettings: null },
  '/api/admin/payroll/periods': { periods },
  '/api/admin/payroll/consultants': { consultants: people },
  '/api/commissions/team-members': { members: people },
  '/api/commissions/periods': { periods },
  '/api/admin/financing-programs': { programs: many(12, (i) => ({ id: `f${i}`, lender_name: i % 2 ? 'Sunlight Financial Home Improvement Lending' : 'Hearth', financing_rate: 9.99, term_months: 144, dealer_fee_percent: 24.5, sort_order: i, active: i % 5 !== 4 })) },
  '/api/admin/subs': { subs, orgId: 'org-1' },
  '/api/admin/subs/papers': {
    on: true, today: '2026-12-28', block: false, canSetBlock: true,
    rows: subs.map((x, i) => ({
      id: x.id, name: x.company_name, ours: i === 2, license_number: i % 2 ? 'NC-L.88123' : null, license_expiry: null, w9_on_file: i % 5 !== 4,
      insurance_expiry: ['2027-08-01', '2026-12-01', null, '2027-01-09', null][i % 5], workers_comp_expiry: ['2027-08-01', '2026-11-20', null, '2027-06-30', null][i % 5],
      files: i % 5 === 1 ? [
        { id: `${x.id}-p1`, kind: 'insurance', filename: `Certificate_of_liability_insurance_2026_${x.company_name.replace(/[^A-Za-z0-9]+/g, '_')}_final_signed.pdf`, created_at: '2026-01-04T15:00:00Z', by: LONG_NAMES[0] },
        { id: null, kind: 'w9', filename: 'W-9', created_at: '2026-01-04T15:00:00Z', by: null },
      ] : [],
    })),
  },
  '/api/admin/crews': { crews: many(10, (i) => ({ id: `c${i}`, name: i % 2 ? 'Charlotte North repair and warranty crew' : `Crew ${i}`, crew_type: 'roofing', foreman_user_id: 'u0', members: ['u1', 'u2'], color: '#2563eb', phone: '(704) 555-0100', daily_capacity: 2, active: true, notes: LONG_NOTE, created_at: '2026-01-01T12:00:00Z' })), users: people, orgId: 'org-1' },
  '/api/admin/dashboard-settings': { profile: { org_id: 'o1' }, regions: [{ id: 'r1', name: 'Greater Charlotte and the Upstate' }], teams: [{ id: 't1', name: 'Closers', regions: { name: 'Charlotte' } }] },
  // The classic dashboard with role dashboards off: every section of Dashboard settings is drawn.
  '/api/admin/dashboard-cards': { ...HARNESS_DASHBOARD_CARDS_API, mode: 'classic', editingMode: 'classic', canBuildCards: true, roles: { roleDashboards: false, ownerGoalType: 'both', salesGoalType: 'both' }, canSwitchRoles: true, canEditRoleGoals: false },
  '/api/admin/setter-ramp': { enrollments: [{ id: 'e1', org_id: 'o1', user_id: 'u1', enrolled_by: null, start_date: '2026-10-05', status: 'active', notes: null, created_at: '2026-10-01T12:00:00Z', updated_at: '2026-10-01T12:00:00Z', users: { id: 'u1', full_name: 'Maria-Fernanda de la Cruz Santiba\u00f1ez', role: 'setter' }, weekly_status: [{ id: 'w1', week_number: 1, week_starts_at: '2026-10-11T04:00:00Z', week_ends_at: '2026-10-18T04:00:00Z', doors_knocked: 212, appointments_set: 3, rolling_avg_appointments: null, gate_passed: true, gate_passed_at: null, commission_total: 320, floor_amount: 500, payout_source: 'floor', payroll_period_id: null, bonus_registered: false }] }] },
  '/api/admin/comp-rates': { today: '2026-10-22', current: { inspectionRate: 2, managerOverrideRate: 3, selfGenRate: 1 }, history: [] },
  '/api/admin/data': { compPlans: many(6, (i) => ({ id: `cp${i}`, name: i % 2 ? 'Senior closer with a long plan name' : `Plan ${i}`, description: LONG_NOTE, is_active: i !== 5, plan_type: 'percentage', plan_purpose: 'primary_sales', base_percentage: 7.5, applicable_roles: ['sales_rep'], volume_tiers: [] })), teams, regions: many(5, (i) => ({ id: `r${i}`, name: i % 2 ? 'Greater Charlotte and the Upstate' : `Region ${i}`, teams: teams.slice(0, 3) })) },
  '/api/admin/roles': { permissions: [], roles: many(8, (i) => ({ id: `ro${i}`, name: `role_${i}`, display_name: i % 2 ? 'Regional production and warranty coordinator' : `Role ${i}`, description: LONG_NOTE, is_system: i < 3, permissions: [], user_count: 12 })) },
  '/api/admin/money-access': { people: people.map((p, i) => ({ id: p.id, name: p.full_name, role: p.role, isOwner: i === 0, financials: { effective: i % 2 === 0, mode: 'default' }, moneyRecord: { effective: i % 3 === 0, mode: 'default' } })) },
}
