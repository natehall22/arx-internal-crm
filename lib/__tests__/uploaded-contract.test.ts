/** @jest-environment node */
/** A signed contract uploaded on the deal counts like one signed here: price, commission base, one job, no customer email. */
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
let lock: { status: 409 | 503; error: string } | null = null
const ADMIN = { id: 'rep', org_id: 'o', role: 'admin', is_super_admin: true, custom_role_id: null as string | null }
let profile = ADMIN
let money = true
jest.mock('@/lib/financials-access', () => ({ ...jest.requireActual('@/lib/financials-access'), canRecordMoney: async () => money }))
let fileKind: { ok: true; mime: string } | { ok: false; reason: string } = { ok: true, mime: 'application/pdf' }
jest.mock('@/lib/storage-head', () => ({ checkStoredUpload: async () => fileKind }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'rep' }, profile }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), projectHiddenFrom: async () => false }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/ops-access', () => ({ ...jest.requireActual('@/lib/ops-access'), resolveOpsAccess: async () => ({ canCreateProductionJob: true, canViewJobFinancials: true, canJobBoard: true, canCancelJob: profile.role !== 'sales_rep' && profile.role !== 'operations' }) }))
jest.mock('@/lib/project-review', () => ({ importProjectReviewNoteToJob: async () => ({ ok: true }) }))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => 'https://x.test', orgAppUrl: async () => 'https://x.test' }))
jest.mock('@/lib/deal-own-pin', () => ({ soldDealPin: async () => null }))
const ownerNotice = jest.fn()
jest.mock('@/lib/admin-sale-email', () => ({ ...jest.requireActual('@/lib/admin-sale-email'), notifyOrgAdminsOfSale: (...a: unknown[]) => ownerNotice(...a) }))
const customerMail = jest.fn()
jest.mock('@/lib/signing/mail', () => ({ sendSigningEmail: (...a: unknown[]) => customerMail(...a) }))
jest.mock('@/lib/quote-pricing-db', () => ({ quotePriceBlock: async () => null, contractPriceMismatch: async () => lock }))

import { NextRequest } from 'next/server'

import { POST as signRoute } from '@/app/api/contracts/sign/route'
import { POST as sendToOps } from '@/app/api/ops/jobs/route'
import { PATCH as correct, POST as upload } from '@/app/api/opportunities/[id]/contract/route'
import { POST as slot } from '@/app/api/opportunities/[id]/contract/upload/route'
import { cleanContractPrice, saleDayFor } from '@/lib/contracts/uploaded-contract'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const DEAL = { id: 'd', org_id: 'o', lead_id: 'l', customer_id: 'c', owner_user_id: 'closer', setter_user_id: null, is_self_generated: null, self_generated_source: null, status: 'open', address_text: '9 Oak St', project_type: 'roofing', job_source: 'retail', vents_count: 3 }
const QUOTE = { id: 'q', org_id: 'o', opportunity_id: 'd', status: 'accepted', accepted_at: '2026-12-01T00:00:00Z', total: 10700, tax_amount: 700, subtotal: 10000, financed_contract_total: null, financing_program_id: null }
const stored: string[] = []
const CREDIT = { closerUserId: 'closer', setterUserId: null, isSelfGenerated: false }
/** The database's own confirm step (confirm_opportunity_self_generated). */
const rpc = { confirm_opportunity_self_generated: (a: Record<string, unknown>, t: Record<string, Array<Record<string, unknown>>>) => { Object.assign(t.opportunities.find((o) => o.id === a.p_opportunity_id)!, { is_self_generated: a.p_is_self_generated, self_generated_source: 'manual' }) } }

