/** @jest-environment node */
/** Master invoices span a builder's lots, whoever sold them: a closer never gets them, whatever billing grant they hold. The office does. */
let mockProfile: Record<string, unknown>
const mockFind = jest.fn(async (..._a: unknown[]) => null)
const mockBillable = jest.fn(async (..._a: unknown[]) => ({ jobs: [] }))
const mockList = jest.fn(async (..._a: unknown[]) => [])
const mockCreate = jest.fn(async (..._a: unknown[]) => ({ ok: false, status: 400, error: 'x' }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: mockProfile, authUser: { id: mockProfile.id } }), requireAuth: async () => ({ profile: mockProfile }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null, requireOrgFeaturePage: async () => undefined, isOrgFeatureOn: async () => true }))
// money:record is held: the refusal below is the closers' rule, not a missing permission.
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: async () => true }))
jest.mock('@/lib/reporting/run', () => ({ buildReportContext: async () => ({ finance: true }) }))
jest.mock('@/lib/invoice-batch-db', () => ({ ...jest.requireActual('@/lib/invoice-batch-db'), findBatch: (...a: unknown[]) => mockFind(...a), loadBillableJobs: (...a: unknown[]) => mockBillable(...a), loadBatchSummaries: (...a: unknown[]) => mockList(...a), createInvoiceBatch: (...a: unknown[]) => mockCreate(...a) }))

import * as billable from '@/app/api/invoice-batches/billable/route'
import * as one from '@/app/api/invoice-batches/[batchId]/route'
import * as list from '@/app/api/invoice-batches/route'
import PrintBatchPage from '@/app/invoice-batches/[batchId]/print/page'

const ID = 'b0b0b0b0-0000-4000-8000-000000000001'
const person = (role: string, over = {}) => ({ id: 'u1', org_id: 'o1', role, is_super_admin: false, category_limit: null, ...over })
const reads = () => [mockFind, mockBillable, mockList, mockCreate].reduce((n, m) => n + m.mock.calls.length, 0)
type Handler = (r: Request, c: { params: { batchId: string } }) => Promise<Response>
const doors: Array<[string, () => Promise<Response>]> = [['list', list], ['one', one], ['billable', billable]].flatMap(([name, mod]) =>
  (['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const)
    .filter((m) => m in (mod as object))
    .map((m) => [`${name} ${m}`, () => ((mod as unknown as Record<string, Handler>)[m])(new Request(`https://x.test/api?customerId=${ID}`, { method: m, ...(m === 'GET' ? {} : { body: '{}', headers: { origin: 'https://x.test', host: 'x.test' } }) }), { params: { batchId: ID } })] as [string, () => Promise<Response>])
)

beforeEach(() => [mockFind, mockBillable, mockList, mockCreate].forEach((m) => m.mockClear()))

it('covers every handler', () => expect(doors.map(([n]) => n)).toEqual(expect.arrayContaining(['list GET', 'list POST', 'one GET', 'billable GET'])))
it.each(['rep', 'sales_rep', 'closer'])('%s with money:record: every door answers "not found" and reads nothing', async (role) => {
  mockProfile = person(role)
  for (const [name, call] of doors) expect(`${name} ${(await call()).status}`).toBe(`${name} 404`)
  await PrintBatchPage({ params: { batchId: ID } })
  expect(reads()).toBe(0)
})
it.each([['operations', {}], ['admin', {}], ['sales_rep', { is_super_admin: true }]])('%s %j: the doors still open', async (role, over) => {
  mockProfile = person(role, over)
  expect((await billable.GET(new Request(`https://x.test/api?customerId=${ID}`))).status).toBe(200)
  await PrintBatchPage({ params: { batchId: ID } })
  expect(mockBillable).toHaveBeenCalledTimes(1)
  expect(mockFind).toHaveBeenCalledTimes(1)
})
