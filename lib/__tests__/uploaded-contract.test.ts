/** @jest-environment node */
/** A signed contract uploaded on the deal counts like one signed here: price, commission base, one job, no customer email. */
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
let lock: { status: 409 | 503; error: string } | null = null
const profile = { id: 'rep', org_id: 'o', role: 'admin', is_super_admin: true, custom_role_id: null }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'rep' }, profile }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), dealHiddenFrom: async () => false, projectHiddenFrom: async () => false }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/ops-access', () => ({ ...jest.requireActual('@/lib/ops-access'), resolveOpsAccess: async () => ({ canCreateProductionJob: true, canViewJobFinancials: true, canJobBoard: true }) }))
jest.mock('@/lib/project-review', () => ({ importProjectReviewNoteToJob: async () => ({ ok: true }) }))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => 'https://x.test', orgAppUrl: async () => 'https://x.test' }))
jest.mock('@/lib/deal-own-pin', () => ({ soldDealPin: async () => null }))
const ownerNotice = jest.fn()
jest.mock('@/lib/admin-sale-email', () => ({ ...jest.requireActual('@/lib/admin-sale-email'), notifyOrgAdminsOfSale: (...a: unknown[]) => ownerNotice(...a) }))
const customerMail = jest.fn()
jest.mock('@/lib/signing/mail', () => ({ sendSigningEmail: (...a: unknown[]) => customerMail(...a) }))
jest.mock('@/lib/quote-pricing-db', () => ({ quotePriceBlock: async () => null, contractPriceMismatch: async () => lock }))

import { NextRequest } from 'next/server'

import { POST as sendToOps } from '@/app/api/ops/jobs/route'
import { POST as upload } from '@/app/api/opportunities/[id]/contract/route'
import { cleanContractPrice } from '@/lib/contracts/uploaded-contract'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const DEAL = { id: 'd', org_id: 'o', lead_id: 'l', customer_id: 'c', owner_user_id: 'closer', status: 'open', address_text: '9 Oak St', project_type: 'roofing', job_source: 'retail', vents_count: 3 }
const QUOTE = { id: 'q', org_id: 'o', opportunity_id: 'd', status: 'accepted', accepted_at: '2026-12-01T00:00:00Z', total: 10700, tax_amount: 700, subtotal: 10000, financed_contract_total: null, financing_program_id: null }
const stored: string[] = []

function seed(over: Record<string, Array<Record<string, unknown>>> = {}) {
  stored.length = 0
  mockDb = createFakeDb({
    orgs: [{ id: 'o', settings: {} }], users: [profile, { id: 'closer', org_id: 'o', full_name: 'Closer' }],
    leads: [{ id: 'l', org_id: 'o', status: 'contacted', homeowner_name: 'Pat' }], customers: [{ id: 'c', org_id: 'o', name: 'Pat Doe', email: 'pat@x.test' }],
    opportunities: [DEAL], proposals: [], projects: [], production_jobs: [], order_form_contracts: [], files: [], activities: [], ...over,
  })
  Object.assign(mockDb.client, { storage: { from: () => ({ upload: async (path: string) => { stored.push(path); return { error: null } } }) } })
  return mockDb.tables
}
async function send(price?: string, name: string | null = 'signed.pdf') {
  const form = new FormData()
  if (name) form.set('signed_contract', new File(['x'], name, { type: 'application/pdf' }))
  if (price !== undefined) form.set('contract_price', price)
  const res = await upload({ formData: async () => form } as unknown as NextRequest, { params: { id: 'd' } })
  return { status: res.status, body: await res.json() }
}
async function ops(sale_amount: unknown = null) {
  const res = await sendToOps(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ project_id: 'p', sale_amount }) }))
  return { status: res.status, body: await res.json() }
}
/** A deal as the old upload left it: won, project made, file on the deal, no contract record. */
const STUCK = {
  opportunities: [{ ...DEAL, status: 'won' }],
  projects: [{ id: 'p', org_id: 'o', opportunity_id: 'd', lead_id: 'l', customer_id: 'c', owner_user_id: 'closer', project_type: 'roofing', address_text: '9 Oak St', contract_pdf_path: null }],
  files: [{ id: 'f', org_id: 'o', opportunity_id: 'd', tag: 'contract', storage_path: 'org/o/opportunities/d/contracts/old.pdf', created_at: '2026-12-20T00:00:00Z' }],
}