function seed(over: Record<string, Array<Record<string, unknown>>> = {}) {
  stored.length = 0
  mockDb = createFakeDb({
    // No sales tax unless a test says otherwise.
    orgs: [{ id: 'o', settings: { salesTax: { enabled: false, rates: [], defaultRateIds: [] } } }], users: [ADMIN, { id: 'closer', org_id: 'o', full_name: 'Closer' }],
    leads: [{ id: 'l', org_id: 'o', status: 'contacted', homeowner_name: 'Pat' }], customers: [{ id: 'c', org_id: 'o', name: 'Pat Doe', email: 'pat@x.test' }],
    opportunities: [DEAL], proposals: [], projects: [], production_jobs: [], order_form_contracts: [], files: [], activities: [], production_job_changes: [], payroll_periods: [], job_payments: [], job_invoices: [], job_change_orders: [], payroll_payout_lines: [], payroll_job_snapshots: [], job_payroll_state: [], job_cost_lines: [], ...over,
  }, { rpc })
  const bucket = {
    createSignedUploadUrl: async (path: string) => { stored.push(path); return { data: { token: 't' }, error: null } },
    list: async (folder: string) => ({ data: stored.filter((x) => x.startsWith(`${folder}/`)).map((x) => ({ name: x.slice(folder.length + 1), metadata: {} })), error: null }),
    remove: async (paths: string[]) => { for (const x of paths) stored.splice(stored.indexOf(x), 1); return { error: null } },
  }
  Object.assign(mockDb.client, { storage: { from: () => bucket } })
  return mockDb.tables
}
const at = { params: { id: 'd' } }
const req = (method: string, body: unknown) => new NextRequest('http://x.test/api', { method, body: JSON.stringify(body) })
/** What the screen does: get a link, send the file to storage, then the answers. */
async function put(name = 'signed.pdf') {
  const res = await slot(req('POST', { filename: name }), at)
  return { status: res.status, path: (await res.json()).path as string }
}
async function send(price?: string, name: string | null = 'signed.pdf', more: Record<string, unknown> = {}) {
  const file = name ? { upload_path: (await put(name)).path, file_name: name } : {}
  const res = await upload(req('POST', { ...file, price, sale_credit: CREDIT, ...more }), at)
  return { status: res.status, body: await res.json() }
}
async function fix(body: Record<string, unknown>) {
  const res = await correct(req('PATCH', { reason: 'typo', ...body }), at)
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
  profile = ADMIN
  money = true
  fileKind = { ok: true, mime: 'application/pdf' }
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
    // Again (the answer never reached the phone): its job opens, nothing doubled. Another price is refused.
    expect(await send('12500.50', null)).toMatchObject({ status: 200, body: { jobId: t.production_jobs[0].id } })
    expect(await send('9')).toMatchObject({ status: 409, body: { code: 'already_signed' } })
    expect([t.order_form_contracts.length, t.production_jobs.length, t.files.length]).toEqual([1, 1, 1])
  })

  it('two uploads at the same moment make one contract and one job', async () => {
    const t = seed()
    const got = await Promise.all([send('9000'), send('9000')])
    expect(got.map((g) => g.status).sort()).toEqual([200, 409])
    expect(t.order_form_contracts.filter((c) => c.status === 'completed')).toHaveLength(1)
    expect(t.production_jobs).toHaveLength(1)
    expect(t.activities.filter((a) => String(a.body).includes('not created'))).toEqual([])
  })

  it('with no price known it asks and keeps the file; an accepted quote answers it, sales tax off the commission base', async () => {
    let t = seed()
    expect(await send('')).toMatchObject({ status: 400, body: { code: 'price_needed' } })
    expect(await send('-5')).toMatchObject({ status: 400, body: { code: 'price_needed' } })
    expect([t.files.length, t.order_form_contracts.length, t.projects.length, t.opportunities[0].status]).toEqual([2, 0, 0, 'open'])
    // The file waiting on the deal is used: nothing to upload again.
    expect((await send('800', null)).status).toBe(200)
    expect(t.order_form_contracts[0].pdf_storage_path).toBe(t.files[1].storage_path)
    t = seed({ proposals: [QUOTE] })
    expect((await send()).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 10700, commission_comp_base: 10000, accepted_proposal_id: 'q' })
  })

  it('a quote never marked accepted is still matched by its price, so its tax is not paid as commission', async () => {
    const t = seed({ proposals: [{ ...QUOTE, status: 'sent', accepted_at: null }] })
    expect((await send('10700')).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 10700, commission_comp_base: 10000 })
  })

  it('the price lock and a missing closer refuse the sale', async () => {
    lock = { status: 409, error: 'The agreement amount does not match the quote. Change the quote, not the agreement.' }
    let t = seed({ proposals: [QUOTE] })
    expect(await send('9000', 'signed.pdf', { sales_tax: 0 })).toMatchObject({ status: 409, body: { code: 'price_amount_mismatch' } })
    lock = null
    t = seed({ opportunities: [{ ...DEAL, owner_user_id: null }] })
    expect(await send('9000', 'signed.pdf', { sale_credit: { closerUserId: null } })).toMatchObject({ status: 400, body: { code: 'credit_needed' } })
    expect(t.order_form_contracts).toHaveLength(0)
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

  it('a lead whose project belongs to another deal: this deal gets its own project and job, the other is untouched', async () => {
    const other = { id: 'p', org_id: 'o', opportunity_id: 'other', lead_id: 'l', owner_user_id: 'someone', status: 'in_progress' }
    const job = { id: 'j', org_id: 'o', project_id: 'p', status: 'sold', sale_amount: 5000 }
    const t = seed({ projects: [other], production_jobs: [job] })
    expect((await send('9000')).status).toBe(200)
    expect([t.projects.length, t.production_jobs.length]).toEqual([2, 2])
    expect([t.projects[0], t.production_jobs[0]]).toEqual([other, job])
    expect(t.projects[1]).toMatchObject({ opportunity_id: 'd', owner_user_id: 'closer' })
    expect(t.production_jobs[1]).toMatchObject({ project_id: t.projects[1].id, sale_amount: 9000, salesperson_id: 'closer' })
  })
})

