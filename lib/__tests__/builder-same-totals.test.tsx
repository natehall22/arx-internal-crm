/**
 * Real-shaped quotes opened, reviewed and saved again on the real screen: the bar's total, the review and everything sent to the server.
 * The snapshot was recorded on the builder BEFORE the 2026-12-27 layout work, so a layout change can never move money or a saved field.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

let search = ''
let features: Record<string, unknown> = {}
let profileId = 'roofing'
const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' }))
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => {
  const { resolveOrgProfile } = jest.requireActual('@/lib/org-profile')
  const seen: Record<string, unknown> = {}
  return {
    useOrgFeatures: () => features,
    useOrgProfile: () => (seen[profileId] ??= resolveOrgProfile(profileId === 'roofing' ? {} : { profile: { id: profileId } })),
    useOrgBrandNames: () => ({ original: false }),
    useOrgTimeZone: () => 'America/New_York',
    useRoofingWord: () => (a: string) => a,
  }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'

type Row = Record<string, unknown>
let n = 0
const line = (name: string, unit: string, quantity: number, unit_price: number, more: Row = {}): Row => ({ id: `l${++n}`, category: 'General', name, description: '', unit, quantity, unit_price, line_total: Math.round(quantity * unit_price * 100) / 100, is_adder: false, show_to_customer: true, ...more })
const RATES = { enabled: true, rates: [{ id: 'nc', name: 'NC', percent: 4.75, active: true }, { id: 'co', name: 'Cabarrus', percent: 2.25, active: true }], defaultRateIds: ['nc', 'co'] }
const taxed = { tax_lines: [{ id: 'nc', name: 'NC', percent: 4.75, amount_cents: 1 }, { id: 'co', name: 'Cabarrus', percent: 2.25, amount_cents: 1 }] }
const lawn = { features: { squaresPricing: false, quoteApproval: true, servicePlans: true }, profileId: 'lawn_landscape' }
const roof = { features: { squaresPricing: true, quoteApproval: false, servicePlans: false }, profileId: 'roofing' }
const plan = (more: Row = {}) => line('Weekly mowing', 'visit', 1, 45, { line_total: 0, service_plan_template_id: 't1', plan_start_date: '2027-03-01', plan_weekday: 2, ...more })
const SOD = { id: 'sod', name: 'Sod pallet', category: 'Sod', unit: 'pallet', unit_price: 200, is_adder: false, visibility: 'all', is_taxable: true, quantity_breaks: [{ minQty: 10, price: 195 }], small_order: { belowQty: 5, price: 75, label: 'Small order charge' }, coverage_sqft: 475 }

const SHAPES: Array<[string, { features: Row; profileId: string; data?: Row; proposal?: Row; lines: Row[] }]> = [
  ['roofing with waste, add-ons and a typed tax rate', { ...roof,
    data: { roofingTypes: [{ id: 't1', name: 'Architectural', price_per_square: 451.2, is_default: true, color: '#111111' }], measurement: { id: 'm1', total_squares: 28.4, suggested_waste_percent: 12, ridges_lf: 40, hips_lf: 22, status: 'completed' } },
    proposal: { tax_rate: 7.25, measured_squares: 28.4, sold_waste_percent: 12, sold_squares: 31.81, title: 'Roofing Proposal' },
    lines: [line('Architectural Installation', 'square', 31.808, 451.2, { category: 'Roofing' }), line('Ridge Cap Shingles', 'square', 1.33, 0), line('Hip Cap Shingles', 'square', 0.73, 0), line('Box Vent', 'each', 4, 48.75, { is_adder: true }), line('Permit', 'job', 1, 175, { is_adder: true })] }],
  ['roofing with financing and a percent discount', { ...roof, proposal: { tax_rate: 0, discount_percent: 7.5, financing_available: true, financing_term_months: 120, financing_rate: 9.99 }, lines: [line('Metal roof', 'square', 22.4, 912.37), line('Skylight', 'each', 2, 689.99, { is_adder: true })] }],
  ['lawn with a recurring service beside one-time work', { ...lawn, proposal: taxed, lines: [line('Mulch install', 'yard', 8.5, 85.33), line('Clean-up', 'hour', 3.25, 62.5, { taxable: false }), plan()] }],
  ['recurring only', { ...lawn, proposal: taxed, lines: [plan()] }],
  ['options: ticked, unticked, and an optional service', { ...lawn, proposal: taxed, lines: [line('Beds', 'job', 1, 640), line('Edging', 'lf', 120, 3.15, { is_optional: true, optional_default_on: true }), line('Lighting', 'each', 6, 210, { is_optional: true, optional_default_on: false }), plan({ is_optional: true })] }],
  ['a dollar discount and a percent line', { ...lawn, proposal: { ...taxed, discount_amount: 133.37 }, lines: [line('Patio', 'sqft', 412, 18.35), line('Fuel charge', 'percent', 1, 3.5, { line_total: 0, price_type: 'percentage' }), line('Credit', 'each', 1, -55)] }],
  ['a small order: the automatic charge is counted, never sent', { ...lawn, data: { pricebookItems: [SOD] }, proposal: taxed, lines: [line('Sod pallet', 'pallet', 3, 200, { pricebook_item_id: 'sod' })] }],
  ['builder lots', { ...lawn, profileId: 'home_builder', proposal: { ...taxed, title: 'Lots 14 to 17' }, lines: [14, 15, 16, 17].map((lot, i) => line(`Lot ${lot}: front sod and irrigation`, 'lot', 1, 2310.5 + i * 41.25, { description: `Lot ${lot} · Oak Ridge` })) }],
  ['tax exempt, thirds of a cent', { ...lawn, data: { customerTaxExempt: true }, proposal: { tax_lines: [], tax_exempt: true }, lines: [line('Seed', 'lb', 3.333, 7.77), line('Lime', 'bag', 7, 4.99)] }],
]

beforeAll(() => { if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => `id-${++n}`, configurable: true }) })
afterEach(() => jest.restoreAllMocks())

it.each(SHAPES)('%s', async (_name, shape) => {
  search = 'proposal_id=p1'
  features = shape.features
  profileId = shape.profileId
  const saves: Row[] = []
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  const data = {
    role: 'admin', roofingTypes: [], pricebookItems: [], adders: [], priceLists: [], templates: [], financingPrograms: [], quoteColor: '#0b5d3b', opportunity: null,
    salesTax: shape.profileId === 'roofing' ? null : RATES, servicePlanTemplates: [{ id: 't1', name: 'Weekly mowing', basisLabel: 'per visit', schedule: 'Weekly', defaultPrice: 45 }],
    ...shape.data,
    existingProposal: { proposal: { id: 'p1', status: 'draft', title: 'Quote', customer_name: 'Pat Lee', customer_email: 'pat@example.com', customer_phone: '704-555-0100', customer_address: '1 Main St', total: 1, accent_color: '#0b5d3b', updated_at: '2026-12-01T00:00:00Z', ...shape.proposal }, lineItems: shape.lines },
  }
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) { saves.push(JSON.parse(String(init.body))); return { ok: true, status: 200, json: async () => ({ proposal: { id: 'p1' } }) } }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) }
  }) as never
  render(<Builder />)
  await screen.findByTestId('builder-total')
  const bar = screen.getByTestId('builder-total').textContent
  fireEvent.click(screen.getByRole('button', { name: /^Step \d, Review/ }))
  const review = Array.from(document.body.querySelectorAll('span, p')).filter((e) => e.children.length === 0).map((e) => e.textContent?.trim()).filter((t) => /^-?\$[\d,]+\.\d\d/.test(t ?? ''))
  fireEvent.click(screen.getByRole('button', { name: /^Save / }))
  await waitFor(() => expect(saves).toHaveLength(1))
  expect({ bar, review: Array.from(new Set(review)).sort(), saved: saves[0] }).toMatchSnapshot()
})
