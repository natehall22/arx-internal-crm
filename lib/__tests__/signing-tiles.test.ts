import { computeSigningStats, signingMatches, signingShowFromParam, signingTiles } from '@/lib/signing-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'

const W: TickerWindows = { weekStart: '2026-01-11T05:00:00.000Z', soFarEnd: '2026-01-15T05:00:00.000Z', weekEnd: '2026-01-18T05:00:00.000Z', prevWeekStart: '2026-01-04T05:00:00.000Z', prevSoFarEnd: '2026-01-08T05:00:00.000Z' }
const NOW = Date.parse('2026-01-14T12:00:00Z')
const rows = [
  { status: 'pending', created_at: '2026-01-12T12:00:00Z', expires_at: '2026-02-12T12:00:00Z' },
  { status: 'pending', created_at: '2026-01-05T12:00:00Z', expires_at: '2026-02-05T12:00:00Z' },
  { status: 'completed', created_at: '2026-01-02T12:00:00Z', completed_at: '2026-01-13T12:00:00Z' },
  { status: 'completed', created_at: '2026-01-01T12:00:00Z', completed_at: '2026-01-06T12:00:00Z' },
  { status: 'declined', created_at: '2026-01-02T12:00:00Z' },
  { status: 'pending', created_at: '2025-12-02T12:00:00Z', expires_at: '2026-01-02T12:00:00Z' }, // pending and past its expiry = expired, not waiting
  { status: 'voided', created_at: '2026-01-13T12:00:00Z' },
]
it('counts waiting / stuck now and sent / signed against the same weekdays last week', () => {
  expect(computeSigningStats(rows, W, NOW)).toEqual({ waiting: 2, stuck: 2, sent: 2, sentPrev: 1, signed: 1, signedPrev: 1 })
})
it('a tile and its list use the same predicate', () => {
  const s = computeSigningStats(rows, W, NOW)
  expect(rows.filter((r) => signingMatches(r, 'waiting', W, NOW)).length).toBe(s.waiting)
  expect(rows.filter((r) => signingMatches(r, 'stuck', W, NOW)).length).toBe(s.stuck)
  expect(rows.filter((r) => signingMatches(r, 'sent_week', W, NOW)).length).toBe(s.sent)
  expect(rows.filter((r) => signingMatches(r, 'signed_week', W, NOW)).length).toBe(s.signed)
  expect(rows.filter((r) => signingMatches(r, null, W, NOW)).length).toBe(rows.length)
})
it('a full page is a floor ("+") with no change line; no week = dashes', () => {
  const t = signingTiles(computeSigningStats(rows, W, NOW), true)
  expect(t[0].value).toBe('2+')
  expect(t[1].compare).toBeUndefined()
  expect(signingTiles(null, false).every((x) => x.value === null)).toBe(true)
  expect(signingShowFromParam('stuck')).toBe('stuck')
  expect(signingShowFromParam('x')).toBeNull()
})