describe('Send to operations', () => {
  it('a contract waiting on the deal is confirmed there; nothing is sold from the button', async () => {
    const t = seed(STUCK)
    expect(await ops(9000)).toMatchObject({ status: 409, body: { code: 'finish_upload', opportunity_id: 'd' } })
    expect([t.order_form_contracts.length, t.production_jobs.length]).toEqual([0, 0])
    expect((await send('9000', null)).status).toBe(200)
    expect(t.production_jobs).toEqual([expect.objectContaining({ project_id: 'p', sale_amount: 9000, salesperson_id: 'closer' })])
    // The job exists now: the answer names it.
    expect(await ops(9000)).toMatchObject({ status: 409, body: { job_id: t.production_jobs[0].id } })
  })
  it('a signed deal: the deal’s closer is credited, never the presser or the project’s old owner; with no closer it asks', async () => {
    const signed = [{ id: 'k', org_id: 'o', opportunity_id: 'd', agreement_type: 'installation', status: 'completed', project_cost: 5000 }]
    let t = seed({ ...STUCK, files: [], projects: [{ ...STUCK.projects[0], owner_user_id: 'old' }], order_form_contracts: signed })
    expect((await ops()).status).toBe(200)
    expect([t.production_jobs[0].salesperson_id, t.projects[0].owner_user_id]).toEqual(['closer', 'closer'])
    t = seed({ ...STUCK, files: [], opportunities: [{ ...DEAL, owner_user_id: null }], order_form_contracts: signed })
    const r = await ops()
    expect(r).toMatchObject({ status: 409, body: { code: 'closer_needed', opportunity_id: 'd' } })
    expect(r.body.job_id).toBeUndefined()
    expect(t.production_jobs).toHaveLength(0)
  })
  it('with no signed contract at all it says what to do', async () => {
    seed({ ...STUCK, files: [] })
    expect(await ops(9000)).toMatchObject({ status: 400, body: { error: expect.stringContaining('Upload the signed contract') } })
  })
})

