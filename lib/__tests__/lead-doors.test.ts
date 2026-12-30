import { currentTroubles, doorStatus, goneQuiet, heldPeople, type DoorSource, type TurnedAwayReason, type TurnedAwayRow } from '@/lib/lead-doors'

const NOW = new Date('2026-12-30T15:00:00Z')
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString()
const src = (extra: Partial<DoorSource> = {}): DoorSource => ({ id: 's1', name: 'Website', is_active: true, webhook_enabled: true, last_lead_at: null, ...extra })
let n = 0
const row = (reason: TurnedAwayReason, created_at: string, extra: Partial<TurnedAwayRow> = {}): TurnedAwayRow => ({ id: `r${++n}`, lead_source_id: 's1', source_name: 'Website', reason, details: { name: 'Pat', phone: '8505550100' }, created_at, told_at: null, cleared_at: null, ...extra })

describe('what is going wrong now', () => {
  test('one real person at a door that is off is enough; once it is back on it is over', () => {
    expect(currentTroubles([row('off', ago(1))], [src({ is_active: false })], NOW)).toEqual([expect.objectContaining({ doorId: 's1', reason: 'off', tell: true })])
    expect(currentTroubles([row('off', ago(1))], [src()], NOW)).toEqual([])
  })
  test('told once: not again for later tries, nor within a week of a lead getting in between', () => {
    const told = row('save_failed', ago(3), { told_at: ago(3) })
    expect(currentTroubles([told, row('save_failed', ago(1))], [src()], NOW)[0].tell).toBe(false)
    expect(currentTroubles([told, row('save_failed', ago(1))], [src({ last_lead_at: ago(2) })], NOW)[0].tell).toBe(false)
    expect(currentTroubles([{ ...told, told_at: ago(9), created_at: ago(9) }, row('save_failed', ago(1))], [src({ last_lead_at: ago(2) })], NOW)[0].tell).toBe(true)
  })
  test('a lead through the new link does not hide a form still on the old one', () => {
    const rows = [row('old_link', ago(2))]
    expect(currentTroubles(rows, [src({ last_lead_at: ago(0, 1) })], NOW)).toHaveLength(1)
    expect(currentTroubles([row('save_failed', ago(2))], [src({ last_lead_at: ago(0, 1) })], NOW)).toHaveLength(0)
  })
  test('likely spam is never told; a stray post without a link needs a second one; a month of silence ends it', () => {
    expect(currentTroubles(Array.from({ length: 50 }, () => row('visitor_limit', ago(0, 1))), [src()], NOW)).toEqual([])
    const stray = () => row('unknown_link', ago(1), { lead_source_id: null, source_name: null })
    expect(currentTroubles([stray()], [src()], NOW)).toEqual([])
    expect(currentTroubles([stray(), stray()], [src()], NOW)).toEqual([expect.objectContaining({ doorId: null, name: 'Your website' })])
    expect(currentTroubles([row('old_link', ago(40))], [src()], NOW)).toEqual([])
  })
  test('cleared is over; a try after that starts again', () => {
    expect(currentTroubles([row('old_link', ago(9), { cleared_at: ago(8), told_at: ago(9) })], [src()], NOW)).toEqual([])
    expect(currentTroubles([row('old_link', ago(9), { cleared_at: ago(8), told_at: ago(9) }), row('old_link', ago(0, 2))], [src()], NOW)[0]).toMatchObject({ tell: true, since: ago(0, 2) })
  })
})

describe('gone quiet', () => {
  const every = (days: number, count: number, lastAgo: number) => Array.from({ length: count }, (_, i) => ago(lastAgo + i * days))
  test('a lead every two days, then eight days of nothing', () => {
    expect(goneQuiet(every(2, 30, 8), NOW)).toMatchObject({ days: 8, longestDays: 2, isNews: true })
    expect(goneQuiet(every(2, 30, 6), NOW)).toBeNull() // under a week is never news
  })
  test('a small company with a lead every ten days is left alone until twice that', () => {
    expect(goneQuiet(every(10, 10, 15), NOW)).toBeNull()
    expect(goneQuiet(every(10, 10, 21), NOW)).toMatchObject({ days: 21, longestDays: 10 })
  })
  test('too few leads to know: never said', () => {
    expect(goneQuiet(every(3, 7, 60), NOW)).toBeNull()
    expect(goneQuiet(every(1, 20, 20), NOW)).toBeNull() // one busy fortnight is not a habit
    expect(goneQuiet([], NOW)).toBeNull()
  })
  test('an old silence is shown but is not news', () => {
    expect(goneQuiet(every(2, 30, 60), NOW)).toMatchObject({ isNews: false })
  })
})

test('the words, on the company’s own day', () => {
  const tz = 'America/New_York'
  expect(doorStatus(src(), [], null, tz).words).toBe('Never used')
  // 2 AM on the 4th in London is the evening of the 3rd at the company.
  expect(doorStatus(src({ last_lead_at: '2026-12-04T02:00:00Z' }), [], null, tz).words).toBe('Working. Last lead Dec 3')
  const rows = Array.from({ length: 12 }, (_, i) => row('off', i ? ago(1) : '2026-12-07T15:00:00Z'))
  const off = src({ is_active: false, last_lead_at: '2026-11-01T12:00:00Z' })
  expect(doorStatus(off, currentTroubles(rows, [off], NOW), null, tz).words).toBe('Turning leads away since Dec 7 (12 tries)')
  expect(doorStatus(off, [], null, tz)).toEqual({ state: 'off', words: 'Off. Last lead Nov 1' })
  expect(doorStatus(src({ webhook_enabled: false, request_page: true }), [], null, tz).state).toBe('never')
})

test('someone who tried three times is one person with everything they wrote', () => {
  const at = (d: number, details: TurnedAwayRow['details']) => row('old_link', ago(d), { details })
  const people = heldPeople([at(3, { name: 'Pat', email: 'P@x.test', message: 'First' }), at(1, { name: 'Pat Lee', email: 'p@x.test', phone: '850', message: 'Second' }), at(2, { email: 'p@x.test', message: 'First' }), at(1, null), at(1, { name: 'Nobody to call' })], [src()])
  expect(people).toHaveLength(1)
  expect(people[0]).toMatchObject({ tries: 3, door: 'Website', details: { name: 'Pat Lee', message: 'Second\n\nFirst' } })
  expect(people[0].rowIds).toHaveLength(3)
})
