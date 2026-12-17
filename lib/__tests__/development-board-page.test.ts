import { filterGroups, groupByBuilder, pickDetailGroup, groupByBuilderAndDevelopment, groupMatchesSearch, nextNeededText, summarizeGroup, tradesUsed, type BoardLot, type BoardTrade, type CellState } from '@/lib/development-board'

const trades: BoardTrade[] = [{ slug: 'grade', label: 'Final grade' }, { slug: 'sod', label: 'Sod' }, { slug: 'irr', label: 'Irrigation' }]
const cell = (state: CellState) => ({ state, date: null, jobId: state === 'none' ? null : 'j', workOrderId: state === 'not_scheduled' || state === 'scheduled' ? 'w' : null })
function lot(id: string, builder: string, dev: string, c: Partial<Record<string, CellState>>, over: Partial<BoardLot> = {}): BoardLot {
  const cells = Object.fromEntries(trades.map((t) => [t.slug, cell(c[t.slug] ?? 'none')]))
  const next = trades.find((t) => cells[t.slug].state === 'not_scheduled' || cells[t.slug].state === 'scheduled')
  return { propertyId: id, customerId: builder, customerName: `Builder ${builder}`, community: dev, lot: id, address: `${id} Main St`, jobId: Object.values(c).some((s) => s && s !== 'none') ? `job-${id}` : null, cells, nextTrade: next?.slug ?? null, po: null, poRequired: builder === 'b1', workCents: null, stage: 'not_started', invoicedCents: null, ...over }
}

const lotsA = [
  lot('1', 'b1', 'Oak', { grade: 'done', sod: 'not_scheduled' }),
  lot('2', 'b1', 'Oak', { grade: 'not_scheduled' }),
  lot('3', 'b1', 'Oak', { grade: 'not_scheduled' }, { po: '77' }),
  lot('4', 'b1', 'Oak', {}),
  lot('5', 'b2', 'Pine', { grade: 'done' }, { stage: 'done' }),
]

describe('tradesUsed', () => {
  it('keeps only trades with work, in company order', () => {
    expect(tradesUsed(lotsA.slice(0, 4), trades).map((t) => t.slug)).toEqual(['grade', 'sod'])
  })
  it('a development with no crew work uses none', () => {
    expect(tradesUsed([lotsA[3]], trades)).toEqual([])
  })
})

describe('development summary', () => {
  const groups = groupByBuilderAndDevelopment(lotsA, trades).map((g) => summarizeGroup(g, trades))
  const oak = groups.find((g) => g.development === 'Oak')!
  it('counts lots done (work and all finished), what is needed next and missing POs', () => {
    expect(oak.stages.finished).toBe(0)
    expect(oak.needs).toEqual([{ slug: 'grade', label: 'Final grade', count: 2 }, { slug: 'sod', label: 'Sod', count: 1 }])
    expect(oak.poMissing).toBe(2) // b1 requires a PO: lots 1 and 2; lot 3 has a PO, lot 4 has no job
    expect(nextNeededText(oak)).toBe('Final grade on 2 lots · Sod on 1 lot')
  })
  it('a builder that does not require a PO (the default) never counts a missing one', () => {
    const off = summarizeGroup(groupByBuilderAndDevelopment(lotsA.slice(0, 4).map((l) => ({ ...l, poRequired: false })), trades)[0], trades)
    expect(off.poMissing).toBe(0)
    expect(off.poBlank).toBe(2) // the neutral Add PO # door still counts lots 1 and 2
  })
  it('all done / no crews yet wording', () => {
    const pine = groups.find((g) => g.development === 'Pine')!
    expect(pine.stages.finished).toBe(1)
    expect(nextNeededText(pine)).toBe('All crews done')
    expect(nextNeededText({ needs: [], hasWork: false })).toBe('No crews yet')
  })
  it('more than two needs collapse to +N more', () => {
    const s = summarizeGroup(groupByBuilderAndDevelopment([lot('9', 'b', 'X', { grade: 'scheduled' }), lot('8', 'b', 'X', { sod: 'scheduled' }), lot('7', 'b', 'X', { irr: 'scheduled' })], trades)[0], trades)
    expect(nextNeededText(s)).toBe('Final grade on 1 lot · Sod on 1 lot · +1 more')
  })
})