describe('who, how much and when', () => {
  const rep = (id: string, role = 'sales_rep') => { profile = { ...ADMIN, id, role, is_super_admin: false }; money = false }

  it.each(['rep', 'sales_rep', 'closer'])('%s: another closer’s deal is not found for every door, and nothing is stored', async (role) => {
    const t = seed()
    rep('someone', role)
    expect((await put()).status).toBe(404)
    expect((await upload(req('POST', { price: '50000', sale_credit: CREDIT }), at)).status).toBe(404)
    expect((await fix({ price: '5' })).status).toBe(404)
    expect([stored.length, t.files.length, t.order_form_contracts.length]).toEqual([0, 0, 0])
  })

  it('a cancelled job is never brought back by an upload, not even by an owner', async () => {
    const t = seed({ ...STUCK, files: [], production_jobs: [{ id: 'j', org_id: 'o', project_id: 'p', status: 'cancelled', sale_amount: 5000 }] })
    expect(await send('50000')).toMatchObject({ status: 409, body: { code: 'job_cancelled' } })
    expect([t.production_jobs[0].status, t.production_jobs[0].sale_amount, t.order_form_contracts.length]).toEqual(['cancelled', 5000, 0])
  })

  it('credit is confirmed through the one writer before it locks; a closer cannot change it, an owner can', async () => {
    let t = seed({ proposals: [QUOTE], opportunities: [{ ...DEAL, is_self_generated: true, self_generated_source: 'inferred_setter_equals_owner' }] })
    expect(await send('10700', 'signed.pdf', { sale_credit: undefined })).toMatchObject({ status: 400, body: { code: 'credit_needed' } })
    expect((await send('10700', null, { sale_credit: { ...CREDIT, isSelfGenerated: true } })).status).toBe(200)
    expect(t.opportunities[0]).toMatchObject({ is_self_generated: true, self_generated_source: 'manual' })
    t = seed({ proposals: [QUOTE] })
    rep('closer')
    expect(await send('10700', 'signed.pdf', { sale_credit: { ...CREDIT, isSelfGenerated: true } })).toMatchObject({ status: 409, body: { code: 'office_credit', kept: true } })
    expect(t.order_form_contracts).toHaveLength(0)
    profile = ADMIN
    expect((await send('10700', null, { sale_credit: { ...CREDIT, closerUserId: 'rep' } })).status).toBe(200)
    expect([t.opportunities[0].owner_user_id, t.projects[0].owner_user_id, t.production_jobs[0].salesperson_id]).toEqual(['rep', 'rep', 'rep'])
  })

  it('a project with an old or no owner is credited to the deal’s closer', async () => {
    for (const owner of ['old', null]) {
      const t = seed({ projects: [{ ...STUCK.projects[0], owner_user_id: owner }] })
      expect((await send('9000')).status).toBe(200)
      expect([t.projects[0].owner_user_id, t.production_jobs[0].salesperson_id]).toEqual(['closer', 'closer'])
    }
  })

  it('a price that is no quote’s total asks for its sales tax, which then comes off the commission base', async () => {
    const sent = { ...QUOTE, status: 'sent', accepted_at: null }
    let t = seed({ proposals: [sent] })
    expect(await send('10500')).toMatchObject({ status: 400, body: { code: 'tax_needed', kept: true, suggestedTax: 686.92 } })
    expect((await send('10500', null, { sales_tax: '686.92' })).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 10500, commission_comp_base: 9813.08 })
    // Half of an accepted quote: never the whole quote's tax.
    t = seed({ proposals: [QUOTE] })
    expect((await send('5350', 'a.pdf', { sales_tax: 350 })).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 5350, commission_comp_base: 5000 })
    t = seed({ proposals: [QUOTE] })
    expect((await send('5350', 'a.pdf', { sales_tax: 0 })).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ commission_comp_base: 5350 })
    expect((await send('5350', 'a.pdf', { sales_tax: 5000 })).status).toBe(200) // already saved: opens it
  })

  it('it does not ask when the answer is known', async () => {
    const off = { salesTax: { enabled: false, rates: [], defaultRateIds: [] } }
    const rates = { salesTax: { enabled: true, rates: [{ id: 'nc', name: 'NC', percent: 7, active: true }], defaultRateIds: ['nc'] } }
    for (const over of [
      { orgs: [{ id: 'o', settings: off }] },
      { proposals: [{ ...QUOTE, tax_amount: 0 }] },
      { orgs: [{ id: 'o', settings: rates }], customers: [{ id: 'c', org_id: 'o', name: 'Pat', tax_exempt: true }] },
    ]) {
      const t = seed(over as never)
      expect((await send('9000')).status).toBe(200)
      expect(t.production_jobs[0]).toMatchObject({ sale_amount: 9000, commission_comp_base: 9000 })
    }
    seed({ orgs: [{ id: 'o', settings: rates }] })
    expect(await send('9000')).toMatchObject({ body: { code: 'tax_needed' } })
    seed({ orgs: [{ id: 'o', settings: {} }] })
    expect(await send('9000')).toMatchObject({ body: { code: 'tax_needed' } })
    expect((await send('9000', null, { sales_tax: 9000 })).body.error).toContain('too high')
  })

  it('live quotes that disagree on tax are asked about; an accepted or sent one settles its own price; drafts do not count beside them', async () => {
    const sent = { ...QUOTE, status: 'sent', accepted_at: null, created_at: '2026-12-01' }
    const gutters = { ...sent, id: 'g', total: 1200, tax_amount: 0, created_at: '2026-12-20' }
    const asks = { status: 400, body: { code: 'tax_needed', suggestedTax: 686.92 } }
    for (const other of [gutters, { ...gutters, status: 'draft' }, { ...gutters, status: 'accepted', accepted_at: '2026-12-21' }]) {
      seed({ proposals: [sent, other] })
      expect(await send('10500')).toMatchObject(asks)
    }
    // Same price, different tax.
    const twin = { ...sent, id: 't', tax_amount: 0, created_at: '2026-12-20' }
    let t = seed({ proposals: [sent, twin] })
    expect(await send('10700')).toMatchObject({ status: 400, body: { code: 'tax_needed', suggestedTax: 700 } })
    expect((await send('10700', null, { sales_tax: 700 })).status).toBe(200)
    expect(t.production_jobs[0].commission_comp_base).toBe(10000)
    for (const settled of [[sent, { ...twin, status: 'draft' }], [{ ...sent, status: 'accepted', accepted_at: '2026-12-02' }, twin]]) {
      t = seed({ proposals: settled })
      expect((await send('10700')).status).toBe(200)
      expect(t.production_jobs[0].commission_comp_base).toBe(10000)
    }
    // A closer does not decide it: the office does.
    t = seed({ proposals: [sent, twin] })
    rep('closer')
    expect(await send('10700', 'a.pdf', { sales_tax: 0 })).toMatchObject({ status: 409, body: { code: 'office_price', kept: true } })
    expect(t.order_form_contracts).toHaveLength(0)
  })

  it('a company whose quotes carry no tax (prices include it) is never asked and nothing is taken off', async () => {
    const plain = { ...QUOTE, tax_amount: 0 }
    const t = seed({ proposals: [plain, { ...plain, id: 'q2', status: 'sent', accepted_at: null, total: 500 }] })
    expect((await send('10400')).status).toBe(200)
    expect(t.production_jobs[0]).toMatchObject({ sale_amount: 10400, commission_comp_base: 10400 })
  })

  it('a quote the customer never got is no price for a closer', async () => {
    const t = seed({ proposals: [{ ...QUOTE, status: 'draft', accepted_at: null, total: 50000, tax_amount: 0 }] })
    rep('closer')
    expect(await send('50000')).toMatchObject({ status: 409, body: { code: 'office_price' } })
    expect(t.order_form_contracts).toHaveLength(0)
  })

  it('a closer finishes only at the quote’s own total; any other price waits for the office, file kept', async () => {
    const t = seed({ proposals: [QUOTE] })
    rep('closer')
    expect(await send('9000', 'page.pdf')).toMatchObject({ status: 409, body: { code: 'office_price', kept: true, error: expect.stringContaining('admin, owner or office') } })
    expect([t.files.length, t.order_form_contracts.length, t.opportunities[0].status]).toEqual([1, 0, 'open'])
    profile = { ...ADMIN, id: 'rep', role: 'operations', is_super_admin: false }
    money = true
    expect((await send('9000', null, { sales_tax: 0 })).status).toBe(200)
    expect([t.files.length, t.production_jobs[0].sale_amount]).toEqual([1, 9000])
    const t2 = seed({ proposals: [QUOTE] })
    rep('closer')
    expect((await send('10700')).status).toBe(200)
    expect(t2.production_jobs[0]).toMatchObject({ sale_amount: 10700, commission_comp_base: 10000 })
    seed()
    expect(await send('100')).toMatchObject({ body: { code: 'office_price' } }) // no quote at all
  })

  it('a price that is not the financed total carries no lender fee', async () => {
    const financed = { ...QUOTE, total: 10000, tax_amount: 0, financed_contract_total: 11000, financing_program_id: 'f', dealer_fee_amount: 1000 }
    let t = seed({ proposals: [financed] })
    expect((await send('9000')).status).toBe(200)
    expect([t.order_form_contracts[0].payment_method, t.job_cost_lines.length]).toEqual(['other', 0])
    t = seed({ proposals: [financed] })
    expect((await send('11000')).status).toBe(200)
    expect([t.order_form_contracts[0].payment_method, t.job_cost_lines.length]).toEqual(['finance', 1])
    // Corrected to a cash price: the fee goes with the financing.
    expect((await fix({ price: '9000' })).status).toBe(200)
    expect([t.order_form_contracts[0].payment_method, !!t.job_cost_lines[0].deleted_at, t.production_jobs[0].sale_amount]).toEqual(['other', true, 9000])
  })

  it('the file must be what its name says; a page or script never gets in', async () => {
    const t = seed()
    expect((await put('page.html')).status).toBe(400)
    fileKind = { ok: false, reason: 'refused' }
    expect(await send('9000')).toMatchObject({ status: 400, body: { code: 'file_refused' } })
    fileKind = { ok: true, mime: 'image/png' }
    expect((await send('9000', 'x.pdf')).status).toBe(400)
    expect((await upload(req('POST', { upload_path: 'org/other/opportunities/d/contracts/x.pdf', price: '5' }), at)).status).toBe(400)
    expect([t.files.length, t.order_form_contracts.length, stored.length]).toEqual([0, 0, 0])
  })

  it('an older project keeps its own pin and layers, and an insurance deal’s job is marked insurance', async () => {
    const t = seed({ opportunities: [{ ...DEAL, job_source: 'insurance', insurance_stage: 'approved' }], projects: [{ ...STUCK.projects[0], opportunity_id: null, lat: 35, layers: 2 }] })
    expect((await send('9000', 'a.pdf', { sales_tax: 0 })).status).toBe(200)
    expect(t.projects).toEqual([expect.objectContaining({ lat: 35, layers: 2, opportunity_id: 'd' })])
    expect(t.production_jobs[0]).toMatchObject({ job_source: 'insurance', insurance_stage: 'approved' })
  })
})

