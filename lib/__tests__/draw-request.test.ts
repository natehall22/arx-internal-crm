/** @jest-environment node */
import { buildDrawRequest, isLienWaiver, type DrawFacts, type DrawWaiver } from '@/lib/funding/draw-request'
import type { FundingLine, FundingView } from '@/lib/funding/plan'
import type { PermitInspection } from '@/lib/job-permits'
import { harnessFunding } from '../../e2e/funding-fixtures'

const planOf = (which: 'full' | 'attention'): FundingView => {
  const s = harnessFunding(which)
  if (!s.ready || !s.view) throw new Error('no plan')
  return s.view
}
const view = planOf('full')
const seen = (id: string, type: string, date: string, result: PermitInspection['result'], more: Partial<PermitInspection> = {}): PermitInspection => ({ id, type, date, result, note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: `${date}T12:00:00Z`, ...more })
const waiver = (id: string, on: string | null, state: DrawWaiver['state'] = 'signed'): DrawWaiver => ({ id, title: id, on, by: null, state })
const facts = (more: Partial<DrawFacts> = {}): DrawFacts => ({
  client: 'Hartwell', address: '12 Elm', jobNumber: '26-0037', permitNumber: null, changeOrders: [{ id: 'c', number: 'CO-001', description: 'Deck', deltaCents: 1200000, payerId: null }],
  inspections: [{ permit: 'Building', list: [seen('i', 'Rough', '2026-12-01', 'passed')] }], waivers: [waiver('w', '2026-12-02')],
  photos: [{ id: 'p', href: '/x', caption: null, on: '2026-12-10' }], unsignedChangeOrders: [], signed: { cents: 51200000 },
  paidByOthers: new Map([['i-d1', 8550000], ['i-d2', 8550000], ['i-d3', 8550000]]), ...more,
})
const build = (id: string, more?: Partial<DrawFacts>, v = view) => buildDrawRequest(v, id, facts(more))
const withLine = (id: string, more: Partial<FundingLine>, v = view): FundingView => ({ ...v, lines: v.lines.map((l) => (l.id === id ? { ...l, ...more } : l)) })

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

it('what is missing is listed, by name', () => {
  const d = build('d4', {
    photos: [{ id: 'old', href: '/x', caption: null, on: '2026-09-01' }],
    waivers: [waiver('Old lien waiver', '2026-09-01'), waiver('Framer lien waiver', null, 'waiting')],
    unsignedChangeOrders: ['CO-002', 'CO-003'],
  })!
  expect(d.missing).toEqual(['No photos since the last draw.', 'No signed lien waiver since the last draw.', 'Framer lien waiver is not signed yet.', 'Change order CO-002 and CO-003 are not signed, so they are not on this page.'])
  expect(d.waivers).toEqual([])
})

it('a file only named a lien waiver never counts as signed: the office is told to check it, and the warning stays', () => {
  const d = build('d4', { waivers: [waiver('BLANK lien waiver.pdf', '2026-12-02', 'check')] })!
  expect(d.missing).toEqual(['No signed lien waiver since the last draw.', 'BLANK lien waiver.pdf: check that it is signed. It prints only if you say so below.'])
  expect(d.waivers.map((w) => w.state)).toEqual(['check'])
})

it('a failed inspection stays in the warning until it passes: booked again does not clear it, and on one day the later answer counts', () => {
  const failed = (list: PermitInspection[]) => build('d4', { inspections: [{ permit: 'Building', list: [seen('ok', 'Framing', '2026-11-01', 'passed'), ...list] }] })!.missing
  const f = seen('f', 'Electrical', '2026-12-10', 'failed', { createdAt: '2026-12-10T09:00:00Z' })
  const said = ['Electrical failed and has not passed yet.']
  expect(failed([f])).toEqual(said)
  expect(failed([f, seen('b', 'Electrical', '2026-12-19', 'scheduled', { reinspectionOf: 'f' })])).toEqual(said)
  expect(failed([seen('p', 'Electrical', '2026-12-10', 'passed', { createdAt: '2026-12-10T15:00:00Z' }), f])).toEqual([])
  expect(failed([f, seen('p', 'Electrical', '2026-12-10', 'passed', { createdAt: '2026-12-10T08:00:00Z' })])).toEqual(said)
  // Another permit's pass answers nothing here.
  expect(build('d4', { inspections: [{ permit: 'A', list: [f] }, { permit: 'B', list: [seen('p', 'Electrical', '2026-12-11', 'passed')] }] })!.missing).toEqual(said)
})

