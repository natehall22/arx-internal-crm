import { computeProposalStats, proposalTiles, proposalViewFromParam, sentSoFar, acceptedSoFar } from '@/lib/proposal-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'

const W: TickerWindows = { weekStart: '2026-01-11T05:00:00.000Z', soFarEnd: '2026-01-15T05:00:00.000Z', weekEnd: '2026-01-18T05:00:00.000Z', prevWeekStart: '2026-01-04T05:00:00.000Z', prevSoFarEnd: '2026-01-08T05:00:00.000Z' }
const rows = [
  { status: 'draft' },
  { status: 'sent', sent_at: '2026-01-12T15:00:00Z' },
  { status: 'sent', sent_at: '2026-01-05T15:00:00Z' }, // last week, same weekdays
  { status: 'sent', sent_at: '2026-01-09T15:00:00Z' }, // last week, AFTER the same weekdays: in neither window
  { status: 'accepted', sent_at: '2026-01-06T15:00:00Z', accepted_at: '2026-01-13T15:00:00Z', total: 1000 },
  { status: 'accepted', accepted_at: '2026-01-06T15:00:00Z', total: 500 },
  { status: 'accepted', total: 700 }, // no accepted_at: in no window
]

describe('computeProposalStats', () => {
  it('counts windows from the company calendar and keeps drafts / waiting as points in time', () => {
    expect(computeProposalStats(rows, W)).toEqual({ sent: 1, sentPrev: 2, drafts: 1, waiting: 3, accepted: 1, acceptedPrev: 1, acceptedValue: 1000 })
  })
  it('a view filter and a tile count the same rows', () => {
    expect(rows.filter((r) => sentSoFar(r, W)).length).toBe(computeProposalStats(rows, W).sent)
    expect(rows.filter((r) => acceptedSoFar(r, W)).length).toBe(computeProposalStats(rows, W).accepted)
  })
})

describe('proposalTiles', () => {
  const stats = computeProposalStats(rows, W)
  it('uses the company word and opens a view each', () => {
    const t = proposalTiles(stats, 'Quote', true)
    expect(t[0].label).toBe('Quotes sent this week')
    expect(t.every((x) => x.href?.startsWith('/proposals?view='))).toBe(true)
  })
  it('a dollar figure appears only for someone who may see money', () => {
    expect(proposalTiles(stats, 'Proposal', true)[3].hint).toBe('$1,000')
    expect(proposalTiles(stats, 'Proposal', false)[3].hint).toBeUndefined()
    expect(JSON.stringify(proposalTiles(stats, 'Proposal', false))).not.toMatch(/\$/)
  })
  it('dashes, never zeros, when the week did not load', () => {
    expect(proposalTiles(null, 'Proposal', true).every((x) => x.value === null)).toBe(true)
  })
})

it('only known view ids pass', () => {
  expect(proposalViewFromParam('drafts')).toBe('sys:drafts')
  expect(proposalViewFromParam('constructor')).toBeUndefined()
})

describe('acceptedValueAllTime', () => {
  it('sums only accepted totals, whatever the week', () => {
    const { acceptedValueAllTime } = require('@/lib/proposal-tiles')
    expect(acceptedValueAllTime([{ status: 'accepted', total: 100 }, { status: 'accepted', total: '50.5' as never }, { status: 'sent', total: 999 }, { status: 'accepted', total: null }])).toBe(150.5)
  })
})