describe('the day it counts', () => {
  const NOW = new Date('2026-12-26T15:00:00Z')
  const week = (cutoff_at: string, status: string, lock_claimed_at: string | null = null) => ({ id: cutoff_at, org_id: 'o', status, cutoff_at, lock_claimed_at })
  const day = async (signed: unknown, weeks: Array<Record<string, unknown>> = []) => { seed({ payroll_periods: weeks }); return saleDayFor(mockDb.client as never, 'o', signed, NOW) }

  it('defaults to today, takes an earlier day, never a later one or nonsense', async () => {
    expect(await day('')).toMatchObject({ ok: true, day: '2026-12-26', at: NOW })
    expect(await day('2026-12-20')).toMatchObject({ ok: true, day: '2026-12-20', at: new Date('2026-12-20T17:00:59.999Z') })
    for (const bad of ['2026-12-27', '2026-02-31', 'x', 5]) expect(await day(bad)).toMatchObject({ ok: false, status: 400 })
  })
  it('moves only when its own pay week is approved, to the first day of the next open one', async () => {
    // ARX's own weeks, Monday to Sunday, as stored: open ones sit behind approved ones.
    const real = (over: Record<string, string> = {}) => ['11-09', '11-16', '11-23', '11-30', '12-07', '12-14', '12-21'].map((d) => week(`2026-${d}T04:59:59.999Z`, over[d] ?? (d === '11-30' || d === '12-14' ? 'locked' : 'open')))
    expect(await day('2026-11-20', real())).toMatchObject({ signedOn: '2026-11-20', day: '2026-11-20' })
    expect(await day('2026-11-22', real())).toMatchObject({ day: '2026-11-22' })
    for (const d of ['2026-11-23', '2026-11-25', '2026-11-29']) expect(await day(d, real())).toMatchObject({ signedOn: d, day: '2026-11-30' })
    expect(await day('2026-11-30', real())).toMatchObject({ day: '2026-11-30' })
    expect(await day('2026-12-10', real())).toMatchObject({ day: '2026-12-14' })
    // Two approved in a row; paid and being-approved count, cancelled does not.
    expect(await day('2026-11-20', real({ '11-23': 'paid' }))).toMatchObject({ day: '2026-11-30' })
    expect(await day('2026-11-25', real({ '11-30': 'cancelled' }))).toMatchObject({ day: '2026-11-25' })
    expect(await day('2026-11-20', [week('2026-11-23T04:59:59.999Z', 'open', new Date().toISOString())])).toMatchObject({ day: '2026-11-23' })
    // No stored week holds it: nothing is approved. Approved right up to today: today.
    expect(await day('2026-10-20', real({ '11-09': 'locked' }))).toMatchObject({ day: '2026-10-20' })
    expect(await day('2026-12-24', [week('2026-12-28T04:59:59.999Z', 'locked')])).toMatchObject({ day: '2026-12-26', at: NOW })
  })
  it('weeks that hold a clock change', async () => {
    const spring = [week('2026-03-09T03:59:59.999Z', 'locked'), week('2026-03-16T03:59:59.999Z', 'open')]
    expect(await day('2026-03-08', spring)).toMatchObject({ day: '2026-03-09', at: new Date('2026-03-09T16:00:59.999Z') })
    expect(await day('2026-03-09', spring)).toMatchObject({ day: '2026-03-09' })
    const autumn = [week('2026-11-02T04:59:59.999Z', 'locked'), week('2026-11-09T04:59:59.999Z', 'open')]
    expect(await day('2026-11-01', autumn)).toMatchObject({ day: '2026-11-02', at: new Date('2026-11-02T17:00:59.999Z') })
    expect(await day('2026-10-26', autumn)).toMatchObject({ day: '2026-11-02' })
    expect(await day('2026-10-25', autumn)).toMatchObject({ day: '2026-10-25' })
    expect(await day('2026-11-02', autumn)).toMatchObject({ day: '2026-11-02' })
  })
  it('more than a year ago is a typing mistake', async () => {
    for (const d of ['1900-01-01', '2025-12-20']) expect(await day(d)).toMatchObject({ ok: false, error: expect.stringContaining('Check the year') })
    expect(await day('2026-01-02')).toMatchObject({ ok: true })
  })
  it.each([['2026-03-08', '2026-03-08T16:00:59.999Z'], ['2026-03-07', '2026-03-07T17:00:59.999Z'], ['2026-11-01', '2026-11-01T17:00:59.999Z'], ['2026-10-31', '2026-10-31T16:00:59.999Z']])('noon in the company zone on %s, across both clock changes', async (ymd, at) => {
    expect(await day(ymd)).toMatchObject({ day: ymd, at: new Date(at) })
  })
  it('the sale and the contract carry that day', async () => {
    const t = seed({ payroll_periods: [week('2020-01-01T00:00:00Z', 'paid')] })
    expect((await send('9000', 'a.pdf', { sales_tax: 0, signed_on: '2026-01-15' })).status).toBe(200)
    expect([t.production_jobs[0].sale_date, String(t.order_form_contracts[0].customer_signed_at).slice(0, 10)]).toEqual(['2026-01-15', '2026-01-15'])
  })
})