it('printed again after the next draw: photos, waivers and inspections stop at the day the next one was asked for', () => {
  const v = withLine('d1', { askedOn: '2026-09-01' }, withLine('d2', { askedOn: '2026-10-01' }, withLine('d3', { askedOn: '2026-11-01' })))
  const photo = (id: string, on: string) => ({ id, href: '/x', caption: null, on })
  const d = build('d2', {
    photos: [photo('before', '2026-08-30'), photo('mine', '2026-09-20'), photo('next', '2026-11-01'), photo('later', '2026-12-01')],
    waivers: [waiver('mine', '2026-10-05'), waiver('later', '2026-12-01')],
    inspections: [{ permit: 'B', list: [seen('mine', 'Framing', '2026-10-02', 'passed'), seen('later', 'Final', '2026-12-01', 'failed')] }],
  }, v)!
  expect([d.photos, d.waivers, d.inspections].map((l) => l.map((x) => x.id))).toEqual([['mine'], ['mine'], ['mine']])
  expect(d).toMatchObject({ since: '2026-09-01', until: '2026-11-01', missing: [] })
})

it('the Paid column is the bank\'s money only; paid through the client, it is all of it', () => {
  const paid = (more: Partial<DrawFacts>, v = view) => build('d4', more, v)!.earlier.map((r) => r.paidCents)
  expect(paid({ paidByOthers: new Map([['i-d1', 8250000], ['i-d2', 8550000]]) })).toEqual([8250000, 8550000, 0])
  expect(paid({ paidByOthers: new Map() }, withLine('d1', { viaClient: true }))).toEqual([8550000, 0, 0])
})

it('a draw the plan calls paid with no bank payment on its invoice is said', () => {
  expect(build('d4', { paidByOthers: new Map([['i-d2', 8550000], ['i-d3', 8550000]]) })!.missing).toEqual(['Draw 1 Foundation is paid, but no bank payment is on its invoice.'])
})

it('lien is a word of its own in a lien waiver\'s name', () => {
  expect(['Lien waiver', 'framer_lien_waiver.pdf', 'Lien Waivers - Smith.pdf', 'waiver of liens.pdf', 'LIEN-WAIVER.PDF'].map(isLienWaiver)).toEqual([true, true, true, true, true])
  expect(['Client waiver', 'Client photo waiver', 'client_waiver.pdf', 'Alien waiver', 'Pool liability waiver.pdf', 'Lien notice', null].map(isLienWaiver)).toEqual([false, false, false, false, false, false, false])
})

it('the held percent prints only when it really gives the held amount', () => {
  expect(build('d4')!.heldBps).toBe(1000)
  expect(build('d4', {}, { ...view, payers: view.payers.map((p) => ({ ...p, held_bps: 500 })) })!.heldBps).toBeNull()
})

it('an edited invoice, and a price that did not follow the signed papers, are said', () => {
  expect(build('d4', {}, withLine('d2', { invoiceDiffCents: 100000 }))!.missing[0]).toContain('The invoice for Draw 2 Framing bills $85,500, but the plan and this page say')
  expect(build('d4', { signed: { cents: 52000000 } })!.missing[0]).toContain("The job's price is $512,000, but the signed contract and change orders add up to $520,000.")
  // A change order that starts from another price, or a contract that cannot be read, are said too; only "no signed contract here" is quiet.
  expect(build('d4', { signed: { unknown: 'change_order_chain_conflict' } })!.missing).toEqual([expect.stringContaining('starts from a different price than the signed contract')])
  expect(build('d4', { signed: { unknown: 'error' } })!.missing).toEqual([expect.stringContaining('could not be read')])
  expect(build('d4', { signed: { unknown: 'no_signed_contract' } })!.missing).toEqual([])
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
