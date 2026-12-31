/** The line cards' words and Undo: what a $0 line says, the one price-book button, and that taking a line out and putting it back saves the same quote. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

let search = 'proposal_id=p1'
jest.mock('next/navigation', () => { const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }; return { useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' } })
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => {
  const features = { squaresPricing: true, quoteApproval: false, servicePlans: false }
  const profile = jest.requireActual('@/lib/org-profile').resolveOrgProfile({})
  return { useOrgFeatures: () => features, useOrgProfile: () => profile, useOrgBrandNames: () => ({ original: false }), useOrgTimeZone: () => 'America/New_York', useRoofingWord: () => (a: string) => a }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), undo: jest.fn(() => 7), dismiss: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'
import { toast } from '@/components/ui/toast'

type Row = Record<string, unknown>
const row = (id: string, name: string, unit: string, quantity: number, unit_price: number, more: Row = {}): Row => ({ id, category: 'Roofing', name, description: '', unit, quantity, unit_price, line_total: Math.round(quantity * unit_price * 100) / 100, is_adder: false, ...more })
const LINES = [row('a', 'Architectural Installation', 'square', 28.63, 451.2), row('b', 'Ridge Cap Shingles', 'square', 0.96, 0), row('c', 'Hip Cap Shingles', 'square', 0.07, 0)]
let lines: Row[] = LINES
let types: Row[] = []
let saves: Row[] = []

beforeEach(() => {
  lines = LINES; types = []; saves = []
  ;(toast.undo as jest.Mock).mockClear()
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) { saves.push(JSON.parse(String(init.body))); return { ok: true, status: 200, json: async () => ({ proposal: { id: 'p1' } }) } }
    const data = { role: 'admin', roofingTypes: types, pricebookItems: [], adders: [], priceLists: [], financingPrograms: [], salesTax: { enabled: false, rates: [], defaultRateIds: [] },
      existingProposal: { proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_email: 'p@example.com', customer_phone: '7045550101', customer_address: '1 Main St', tax_rate: 0, total: 12917.86 }, lineItems: lines } }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) }
  }) as never
})
afterEach(() => jest.restoreAllMocks())

const open = async () => { render(<Builder />); await screen.findByRole('heading', { name: 'Project Items' }) }
const cards = () => screen.getAllByTestId('item-row')
const totals = () => cards().map((c) => c.querySelector('[data-testid=line-total]')?.textContent)
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const save = async () => { tap(/^Step \d, Review/); tap(/^Save /); await waitFor(() => expect(saves).toHaveLength(1)); const s = saves[0]; saves = []; return s }

it('caps beside a priced roof say Included; the units sit with the quantities and the list has its own total', async () => {
  await open()
  expect(totals()).toEqual(['$12,917.86', 'Included', 'Included'])
  expect(screen.getAllByTestId('qty-unit').map((u) => u.textContent)).toEqual(['sq', 'sq', 'sq'])
  expect(screen.getByTestId('lines-total').textContent).toBe('Items subtotal$12,917.86')
  tap(/^Step \d, Review/)
  expect(screen.queryByText(/have no price/)).toBeNull()
})

it('a $0 line that is not a cap, and caps with no priced roof, say No price', async () => {
  lines = [row('a', 'Architectural Installation', 'square', 28.63, 0), LINES[1], row('d', 'Vent', 'each', 1, 0)]
  await open()
  expect(totals()).toEqual(['$0.00No price', '$0.00No price', '$0.00No price'])
})

it('the price book is mentioned only when nothing else can price the job, as one button to it', async () => {
  await open()
  expect(screen.getByRole('link', { name: 'Add price book items' }).getAttribute('href')).toBe('/admin/pricing?tab=price-book')
})

it('a company with roofing types is never told its price book is empty', async () => {
  types = [{ id: 't1', name: 'Architectural', price_per_square: 451.2, is_default: true }]
  await open()
  expect(screen.queryByTestId('no-price-items')).toBeNull()
})

it('remove then Undo saves exactly what an untouched quote saves; a second Undo adds nothing', async () => {
  await open()
  const before = await save()
  cleanup()
  ;(toast.undo as jest.Mock).mockClear()
  await open()
  tap('Remove Ridge Cap Shingles')
  expect(cards()).toHaveLength(2)
  const [message, undo] = (toast.undo as jest.Mock).mock.calls[0]
  expect(message).toBe('Removed: Ridge Cap Shingles')
  act(() => { undo(); undo() })
  expect(cards()).toHaveLength(3)
  const after = await save()
  expect(after.lineItems).toEqual(before.lineItems)
  expect((after.proposal as Row).total).toBe((before.proposal as Row).total)
  expect((toast.dismiss as jest.Mock).mock.calls).toContainEqual([7])
})