describe('a customer signs or approves online while the paper copy is being uploaded', () => {
  const TOKEN = '6b0f3a52-1111-4222-8333-444455556666'
  const agreement = (over = {}) => ({ id: 'esign', org_id: 'o', opportunity_id: 'd', agreement_type: 'installation', status: 'pending_customer', signing_token: TOKEN, token_expires_at: '2099-01-01T00:00:00Z', proposal_id: 'q', project_cost: 10700, customer_name: 'Pat Doe', project_address: '9 Oak St', scope_roof_replacement: true, created_by: 'closer', signing_steps: {}, quote_approval_id: 'approval', ...over })
  const sign = () => signRoute(new NextRequest('http://x.test/api', { method: 'POST', body: JSON.stringify({ token: TOKEN, printName: 'Pat Doe', signature: 'typed:Pat Doe' }) }))
  /** Every database call first waits for `turn`, so another request can run in between any two of them. */
  function between(turn: () => Promise<void>) {
    const client = mockDb.client as unknown as { from: (t: string) => object }
    const from = client.from.bind(client)
    const wrap = (q: object): object => new Proxy(q, {
      get(t, p) {
        const v = (t as Record<string | symbol, unknown>)[p]
        if (typeof v !== 'function') return v
        if (p === 'then') return (ok: never, no: never) => turn().then(() => new Promise((a, b) => { v.call(t, a, b) })).then(ok, no)
        if (p === 'single' || p === 'maybeSingle') return async () => { await turn(); return v.call(t) }
        return (...a: unknown[]) => { const r = v.apply(t, a); return r === t ? wrap(t) : r }
      },
    })
    client.from = (table) => wrap(from(table))
  }
  /** One sale: one finished contract, one project, one job, at that contract's price with its own tax off the base. */
  function oneSale(where: unknown, t: ReturnType<typeof seed>) {
    const won = t.order_form_contracts.filter((c) => c.status === 'completed')
    expect([where, won.length, t.projects.length, t.production_jobs.length]).toEqual([where, 1, 1, 1])
    const paper = !!(won[0].signing_steps as Record<string, unknown>).uploaded
    expect([where, t.production_jobs[0].sale_amount, t.production_jobs[0].commission_comp_base]).toEqual([where, ...(paper ? [9500, 8900] : [10700, 10000])])
    return paper ? 'upload' : 'signature'
  }
  const start = (fresh: boolean) => seed({ proposals: [{ ...QUOTE, status: 'sent', accepted_at: null }], order_form_contracts: fresh ? [] : [agreement()] })
  const uploadIt = () => send('9500', 'paper.pdf', { sales_tax: 600 })

  it.each([['an agreement already sent', false], ['a quote approved that moment', true]])('%s: at every point of the upload', async (_n, fresh) => {
    const winners = new Set<string>()
    let ran = true
    for (let k = 1; ran; k++) {
      const t = start(fresh)
      let n = 0
      ran = false
      between(async () => { if (++n === k) { ran = true; if (fresh) t.order_form_contracts.push(agreement()); await sign() } })
      await uploadIt()
      if (ran) winners.add(oneSale(k, t))
    }
    expect(winners.has('signature')).toBe(true)
    if (!fresh) expect(winners.has('upload')).toBe(true)
  })
  it('at every point of the signature', async () => {
    let ran = true
    for (let k = 1; ran; k++) {
      const t = start(false)
      let n = 0
      ran = false
      between(async () => { if (++n === k) { ran = true; await uploadIt() } })
      await sign()
      if (ran) oneSale(k, t)
    }
  })
  it('both running together, in many different orders', async () => {
    for (const fresh of [false, true]) for (let s = 1; s <= 150; s++) {
      const t = start(fresh)
      let x = s * 7919
      between(async () => { x = (x * 1103515245 + 12345) % 2147483648; for (let i = x % 9; i > 0; i--) await null })
      const approve = async () => { if (fresh) { for (let i = 0; i < s * 4; i++) await null; t.order_form_contracts.push(agreement()) } await sign() }
      await Promise.all([uploadIt(), approve()])
      oneSale(`${fresh} ${s}`, t)
    }
  })
})

