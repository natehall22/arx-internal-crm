/** @jest-environment node */
/** The 2026-12-28 walkthrough, the two server pages: the profit tracker's stage + payment words, and who gets "New quote" on a lead. */
let mockDb: any
let mockProfile: any
const mockAuth = async () => ({ profile: mockProfile, authUser: { id: mockProfile.id } })
jest.mock('@/lib/auth', () => ({ requireAuth: () => mockAuth(), requireAuthApi: () => mockAuth() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined, unstable_cache: (f: unknown) => f }))
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: async () => null }))
jest.mock('react', () => ({ ...jest.requireActual('react'), cache: (f: unknown) => f }))
jest.mock('@/lib/financials-access', () => ({ ...jest.requireActual('@/lib/financials-access'), canSeeFinancials: async () => true }))
jest.mock('@/lib/job-commission-actual', () => ({
  ...jest.requireActual('@/lib/job-commission-actual-shared'),
  loadJobCommissions: async () => new Map(),
}))

import TrackerPage from '@/app/admin/job-profit-tracker/page'
import LeadView from '@/app/leads/[id]/LeadView'
import { NewQuoteButton } from '@/components/leads/LeadMore'
import JobProfitTable from '@/components/admin/JobProfitTable'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

/** The first element of this component anywhere in the page's element tree. */
function find(node: any, type: unknown, seen = new Set<unknown>()): any {
  if (!node || typeof node !== 'object' || seen.has(node)) return null
  seen.add(node)
  if (node.type === type) return node
  for (const v of Array.isArray(node) ? node : Object.values(node.props ?? {})) {
    const hit = find(v, type, seen)
    if (hit) return hit
  }
  return null
}

beforeEach(() => {
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

it('profit tracker: the stage is the job’s own, the payment is said beside it, the filter value is unchanged', async () => {
  mockProfile = { id: 'me', org_id: 'o', role: 'admin', custom_role_id: null, category_limit: null }
  const job = (id: string, status: string, extra: object = {}) => ({ id, org_id: 'o', job_number: id, status, sale_amount: 1000, sale_date: '2026-12-01', customer: { name: 'Cedar Homes' }, ...extra })
  mockDb = createFakeDb({
    orgs: [{ id: 'o', settings: {} }],
    production_jobs: [job('part-done', 'complete'), job('prepaid', 'scheduled', { scheduled_date: '2027-01-05' }), job('to-book', 'sold'), job('held', 'on_hold'), job('gone', 'cancelled')],
    job_payments: [{ job_id: 'part-done', amount_cents: 40000 }, { job_id: 'prepaid', amount_cents: 100000 }],
    job_cost_lines: [], job_invoices: [],
  })
  const rows = find(await TrackerPage({ searchParams: {} }), JobProfitTable).props.rows
  expect(Object.fromEntries(rows.map((r: any) => [r.id, [r.stage, r.payment, r.status]]))).toEqual({
    'part-done': ['To collect', 'Partially paid', 'Deposit Received'],
    prepaid: ['Scheduled', 'Paid in full', 'Reconciled & Closed'],
    'to-book': ['Sold / To schedule', 'Unpaid', 'Sold'],
    held: ['On hold', 'Unpaid', 'On Hold'],
    gone: ['Cancelled', null, 'Cancelled'],
  })
  expect(rows[0].customerName).toBe('Cedar Homes')
})

it('profit tracker for accounting: read-only, with no link back to Settings (which they cannot open)', async () => {
  const open = async (role: string) => {
    mockProfile = { id: 'me', org_id: 'o', role, custom_role_id: null, category_limit: null }
    mockDb = createFakeDb({ orgs: [{ id: 'o', settings: {} }], production_jobs: [], permission_denials: [], user_permissions: [{ user_id: 'me', permission: { name: 'reports:financials' } }] })
    const page = await TrackerPage({ searchParams: {} })
    return [find(page, JobProfitTable).props.canApprove, !!find(page, SettingsBackLink)]
  }
  expect(await open('custom')).toEqual([false, false])
  expect(await open('admin')).toEqual([true, true])
})

describe('lead page', () => {
  const page = async (role: string, opportunities: Array<Record<string, unknown>> = [], closer: string | null = 'me', superAdmin = false, status = 'new') => {
    mockProfile = { id: 'me', org_id: 'o', role, custom_role_id: null, category_limit: null, is_super_admin: superAdmin }
    mockDb = createFakeDb({
      orgs: [{ id: 'o', settings: {} }],
      users: [{ id: 'me', org_id: 'o', role, full_name: 'Me', active: true }],
      leads: [{ id: 'l', org_id: 'o', owner_user_id: 'me', closer_user_id: closer, status, source: 'referral', homeowner_name: 'Pat', phone: '1', address_text: '9 Oak' }],
      opportunities,
      activities: [], files: [], inspection_status_updates: [], scheduled_appointments: [], custom_roles: [], role_permissions: [], user_permissions: [], permission_denials: [],
    }, { rpc: { my_lead_ids: (a: any) => a.p_ids } })
    return find(await LeadView({ params: { id: 'l' } }), NewQuoteButton)
  }
  it('the lead’s own closer gets New quote', async () => {
    expect((await page('sales_rep'))?.props).toMatchObject({ leadId: 'l', customerAddress: '9 Oak', hasPlace: true })
  })
  it('with no closer, only a sales person (the tap would make them the closer)', async () => {
    expect(await page('sales_rep', [], null)).not.toBeNull()
    expect(await page('sales_manager', [], null)).not.toBeNull()
    for (const role of ['admin', 'operations']) expect(await page(role, [], null)).toBeNull()
  })
  it('an owner sells: on every lead that can take a quote, whoever its closer is', async () => {
    for (const closer of ['me', 'other', null]) {
      expect(await page('admin', [], closer, true)).not.toBeNull()
      expect(await page('owner', [], closer)).not.toBeNull()
    }
    expect(await page('admin', [], 'other', true, 'lost')).toBeNull()
    expect(await page('admin', [{ id: 'd', org_id: 'o', lead_id: 'l', status: 'open' }], 'other', true)).toBeNull()
  })
  it('never for somebody else’s lead, to a setter, or once there is a deal', async () => {
    expect(await page('admin', [], 'other')).toBeNull()
    expect(await page('sales_manager', [], 'other')).toBeNull()
    expect(await page('setter')).toBeNull()
    expect(await page('setter', [], null)).toBeNull()
    expect(await page('admin', [{ id: 'd', org_id: 'o', lead_id: 'l', status: 'open' }])).toBeNull()
  })
})
