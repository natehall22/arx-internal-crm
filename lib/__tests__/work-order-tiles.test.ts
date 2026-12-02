import { computeWorkOrderStats, woDoneSoFar, woNeedsScheduling, woNewSoFar, workOrderTiles, workOrderViewFromParam } from '@/lib/work-order-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'

const W: TickerWindows = { weekStart: '2026-01-11T05:00:00.000Z', soFarEnd: '2026-01-15T05:00:00.000Z', weekEnd: '2026-01-18T05:00:00.000Z', prevWeekStart: '2026-01-04T05:00:00.000Z', prevSoFarEnd: '2026-01-08T05:00:00.000Z' }
const rows = [
  { status: 'pending', scheduled_date: null, created_at: '2026-01-12T12:00:00Z' },
  { status: 'scheduled', scheduled_date: '2026-01-20', created_at: '2026-01-05T12:00:00Z' },
  { status: 'completed', scheduled_date: '2026-01-06', created_at: '2026-01-02T12:00:00Z', completed_at: '2026-01-13T12:00:00Z' },
  { status: 'completed', scheduled_date: '2026-01-06', created_at: '2026-01-02T12:00:00Z', completed_at: '2026-01-06T12:00:00Z' },
  { status: 'cancelled', scheduled_date: null, created_at: '2026-01-02T12:00:00Z' },
  { status: 'completed', scheduled_date: null, created_at: '2025-12-01T12:00:00Z' }, // no completed_at: in no window
]

it('counts the week on the company calendar; a cancelled order is neither open nor done', () => {
  expect(computeWorkOrderStats(rows, W)).toEqual({ open: 2, needsScheduling: 1, created: 1, createdPrev: 1, done: 1, donePrev: 1 })
})
it('a tile and the view it opens use the same predicates', () => {
  const s = computeWorkOrderStats(rows, W)
  expect(rows.filter((r) => woNewSoFar(r, W)).length).toBe(s.created)
  expect(rows.filter((r) => woDoneSoFar(r, W)).length).toBe(s.done)
  expect(rows.filter(woNeedsScheduling).length).toBe(s.needsScheduling)
})
it('dashes when the week is unknown; view ids are allow-listed', () => {
  expect(workOrderTiles(null).every((t) => t.value === null)).toBe(true)
  expect(workOrderViewFromParam('new_week')).toBe('sys:new_week')
  expect(workOrderViewFromParam('__proto__')).toBeUndefined()
})