describe('after the sale', () => {
  it('an approved quote with a job: a paper copy is only filed, no second sale', async () => {
    const job = { id: 'j', org_id: 'o', project_id: 'p', status: 'sold', sale_amount: 10700, commission_comp_base: 10000 }
    const t = seed({ ...STUCK, files: [], proposals: [QUOTE], production_jobs: [job], order_form_contracts: [{ id: 'k', org_id: 'o', opportunity_id: 'd', agreement_type: 'installation', status: 'completed', quote_approval_id: 'a', project_cost: 10700, signing_steps: {} }] })
    expect(await send(undefined, 'copy.pdf', { file_only: true })).toMatchObject({ status: 200, body: { filed: true, jobId: 'j' } })
    expect([t.files.length, t.files[0].project_id, t.order_form_contracts.length]).toEqual([1, 'p', 1])
    expect(t.production_jobs).toEqual([expect.objectContaining(job)])
    expect(await send('10700')).toMatchObject({ status: 409, body: { code: 'already_signed' } })
    expect((await fix({ price: '5' })).body.code).toBe('no_upload')
  })

  it('an admin corrects a wrong price through the one writer, with a history row; the old file is kept', async () => {
    const t = seed({ proposals: [QUOTE] })
    expect((await send('107000', 'first.pdf', { sales_tax: 0 })).status).toBe(200)
    expect(await fix({ price: '10700', reason: '' })).toMatchObject({ status: 400, body: { code: 'reason_needed' } })
    const { path } = await put('second.pdf')
    expect((await fix({ price: '10700', upload_path: path, file_name: 'second.pdf' })).status).toBe(200)
    expect(t.production_jobs).toEqual([expect.objectContaining({ sale_amount: 10700, commission_comp_base: 10000 })])
    expect(t.order_form_contracts).toEqual([expect.objectContaining({ status: 'completed', project_cost: 10700, pdf_storage_path: path })])
    expect(t.order_form_contracts[0].signing_finalized_at).toBeTruthy()
    expect(t.projects[0].contract_pdf_path).toBe(path)
    expect(t.files.map((f) => f.file_name)).toEqual(['first.pdf', 'second.pdf'])
    expect(t.production_job_changes).toEqual([expect.objectContaining({ source: 'billing', changed_by: 'rep', note: 'Uploaded contract corrected: typo', changes: expect.arrayContaining([expect.objectContaining({ field: 'sale_amount', old: 107000, new: 10700 }), expect.objectContaining({ field: 'contract_file', old: 'first.pdf', new: 'second.pdf' })]) })])
    expect(ownerNotice).toHaveBeenCalledTimes(1)
  })

  it('a payment recorded at any point while the price is being corrected: the old price stays, or the payment came after the new one', async () => {
    const seen = new Set<string>()
    let ran = true
    for (let k = 1; ran; k++) {
      const t = seed()
      expect((await send('9000')).status).toBe(200)
      const client = mockDb.client as unknown as { from: (table: string) => unknown }
      const from = client.from.bind(client)
      let n = 0
      let priceThen: unknown
      ran = false
      client.from = (table) => {
        if (++n === k) { ran = true; priceThen = t.order_form_contracts[0].project_cost; t.job_payments.push({ id: 'pay', job_id: t.production_jobs[0].id, org_id: 'o', amount_cents: 1 }) }
        return from(table)
      }
      const r = await fix({ price: '8000' })
      if (!ran) break
      const now = [t.order_form_contracts[0].project_cost, t.production_jobs[0].sale_amount, t.production_jobs[0].commission_comp_base]
      if (priceThen === 9000) expect([k, r.status, now, !!t.order_form_contracts[0].signing_finalized_at]).toEqual([k, 409, [9000, 9000, 9000], true])
      else expect([k, now[0] === now[1] && now[1] === now[2]]).toEqual([k, true])
      seen.add(String(r.status))
    }
    expect(Array.from(seen).sort()).toEqual(['200', '409'])
  })

  it('closers and the office may not correct it; once money or payroll moved nobody may change the price, the file still can be', async () => {
    const MOVED: Array<[string, Record<string, unknown>]> = [
      ['job_payments', { org_id: null }], ['job_invoices', { status: 'sent' }], ['job_change_orders', { status: 'completed' }],
      ['payroll_payout_lines', {}], ['payroll_job_snapshots', {}],
    ]
    for (const [table, row] of MOVED) {
      const t = seed({ proposals: [{ ...QUOTE, tax_amount: 0 }] })
      expect((await send('9000')).status).toBe(200)
      t[table].push({ id: 'x', org_id: 'o', job_id: t.production_jobs[0].id, ...row })
      expect([table, (await fix({ price: '8000' })).body.code, t.production_jobs[0].sale_amount]).toEqual([table, 'price_fixed', 9000])
      expect((await fix({ upload_path: (await put()).path })).status).toBe(200)
      expect(t.order_form_contracts[0].project_cost).toBe(9000)
    }
    for (const role of ['sales_rep', 'operations']) {
      profile = { ...ADMIN, id: 'closer', role, is_super_admin: false }
      expect((await fix({ price: '8000' })).status).toBe(403)
    }
  })
})

it('cleanContractPrice', () => {
  expect(['$1,200.50', 5, '0', '', 'abc', null, '-1'].map(cleanContractPrice)).toEqual([1200.5, 5, null, null, null, null, null])
})