beforeEach(() => {
  process.env.SIGNING_TOKEN_SECRET = 'test-signing-secret'
  lock = null
  jest.clearAllMocks()
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('uploading the signed contract', () => {
  it('makes the signed sale and its job once, credits the closer, and never writes to the customer', async () => {
    const t = seed()
    expect((await send('12,500.50')).status).toBe(200)
    expect(t.order_form_contracts).toEqual([expect.objectContaining({ status: 'completed', project_cost: 12500.5, pdf_storage_path: stored[0], agreement_type: 'installation' })])
    expect(t.production_jobs).toEqual([expect.objectContaining({ sale_amount: 12500.5, commission_comp_base: 12500.5, salesperson_id: 'closer', job_type: 'roofing' })])
    expect(t.projects).toEqual([expect.objectContaining({ contract_pdf_path: stored[0], vents_count: 3 })])
    expect([t.opportunities[0].status, t.leads[0].status]).toEqual(['won', 'won'])
    expect(t.files).toEqual([expect.objectContaining({ tag: 'contract', project_id: t.projects[0].id })])
    expect(ownerNotice).toHaveBeenCalledTimes(1)
    expect(customerMail).not.toHaveBeenCalled()
    // Again (second tab, retry): refused, nothing doubled.
    expect(await send('12500.50')).toMatchObject({ status: 409, body: { code: 'already_signed' } })
    expect([t.order_form_contracts.length, t.production_jobs.length, stored.length]).toEqual([1, 1, 1])
  })

  it('two uploads at the same moment make one contract and one job', async () => {
    const t = seed()
    const got = await Promise.all([send('9000'), send('9000')])
    expect(got.map((g) => g.status).sort()).toEqual([200, 409])
    expect(t.order_form_contracts.filter((c) => c.status === 'completed')).toHaveLength(1)
    expect(t.production_jobs).toHaveLength(1)
  })

  it('with no price known it asks before anything is stored; an accepted quote answers it, sales tax off the commission base', async () => {
    let t = seed()
    expect(await send('')).toMatchObject({ status: 400, body: { code: 'price_needed' } })
    expect(await send('-5')).toMatchObject({ status: 400, body: { code: 'price_needed' } })
    expect([stored.length, t.order_form_contracts.length, t.projects.length, t.opportunities[0].status]).toEqual([0, 0, 0, 'open'])
    t = seed({ proposals: [QUOTE] })
    expect((await send()).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 10700, commission_comp_base: 10000, accepted_proposal_id: 'q' })
  })

  it('a quote never marked accepted is still matched by its price, so its tax is not paid as commission', async () => {
    const t = seed({ proposals: [{ ...QUOTE, status: 'sent', accepted_at: null }] })
    expect((await send('10700')).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 10700, commission_comp_base: 10000 })
  })

  it('the price lock and a missing closer refuse it before anything is stored', async () => {
    lock = { status: 409, error: 'The agreement amount does not match the quote. Change the quote, not the agreement.' }
    let t = seed({ proposals: [QUOTE] })
    expect(await send('9000')).toMatchObject({ status: 409, body: { code: 'price_amount_mismatch' } })
    lock = null
    t = seed({ opportunities: [{ ...DEAL, owner_user_id: null }] })
    expect(await send('9000')).toMatchObject({ status: 409, body: { code: 'closer_needed' } })
    expect([stored.length, t.order_form_contracts.length]).toEqual([0, 0])
  })

  it('a deal that already has a live job only gets the file: the job is never re-priced', async () => {
    const job = { id: 'j', org_id: 'o', project_id: 'p', job_number: '26-1', status: 'collected', sale_amount: 5000, commission_comp_base: 5000 }
    const t = seed({ ...STUCK, files: [], production_jobs: [job] })
    expect(await send('9999')).toMatchObject({ status: 200, body: { jobId: 'j' } })
    expect(t.production_jobs).toEqual([expect.objectContaining(job)])
    expect([t.order_form_contracts.length, t.files.length]).toEqual([0, 1])
  })

  it('a job that could not be made is finished by the next try, on the same contract', async () => {
    const t = seed()
    const client = mockDb.client as unknown as { from: (table: string) => unknown }
    const from = client.from.bind(client)
    let broken = true
    client.from = (table: string) => {
      const q = from(table) as Record<string, unknown>
      if (table === 'production_jobs' && broken) q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { message: 'down' } }) }) })
      return q
    }
    expect(await send('9000')).toMatchObject({ status: 503, body: { code: 'not_finished' } })
    expect(t.files).toHaveLength(1)
    broken = false
    t.order_form_contracts[0].signing_finalize_lease_at = '2026-01-01T00:00:00Z'
    expect((await send(undefined, null)).status).toBe(200)
    expect(t.order_form_contracts).toEqual([expect.objectContaining({ status: 'completed' })])
    expect(t.production_jobs).toEqual([expect.objectContaining({ sale_amount: 9000, commission_comp_base: 9000 })])
    expect(ownerNotice).toHaveBeenCalledTimes(1)
  })

  it('a lead whose project belongs to another deal is refused, never merged into it', async () => {
    const t = seed({ projects: [{ id: 'p', org_id: 'o', opportunity_id: 'other', lead_id: 'l' }] })
    expect(await send('9000')).toMatchObject({ status: 409, body: { code: 'other_deal' } })
    expect(t.order_form_contracts).toHaveLength(0)
  })
})

describe('Send to operations on a deal the old upload left with no job', () => {
  it('asks for the price, then makes the job like a signed one; a second tap finds that job', async () => {
    const t = seed(STUCK)
    expect(await ops()).toMatchObject({ status: 400, body: { code: 'price_needed' } })
    expect(await ops(9000)).toMatchObject({ status: 200, body: { success: true } })
    expect(t.order_form_contracts).toEqual([expect.objectContaining({ status: 'completed', project_cost: 9000, pdf_storage_path: 'org/o/opportunities/d/contracts/old.pdf' })])
    expect(t.production_jobs).toEqual([expect.objectContaining({ project_id: 'p', sale_amount: 9000, commission_comp_base: 9000 })])
    expect((await ops(9000)).status).toBe(409)
    expect(t.production_jobs).toHaveLength(1)
  })
  it('with no signed contract at all it says what to do', async () => {
    seed({ ...STUCK, files: [] })
    expect(await ops(9000)).toMatchObject({ status: 400, body: { error: expect.stringContaining('Upload the signed contract') } })
  })
})

it('cleanContractPrice', () => {
  expect(['$1,200.50', 5, '0', '', 'abc', null, '-1'].map(cleanContractPrice)).toEqual([1200.5, 5, null, null, null, null, null])
})
