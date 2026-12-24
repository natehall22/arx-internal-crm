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

describe('days since a quote was sent: the company calendar, not 24-hour blocks', () => {
  const NY = 'America/New_York'
  const days = (iso: string, today: string) => require('@/lib/proposal-tiles').daysSince(iso, today, NY)
  it('late yesterday evening is yesterday, however few hours ago', () => {
    expect(days('2026-12-24T04:30:00Z', '2026-12-24')).toBe(1) // 11:30 pm on the 23rd in New York
    expect(days('2026-12-24T05:30:00Z', '2026-12-24')).toBe(0)
  })
  it('a week with a 23-hour day (March) and one with a 25-hour day (November) count one per date', () => {
    expect(days('2027-03-13T17:00:00Z', '2027-03-15')).toBe(2)
    expect(days('2027-03-14T04:30:00Z', '2027-03-14')).toBe(1)
    expect(days('2026-11-01T03:30:00Z', '2026-11-02')).toBe(2) // 11:30 pm on Oct 31
    expect(days('2026-11-02T04:30:00Z', '2026-11-02')).toBe(1) // 11:30 pm on Nov 1, the 25-hour day
  })
  it('an unreadable or future time says nothing', () => {
    expect(days('nope', '2026-12-24')).toBeNull()
    expect(days('2026-12-30T12:00:00Z', '2026-12-24')).toBeNull()
  })
})
