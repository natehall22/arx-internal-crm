/** @jest-environment node */
import { buildDrawRequest, type DrawFacts } from '@/lib/funding/draw-request'
import type { FundingView } from '@/lib/funding/plan'
import { harnessFunding } from '../../e2e/funding-fixtures'

const planOf = (which: 'full' | 'attention'): FundingView => {
  const s = harnessFunding(which)
  if (!s.ready || !s.view) throw new Error('no plan')
  return s.view
}
const view = planOf('full')
const facts = (more: Partial<DrawFacts> = {}): DrawFacts => ({
  client: 'Hartwell', address: '12 Elm', jobNumber: '26-0037', permitNumber: null, changeOrders: [{ id: 'c', number: 'CO-001', description: 'Deck', deltaCents: 1200000, payerId: null }],
  inspections: [{ id: 'i', name: 'Rough', permit: 'Building', on: '2026-12-01', result: 'passed' }], waivers: [{ id: 'w', title: 'Lien waiver', on: '2026-12-02', signed: true }],
  photos: [{ id: 'p', href: '/x', caption: null, on: '2026-12-10' }], unsignedChangeOrders: [], ...more,
})
const build = (id: string, more?: Partial<DrawFacts>, v = view) => buildDrawRequest(v, id, facts(more))

it('the fourth draw: earlier draws, held to date, what is left, and the contract with its change orders', () => {
  const d = build('d4')!
  expect(d.earlier.map((r) => r.id)).toEqual(['d1', 'd2', 'd3'])
  expect(d.line).toMatchObject({ amountCents: 9500000, heldCents: 950000, netCents: 8550000 })
  expect(d).toMatchObject({ originalCents: 50000000, changeOrderCents: 1200000, contractCents: 51200000, shareCents: 47500000, askedToDateCents: 38000000, heldToDateCents: 3800000, leftCents: 9500000, since: '2026-10-02', askedOn: '2026-12-20' })
  expect(d.missing).toEqual([])
})

it('printed again later it is the same page: draws asked for after it are not on it', () => {
  const lines = view.lines.map((l) => (l.id === 'd1' ? { ...l, askedOn: '2026-10-01' } : l.id === 'd2' ? { ...l, askedOn: '2026-11-01' } : l.id === 'd3' ? { ...l, askedOn: '2026-12-01' } : l))
  const d = build('d2', {}, { ...view, lines })!
  expect(d.earlier.map((r) => r.id)).toEqual(['d1'])
  expect(d).toMatchObject({ askedToDateCents: 19000000, heldToDateCents: 1900000, since: '2026-10-01' })
})

it('an invoice put on the plan later (no asked day) counts as earlier by its place; a release lowers what is held and is not a draw', () => {
  const at = (id: string) => view.lines.find((l) => l.id === id)!
  const back = { ...at('d5'), id: 'r', label: 'Held money', kind: 'release' as const, amountCents: 1000000, heldCents: 0, netCents: 1000000, askedOn: '2026-12-21' }
  const lines = [...view.lines.map((l) => (l.id === 'd1' ? { ...l, askedOn: null, adopted: true } : l)), back]
  expect(build('d4', {}, { ...view, lines })!.earlier.map((r) => r.id)).toEqual(['d1', 'd2', 'd3'])
  expect(build('r', {}, { ...view, lines })).toMatchObject({ askedToDateCents: 38000000, heldToDateCents: 2800000, line: { release: true, netCents: 1000000 } })
})

it('what is missing is listed, by name; a failed inspection that passed later is not', () => {
  const inspection = (id: string, name: string, on: string, result: 'passed' | 'failed' | 'scheduled') => ({ id, name, permit: 'Building', on, result })
  const d = build('d4', {
    photos: [{ id: 'old', href: '/x', caption: null, on: '2026-09-01' }],
    waivers: [{ id: 'a', title: 'Old waiver', on: '2026-09-01', signed: true }, { id: 'b', title: 'Framer waiver', on: null, signed: false }],
    inspections: [inspection('1', 'Framing', '2026-11-01', 'failed'), inspection('2', 'Framing', '2026-11-05', 'passed'), inspection('3', 'Electrical', '2026-11-06', 'failed'), inspection('4', 'Final', '2027-02-01', 'scheduled')],
    unsignedChangeOrders: ['CO-002', 'CO-003'],
  })!
  expect(d.missing).toEqual(['No photos since the last draw.', 'Electrical failed and has not passed yet.', 'No signed lien waiver since the last draw.', 'Framer waiver is not signed yet.', 'Change order CO-002 and CO-003 are not signed, so they are not on this page.'])
  expect(d.waivers).toEqual([])
  expect(d.inspections.map((i) => i.id)).toEqual(['1', '2', '3'])
})

it('proof that cannot be read is said, never shown as none', () => {
  const m = build('d4', { photos: null, inspections: null, waivers: null, unsignedChangeOrders: null })!.missing
  expect(m).toHaveLength(4)
  expect(m.every((x) => x.includes('could not be read'))).toBe(true)
})

it('the bank approved less: the page keeps what was asked and what was approved apart', () => {
  expect(build('d4', {}, planOf('attention'))).toMatchObject({ askedCents: 9500000, line: { amountCents: 8000000, netCents: 7200000 } })
  expect(build('d4')!.askedCents).toBeNull()
})

it('only a bank or investor line has a request', () => {
  expect(build('dep')).toBeNull()
  expect(build('nope')).toBeNull()
})
