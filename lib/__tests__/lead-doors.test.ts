import { currentTroubles, doorStatus, goneQuiet, heldPeople, lastNotKept, rowToDrop, type RoomRow, type DoorSource, type HeldRow, type TurnedAwayReason, type TurnedAwayRow } from '@/lib/lead-doors'

const NOW = new Date('2026-12-30T15:00:00Z')
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString()
const src = (extra: Partial<DoorSource> = {}): DoorSource => ({ id: 's1', name: 'Website', is_active: true, webhook_enabled: true, last_lead_at: null, ...extra })
let n = 0
const row = (reason: TurnedAwayReason, created_at: string, extra: Partial<TurnedAwayRow> = {}): TurnedAwayRow => ({ id: `r${++n}`, lead_source_id: 's1', source_name: 'Website', reason, created_at, sent_from: null, told_at: null, fixed_at: null, ...extra })

describe('what is going wrong now', () => {
  test('one real person at a door that is off is enough; once it is back on it is over', () => {
    expect(currentTroubles([row('off', ago(1))], [src({ is_active: false })], NOW)).toEqual([expect.objectContaining({ doorId: 's1', reason: 'off', tell: 'first' })])
    expect(currentTroubles([row('off', ago(1))], [src()], NOW)).toEqual([])
  })
  test('told once: not again for later tries, nor within a week of a lead getting in between', () => {
    const told = row('save_failed', ago(3), { told_at: ago(3) })
    expect(currentTroubles([told, row('save_failed', ago(1))], [src()], NOW)[0].tell).toBeNull()
    expect(currentTroubles([told, row('save_failed', ago(1))], [src({ last_lead_at: ago(2) })], NOW)[0].tell).toBeNull()
    expect(currentTroubles([{ ...told, told_at: ago(9), created_at: ago(9) }, row('save_failed', ago(1))], [src({ last_lead_at: ago(2) })], NOW)[0].tell).toBe('first')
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
  test('fixed is over; one try after that is told again, however soon', () => {
    expect(currentTroubles([row('old_link', ago(9), { fixed_at: ago(8), told_at: ago(9) })], [src()], NOW)).toEqual([])
    expect(currentTroubles([row('old_link', ago(9), { fixed_at: ago(8), told_at: ago(9) }), row('old_link', ago(0, 2))], [src()], NOW)[0]).toMatchObject({ tell: 'first', since: ago(0, 2) })
  })
})

test('fixed an hour ago and it happens again: told, with one try even where three are needed', () => {
  const before = [1, 2, 3].map((h) => row('no_trap', ago(0, h + 1), { fixed_at: ago(0, 1), told_at: ago(0, 2) }))
  expect(currentTroubles([...before, row('no_trap', ago(0))], [src()], NOW)).toEqual([expect.objectContaining({ tell: 'first' })])
})

test('still going on a week after it was told: one reminder a week, and none when nobody was turned away since', () => {
  const told = row('old_link', ago(20), { told_at: ago(8) })
  expect(currentTroubles([told], [src()], NOW)[0].tell).toBeNull()
  expect(currentTroubles([told, row('old_link', ago(1))], [src()], NOW)[0].tell).toBe('reminder')
  expect(currentTroubles([told, row('old_link', ago(2), { told_at: ago(1) }), row('old_link', ago(0, 1))], [src()], NOW)[0].tell).toBeNull()
})

test('junk with no known link hides no real website, and cannot ring the bell without end', () => {
  const from = (site: string | null, extra: Partial<TurnedAwayRow> = {}) => [1, 2].map((h) => row('unknown_link', ago(0, h), { lead_source_id: null, source_name: null, sent_from: site, ...extra }))
  const t = currentTroubles([...from('junk.test', { told_at: ago(0, 1) }), ...from('www.acme.test')], [], NOW)
  expect(t.map((x) => [x.name, x.tell])).toEqual(expect.arrayContaining([['junk.test', null], ['www.acme.test', 'first']]))
  const many = currentTroubles(['a', 'b', 'c', 'd', 'e'].flatMap((x) => from(`${x}.test`)), [], NOW)
  expect(many.filter((x) => x.tell).length).toBe(3)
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

test('too few leads to notice a silence is said', () => {
  expect(doorStatus(src({ last_lead_at: ago(1) }), [], null, 'America/New_York', false).note).toMatch(/Too few leads/)
  expect(doorStatus(src({ last_lead_at: ago(1) }), [], null, 'America/New_York', true).note).toBeUndefined()
})

test('the words, on the company’s own day', () => {
  const tz = 'America/New_York'
  // Day words drop the year only within the current one, so the clock is pinned to the test's own day.
  jest.useFakeTimers({ now: NOW })
  expect(doorStatus(src(), [], null, tz).words).toBe('Never used')
  // 2 AM on the 4th in London is the evening of the 3rd at the company.
  expect(doorStatus(src({ last_lead_at: '2026-12-04T02:00:00Z' }), [], null, tz).words).toBe('Working. Last lead Dec 3')
  const rows = Array.from({ length: 12 }, (_, i) => row('off', i ? ago(1) : '2026-12-07T15:00:00Z'))
  const off = src({ is_active: false, last_lead_at: '2026-11-01T12:00:00Z' })
  expect(doorStatus(off, currentTroubles(rows, [off], NOW), null, tz).words).toBe('Turning leads away since Dec 7 (12 tries)')
  expect(doorStatus(off, [], null, tz)).toEqual({ state: 'off', words: 'Off. Last lead Nov 1' })
  expect(doorStatus(src({ webhook_enabled: false, request_page: true }), [], null, tz).state).toBe('never')
  jest.useRealTimers()
})

test('someone who tried three times is one person with everything they wrote', () => {
  const at = (d: number, details: HeldRow['details']): HeldRow => ({ ...row('old_link', ago(d)), details })
  const people = heldPeople([at(3, { name: 'Pat', email: 'P@x.test', message: 'First' }), at(1, { name: 'Pat Lee', email: 'p@x.test', phone: '850', message: 'Second' }), at(2, { email: 'p@x.test', message: 'First' }), at(1, null), at(1, { name: 'Nobody to call' })], [src()])
  expect(people).toHaveLength(1)
  expect(people[0]).toMatchObject({ tries: 3, door: 'Website', details: { name: 'Pat Lee', message: 'Second\n\nFirst' } })
  expect(people[0].rowIds).toHaveLength(3)
  // The same email under a post with no known link is a stranger's claim: its own line, last.
  const claim: HeldRow = { ...at(0, { name: 'Not Pat', email: 'p@x.test' }), reason: 'unknown_link', lead_source_id: null }
  expect(heldPeople([claim, at(1, { name: 'Pat Lee', email: 'p@x.test' })], [src()]).map((p) => p.details.name)).toEqual(['Pat Lee', 'Not Pat'])
})

describe('making room', () => {
  const at = (id: string, created: number, extra: Partial<RoomRow> = {}): RoomRow => ({ id, lead_source_id: null, source_name: null, reason: 'unknown_link', sent_from: 'junk.test', created_at: ago(created), told_at: ago(0), fixed_at: null, handled_at: null, ...extra })
  const drop = (rows: RoomRow[], limit = 100) => rowToDrop(rows, 'own', limit)?.id ?? null
  const real = { lead_source_id: 's1', reason: 'off', sent_from: null }
  test('dealt with first, then the oldest junk of the website with the most, never a real person', () => {
    const junk = [at('a1', 9, { sent_from: 'a.test' }), at('b1', 8), at('b2', 7), at('b3', 6), at('a2', 5, { sent_from: 'a.test' })]
    const person = at('p1', 20, real), person2 = at('p2', 19, real)
    expect(drop([person, person2, ...junk, at('h', 1, { ...real, handled_at: ago(0) }), at('told', 0, real)])).toBe('h')
    expect(drop([person, person2, ...junk])).toBe('b1')
    expect(drop([person, person2])).toBeNull()
    // A door marked fixed says nothing about its people: they stay.
    expect(drop([at('f', 30, { ...real, fixed_at: ago(1) }), person, person2, ...junk])).toBe('b1')
  })
  test('"It’s fixed" does not put unhandled people first in line: only handled rows go before the junk', () => {
    const fixed = at('f1', 3, { sent_from: 'www.acme.test', fixed_at: ago(0) })
    const junk = [at('j1', 9), at('j2', 8), at('j3', 7)]
    expect(drop([fixed, ...junk])).toBe('j1')
    expect(drop([fixed, ...junk, at('f2', 1, { fixed_at: ago(0), handled_at: ago(0) })])).toBe('f2')
  })
  test('what the alarm still needs stays, until strangers have filled the list twice over', () => {
    const waiting = ['a', 'b', 'c'].flatMap((x) => [1, 2].map((n) => at(`${x}${n}`, 9 - n, { sent_from: `${x}.test`, told_at: null })))
    expect(drop([...waiting, at('d1', 5), at('d2', 4)])).toBe('d1')
    expect(drop(waiting)).toBeNull()
    expect(drop(waiting, 2)).toBe('a1')
  })
  test('the company’s own website is told however many strangers rang this week', () => {
    const from = (site: string, told: string | null) => [1, 2].map((h) => row('unknown_link', ago(0, h), { lead_source_id: null, source_name: null, sent_from: site, told_at: told }))
    const rows = [...['a', 'b', 'c', 'd'].flatMap((x) => from(`${x}.test`, ago(1))), ...from('www.acme.test', null)]
    const tell = (own: string | null) => currentTroubles(rows, [], NOW, own).find((t) => t.name === 'www.acme.test')!.tell
    expect([tell(null), tell('acme.test')]).toEqual([null, 'first'])
  })
  test('left out lately is said for a week', () => {
    expect(lastNotKept([{ reason: 'not_kept', created_at: ago(8) }, { reason: 'off', created_at: ago(0) }], NOW)).toBeNull()
    expect(lastNotKept([{ reason: 'not_kept', created_at: ago(6) }, { reason: 'not_kept', created_at: ago(2) }], NOW)).toBe(ago(2))
  })
})