describe('grouping and filters', () => {
  const groups = groupByBuilderAndDevelopment(lotsA, trades).map((g) => summarizeGroup(g, trades))
  it('groups developments under their builder', () => {
    const s = groupByBuilder(groups)
    expect(s.map((x) => [x.customerId, x.groups.map((g) => g.development)])).toEqual([['b1', ['Oak']], ['b2', ['Pine']]])
  })
  it('search matches builder, development and lot/address', () => {
    expect(filterGroups(groups, { q: 'builder b2', needsNext: '' }).map((g) => g.development)).toEqual(['Pine'])
    expect(filterGroups(groups, { q: 'oak', needsNext: '' }).map((g) => g.development)).toEqual(['Oak'])
    expect(groupMatchesSearch(groups[0], '3 main')).toBe(true)
    expect(filterGroups(groups, { q: 'nothing', needsNext: '' })).toEqual([])
  })
  it('needs next keeps developments with a lot waiting on that trade', () => {
    expect(filterGroups(groups, { q: '', needsNext: 'sod' }).map((g) => g.development)).toEqual(['Oak'])
    expect(filterGroups(groups, { q: '', needsNext: 'irr' })).toEqual([])
  })
  it('a chip (`only`) keeps developments holding one of its lots; with needs next, one lot must meet both', () => {
    const oakLot = groups.find((g) => g.development === 'Oak')!.lots[0].propertyId
    const pineLot = groups.find((g) => g.development === 'Pine')!.lots[0].propertyId
    expect(filterGroups(groups, { q: '', needsNext: '', only: new Set([pineLot]) }).map((g) => g.development)).toEqual(['Pine'])
    expect(filterGroups(groups, { q: '', needsNext: '', only: new Set() })).toEqual([])
    expect(filterGroups(groups, { q: '', needsNext: 'sod', only: new Set([pineLot]) })).toEqual([])
    expect(filterGroups(groups, { q: '', needsNext: '', only: null })).toHaveLength(groups.length)
    expect(oakLot).toBeTruthy()
  })
})

describe('detail group comes from the URL, not from how many groups are loaded', () => {
  const unfiltered = [
    ...groupByBuilderAndDevelopment([lot('1', 'b1', 'Oak', { grade: 'done' }), lot('2', 'b1', 'Pine', { grade: 'done' }), lot('3', 'b2', 'Oak', { grade: 'done' })], trades),
  ]
  it('picks the one group named by builder + development even with other groups loaded', () => {
    const r = pickDetailGroup(unfiltered, 'b1', 'oak ')
    expect(r.kind).toBe('detail')
    if (r.kind === 'detail') expect([r.group.customerId, r.group.development]).toEqual(['b1', 'Oak'])
  })
  it('no builder given and two builders match = list; none = empty; no development = list', () => {
    expect(pickDetailGroup(unfiltered, '', 'Oak').kind).toBe('list')
    expect(pickDetailGroup(unfiltered, 'b2', 'Pine').kind).toBe('empty')
    expect(pickDetailGroup(unfiltered, 'b1', '').kind).toBe('list')
    expect(pickDetailGroup(unfiltered, '', 'Pine').kind).toBe('detail')
  })
  it('builder sections sort by builder name', () => {
    const gs = groupByBuilderAndDevelopment([lot('1', 'b2', 'X', {}, { customerName: 'Zed' }), lot('2', 'b1', 'Y', {}, { customerName: 'Alpha' })], trades).map((g) => summarizeGroup(g, trades))
    expect(groupByBuilder(gs).map((s) => s.customerName)).toEqual(['Alpha', 'Zed'])
  })
})
