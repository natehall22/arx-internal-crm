import { bonusApprovedSoFar, bonusShowFromParam, bonusTiles, computeBonusStats, type BonusRow } from '@/lib/bonus-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'

const W: TickerWindows = { weekStart: '2026-01-11T05:00:00.000Z', soFarEnd: '2026-01-15T05:00:00.000Z', weekEnd: '2026-01-18T05:00:00.000Z', prevWeekStart: '2026-01-04T05:00:00.000Z', prevSoFarEnd: '2026-01-08T05:00:00.000Z' }
const rows: BonusRow[] = [
  { status: 'pending_approval', amount: 250, reviewed_at: null },
  { status: 'pending_approval', amount: 100.5, reviewed_at: null },
  { status: 'approved', amount: 75, reviewed_at: '2026-01-12T12:00:00Z' },
  { status: 'paid', amount: 50, reviewed_at: '2026-01-13T12:00:00Z' },
  { status: 'approved', amount: 20, reviewed_at: '2026-01-05T12:00:00Z' },
  { status: 'rejected', amount: 10, reviewed_at: '2026-01-12T12:00:00Z' },
]
it('counts waiting and unpaid as points in time and approvals as the week so far', () => {
  expect(computeBonusStats(rows, W)).toEqual({ waiting: 2, waitingCents: 35050, unpaid: 2, unpaidCents: 9500, approved: 2, approvedPrev: 1 })
})
it('the tile and the week list use one predicate (a rejected line is never approved)', () => {
  expect(rows.filter((r) => bonusApprovedSoFar(r, W)).length).toBe(computeBonusStats(rows, W).approved)
})
it('dashes when nothing loaded; show ids allow-listed', () => {
  expect(bonusTiles(null).every((t) => t.value === null)).toBe(true)
  expect(bonusTiles(computeBonusStats(rows, W))[0].hint).toBe('$351')
  expect(bonusShowFromParam('approved_week')).toBe('approved_week')
  expect(bonusShowFromParam('paid')).toBeNull()
})
