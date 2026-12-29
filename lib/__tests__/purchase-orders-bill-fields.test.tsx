/** Purchase orders card: a due date with trade bills on, a cost code only with Project tools too, and the old card when neither is on. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({}), useOrgTimeZone: () => 'America/New_York' }))
jest.mock('@/components/AddressAutocomplete', () => ({ __esModule: true, default: () => <input aria-label="Address" /> }))
import PurchaseOrdersCard from '@/components/ops/PurchaseOrdersCard'

const line = { id: 'l1', position: 0, description: 'Shingles', quantity: 1, unit: null, unitCostCents: 100000, costType: 'material', costCode: null, pricebookItemId: null, receivedQuantity: 0 }
const po = (id: string, status: string) => ({ id, kind: 'general', vendorId: 'v1', vendorName: 'ABC Supply', vendorType: 'supplier', poNumber: id, revision: 0, label: id, status, title: null, date: null, dateKind: 'delivery', address: null, note: null, jobId: 'j1', workOrderId: null, lines: [line], totalCents: 100000, billedCents: 0, bills: [], firstSentAt: null, lastSentAt: null, lastSentTo: null, acknowledgedAt: null, acknowledgedBy: null, receivedAt: null, changedSinceSent: false })
const base = { orders: [po('A', 'sent'), po('B', 'draft')], vendors: [{ id: 'v1', name: 'ABC Supply', vendorType: 'supplier' }], canEdit: true, canBill: true, showMoney: true, target: { reference: '26-1', address: null, scheduledDate: null, cancelled: false, jobId: 'j1', workOrderId: null } }
const codes = [{ code: 'framing', label: 'Framing', costType: 'subcontractor', active: true }]
let posts: Array<Record<string, unknown>>
const open = async (extra: object) => {
  posts = []
  global.fetch = jest.fn(async (_u: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts.push(JSON.parse(String(init.body))); return { ok: true, json: async () => ({ ok: true }) } }
    return { ok: true, json: async () => ({ ...base, ...extra }) }
  }) as never
  if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true })
  render(<PurchaseOrdersCard jobId="j1" />)
  fireEvent.click(await screen.findByText('Add supplier bill'))
}
afterEach(cleanup)

it.each([
  ['neither', {}, false, false],
  ['trade bills, no Project tools', { tradeBills: true }, true, false],
  ['both', { tradeBills: true, costCodes: codes }, true, true],
])('%s: the bill sheet', async (_n, extra, due, code) => {
  await open(extra)
  expect([!!screen.queryByLabelText('Due date'), !!screen.queryByLabelText('Cost code')]).toEqual([due, code])
  fireEvent.change(screen.getByLabelText('Amount $'), { target: { value: '50' } })
  if (due) fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2027-01-20' } })
  await act(async () => { fireEvent.click(screen.getByText('Record bill')) })
  expect(['dueDate' in posts[0], 'costCode' in posts[0]]).toEqual([due, code])
  if (due) expect(posts[0].dueDate).toBe('2027-01-20')
})

it.each([['neither', {}, 'INPUT'], ['trade bills, no Project tools', { tradeBills: true }, null], ['both', { tradeBills: true, costCodes: codes }, 'SELECT']])('%s: the order line\u2019s cost code', async (_n, extra, tag) => {
  await open(extra)
  fireEvent.click(screen.getByText('Close'))
  fireEvent.click(screen.getByText('Edit'))
  expect(screen.queryByLabelText('Cost code (optional)')?.tagName ?? null).toBe(tag)
})
