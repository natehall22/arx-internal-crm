import { computeVisitStats, inFocusList, visitFocusFromParam, visitsOpenFrom, visitMatchesFocus, visitTiles, type VisitLite } from '@/lib/visit-tiles'

// Company week Sun 2026-03-08 .. Sat 2026-03-14 (the spring-forward week), today Wed 03-11. Calendar days: no clock, no DST.
const W = { weekStart: '2026-03-08', today: '2026-03-11' }
const v = (status: string, scheduledDate: string, subId: string | null = 'c1', userId: string | null = null): VisitLite => ({ status, scheduledDate, subId, userId })
const rows = [
  v('completed', '2026-03-09'), v('scheduled', '2026-03-13'), v('skipped', '2026-03-10'), v('cancelled', '2026-03-10'),
  v('completed', '2026-03-02'), // last week, inside the same weekdays
  v('completed', '2026-03-06'), // last week, after the same weekdays: calendar only
  v('skipped', '2026-03-03'),
  v('scheduled', '2026-03-12', null, null), // no crew, inside the next 7 days
  v('scheduled', '2026-03-12', null, 'u1'), // a person has it: has someone
  v('scheduled', '2026-03-25', null, null), // no crew but beyond the next 7 days
]

it('counts the company week, the same days last week, and the next 7 days', () => {
  expect(computeVisitStats(rows, W)).toEqual({ week: 5, weekPrev: 3, done: 1, donePrev: 1, skipped: 1, skippedPrev: 1, noCrew: 1 })
})
it('the board focus and the count use the same predicate', () => {
  const s = computeVisitStats(rows, W)
  expect(rows.filter((r) => visitMatchesFocus(r, 'nocrew') && r.scheduledDate <= '2026-03-17' && r.scheduledDate >= W.today).length).toBe(s.noCrew)
  expect(visitMatchesFocus(v('cancelled', '2026-03-10'), 'week')).toBe(false)
  expect(visitMatchesFocus(v('cancelled', '2026-03-10'), null)).toBe(true)
})
it('next Sunday: the week turns over and so far = the whole week once it ends', () => {
  const s = computeVisitStats([v('completed', '2026-03-14'), v('completed', '2026-03-07')], { weekStart: '2026-03-08', today: '2026-03-20' })
  expect(s.done).toBe(1)
  expect(s.donePrev).toBe(1)
})
it('tiles open a week and list; dashes when the numbers did not load', () => {
  const t = visitTiles(computeVisitStats(rows, W), W)
  expect(t.map((x) => x.href)).toEqual(['/ops/schedule?view=visits&from=2026-03-08&focus=week', '/ops/schedule?view=visits&from=2026-03-08&focus=done', '/ops/schedule?view=visits&from=2026-03-08&focus=skipped', '/ops/schedule?view=visits&from=2026-03-11&focus=nocrew'])
  expect(visitTiles(null, W).every((x) => x.value === null)).toBe(true)
  expect(visitFocusFromParam('done')).toBe('done')
  expect(visitFocusFromParam('x')).toBeNull()
})

// The tapped list shows the number on the tile: the link's day opens as it is, and the list uses the tile's own rows.
describe.each([
  ['a Sunday', '2026-03-08', '2026-03-08'],
  ['a Tuesday', '2026-03-08', '2026-03-10'],
  ['year end (Thu Dec 31, week Dec 27 - Jan 2)', '2026-12-27', '2026-12-31'],
])('a tile tapped on %s', (_name, weekStart, today) => {
  const plus = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
  // Every status, every day from two weeks before to two weeks after, one more per day back so a wrong week shows.
  const all = Array.from({ length: 29 }, (_, i) => i - 14).flatMap((n) =>
    Array.from({ length: (n + 15) % 4 + 1 }, () => [v('completed', plus(weekStart, n)), v('skipped', plus(weekStart, n)), v('scheduled', plus(weekStart, n), null, null)]).flat()
  )
  const week = { weekStart, today }
  const stats = computeVisitStats(all, week)
  it.each(visitTiles(stats, week).map((t) => [t.key, t] as const))('%s', (_key, tile) => {
    const q = new URL(tile.href as string, 'http://x').searchParams
    const focus = visitFocusFromParam(q.get('focus'))
    // The company week starts Monday, the tiles on Sunday.
    const from = visitsOpenFrom(q.get('from'), focus, today, 1)
    const listed = all.filter((r) => r.scheduledDate >= from && r.scheduledDate <= plus(from, 6) && inFocusList(r, focus, today))
    expect(listed.length).toBe(tile.value)
  })
})

it('a link with no tile opens on the company week holding its day', () => {
  expect(visitsOpenFrom('2026-03-08', null, '2026-03-11', 1)).toBe('2026-03-02')
  expect(visitsOpenFrom(undefined, null, '2027-01-02', 1)).toBe('2026-12-28')
  expect(visitsOpenFrom('nonsense', 'week', '2026-03-11', 1)).toBe('2026-03-09')
})
