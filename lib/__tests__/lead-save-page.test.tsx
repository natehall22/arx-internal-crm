/** @jest-environment node */
/**
 * The lead page's OWN save (`updateLead` inside LeadView), run for real against the fake db: what a save may do to the credit on the lead's
 * deals, projects, jobs and booked visits. The helper it uses has its own tests in lead-credit-sync.test.ts.
 */
let mockDb: any
let mockProfile: any
const mockAuth = async () => ({ profile: mockProfile, authUser: { id: mockProfile.id } })
jest.mock('@/lib/auth', () => ({ requireAuth: () => mockAuth(), requireAuthApi: () => mockAuth() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined, unstable_cache: (f: unknown) => f }))
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: async () => null }))
jest.mock('@/lib/setter-email', () => ({ ...jest.requireActual('@/lib/setter-email'), sendSetterEmail: async () => true }))
jest.mock('@/lib/lead-map-pin', () => ({ ensureLeadHasMapPinOrThrow: async () => ({ lat: 1, lng: 2 }) }))
jest.mock('react', () => ({ ...jest.requireActual('react'), cache: (f: unknown) => f }))

import LeadView from '@/app/leads/[id]/LeadView'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

/** The server action with this name, wherever the page's element tree passes it. */
function findAction(node: any, name: string, seen = new Set<unknown>()): ((fd: FormData) => Promise<void>) | null {
  if (!node || typeof node !== 'object' || seen.has(node)) return null
  seen.add(node)
  for (const v of Array.isArray(node) ? node : Object.values(node.props ?? {})) {
    if (typeof v === 'function' && v.name === name) return v as (fd: FormData) => Promise<void>
    const hit = findAction(v, name, seen)
    if (hit) return hit
  }
  return null
}

const deal = (id: string, setter: string, closer: string) => ({ id, org_id: 'o', lead_id: 'l', customer_id: 'c', setter_user_id: setter, owner_user_id: closer, status: 'open' })

/** One lead (s1 / c1) with an open deal that matches it, an open deal set differently by hand, and a signed deal with other people. */
function seed() {
  mockDb = createFakeDb(
    {
      orgs: [{ id: 'o', settings: {}, name: 'ARX' }],
      users: ['s1', 's2', 'c1', 'hs', 'hc', 'me'].map((id) => ({ id, org_id: 'o', full_name: id, active: true, role: 'sales_rep', email: `${id}@example.com` })),
      custom_roles: [],
      leads: [{ id: 'l', org_id: 'o', owner_user_id: 's1', closer_user_id: 'c1', status: 'contacted', source: 'canvass', homeowner_name: 'Pat', phone: '1', address_text: '9 Oak', canvass_notes: null }],
      opportunities: [deal('open', 's1', 'c1'), deal('hand', 'hs', 'hc'), deal('signed', 'hs', 'hc')],
      projects: [
        { id: 'p-open', org_id: 'o', lead_id: 'l', opportunity_id: 'open', owner_user_id: 'c1' },
        { id: 'p-signed', org_id: 'o', lead_id: 'l', opportunity_id: 'signed', owner_user_id: 'hc' },
      ],
      production_jobs: [{ id: 'j', org_id: 'o', project_id: 'p-signed', status: 'sold', salesperson_id: 'hc' }],
      order_form_contracts: [{ id: 'k', org_id: 'o', opportunity_id: 'signed', status: 'completed', agreement_type: 'installation' }],
      scheduled_appointments: [{ id: 'v-signed', org_id: 'o', lead_id: 'l', opportunity_id: 'signed', appointment_type: 'inspection', status: 'scheduled', closer_user_id: 'hc', canvasser_user_id: 'hs' }],
      pending_status_prompts: [],
      activities: [],
      customers: [{ id: 'c', org_id: 'o', name: 'Pat' }],
    },
    { rpc: { my_lead_ids: (a: any) => a.p_ids } }
  )
}

const OWNER = { role: 'admin', is_super_admin: true }
const CLOSER = { role: 'sales_rep', is_super_admin: false }

/** Open the page as this person, let `meanwhile` happen while the form is open, then save it. */
async function save(who: object, form: Record<string, string>, meanwhile: object = {}) {
  mockProfile = { id: 'me', org_id: 'o', active: true, custom_role_id: null, category_limit: null, full_name: 'Me', ...who }
  seed()
  const action = findAction(await LeadView({ params: { id: 'l' } } as any), 'updateLead')
  if (!action) throw new Error('updateLead not found on the page')
  Object.assign(mockDb.tables.leads[0], meanwhile)
  const fd = new FormData()
  const opened = { status: 'contacted', source: 'canvass', source_baseline: 'canvass', canvass_disposition: '', canvass_notes: 'hello', owner_user_id: 's1', owner_user_id_baseline: 's1', closer_user_id: 'c1', closer_user_id_baseline: 'c1' }
  for (const [k, v] of Object.entries({ ...opened, ...form })) fd.set(k, v)
  await action(fd)
  const t = mockDb.tables
  return {
    lead: [t.leads[0].owner_user_id, t.leads[0].closer_user_id, t.leads[0].canvass_notes],
    deals: Object.fromEntries(t.opportunities.map((d: any) => [d.id, [d.setter_user_id, d.owner_user_id]])),
    projects: Object.fromEntries(t.projects.map((p: any) => [p.id, p.owner_user_id])),
    salesperson: t.production_jobs[0].salesperson_id,
    signedVisit: [t.scheduled_appointments[0].canvasser_user_id, t.scheduled_appointments[0].closer_user_id],
  }
}

const SIGNED_UNTOUCHED = { salesperson: 'hc', signedVisit: ['hs', 'hc'] }

describe('saving the lead page', () => {
  beforeEach(() => {
    for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it("a closer's notes-only save changes no deal, signed or open", async () => {
    expect(await save(CLOSER, {})).toEqual({
      lead: ['s1', 'c1', 'hello'],
      deals: { open: ['s1', 'c1'], hand: ['hs', 'hc'], signed: ['hs', 'hc'] },
      projects: { 'p-open': 'c1', 'p-signed': 'hc' },
      ...SIGNED_UNTOUCHED,
    })
  })

  it('an owner changing the setter moves the setter on open deals only, and nothing else', async () => {
    expect(await save(OWNER, { owner_user_id: 's2' })).toEqual({
      lead: ['s2', 'c1', 'hello'],
      deals: { open: ['s2', 'c1'], hand: ['s2', 'hc'], signed: ['hs', 'hc'] },
      projects: { 'p-open': 'c1', 'p-signed': 'hc' },
      ...SIGNED_UNTOUCHED,
    })
  })

  it('a stale form keeps the setter a re-knock set meanwhile, and changes no deal', async () => {
    expect(await save(OWNER, {}, { owner_user_id: 's2' })).toEqual({
      lead: ['s2', 'c1', 'hello'],
      deals: { open: ['s1', 'c1'], hand: ['hs', 'hc'], signed: ['hs', 'hc'] },
      projects: { 'p-open': 'c1', 'p-signed': 'hc' },
      ...SIGNED_UNTOUCHED,
    })
  })

  it('a cleared closer is cleared on open deals only; setters stay', async () => {
    expect(await save(OWNER, { closer_user_id: '' })).toEqual({
      lead: ['s1', null, 'hello'],
      deals: { open: ['s1', null], hand: ['hs', null], signed: ['hs', 'hc'] },
      projects: { 'p-open': null, 'p-signed': 'hc' },
      ...SIGNED_UNTOUCHED,
    })
  })
})
