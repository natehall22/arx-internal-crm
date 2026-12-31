/** @jest-environment node */
/** HQ sees account facts and nothing else of a company, changes no company, and works before its own tables exist. */
import fs from 'fs'
import path from 'path'

import type { SupabaseClient } from '@supabase/supabase-js'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn(), back: jest.fn() }), usePathname: () => '/hq' }))

import CustomerView from '@/components/hq/CustomerView'
import HomeView from '@/components/hq/HomeView'
import { supportFacts } from '@/lib/hq/facts'
import { addNote, addRequest, closeRequest, correctNote, keepWebsiteRequest, loadCustomers, loadNotes, loadRequests, requestToCustomer, saveCard, setAskDone } from '@/lib/hq/store'
import { liveSupportAccess } from '@/lib/support/access'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const NOW = new Date('2027-02-10T17:00:00Z')
const ARX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PRECISION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const DEMO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const by = { id: id(1), email: 'nathan@product.test', name: 'Nathan' }
const PRIVATE = 'PRIVATE-VALUE'

const org = (orgId: string, name: string, subdomain: string, more: object = {}) => ({ id: orgId, name, subdomain, is_demo: false, plan_entitlements: null, settings: { secret: PRIVATE }, email: PRIVATE, phone: PRIVATE, address: PRIVATE, ...more })
const user = (n: number, orgId: string, seen: string | null, active = true) => ({ id: id(100 + n), org_id: orgId, active, last_seen_at: seen, full_name: PRIVATE, email: PRIVATE, phone: PRIVATE, role: PRIVATE })
const seed = () => ({
  orgs: [org(ARX, 'ARX Roofing', 'arxhome', { support_access_always: true }), org(PRECISION, 'Precision', 'precision'), org(DEMO, 'Made-up', 'demo', { is_demo: true })],
  users: [user(1, ARX, '2027-02-10T12:00:00Z'), user(2, ARX, '2027-01-01T12:00:00Z'), user(3, PRECISION, '2027-01-20T12:00:00Z'), user(4, PRECISION, '2027-02-10T12:00:00Z', false), user(5, DEMO, null)],
  customers: [{ id: id(9), org_id: PRECISION, name: PRIVATE }], production_jobs: [{ id: id(8), org_id: PRECISION, title: PRIVATE }],
  support_access_grants: [], support_access_log: [{ id: 1, org_id: PRECISION, event: 'enter', at: '2027-01-08T15:00:00Z', detail: { x: PRIVATE } }, { id: 2, org_id: ARX, event: 'enter', at: '2027-02-01T15:00:00Z', detail: {} }],
  hq_accounts: [], hq_notes: [], hq_people_requests: [],
})
let n = 1000
const makeDb = (over: object = {}) => createFakeDb({ ...seed(), ...over } as never, { idFactory: () => id(n++), unique: { hq_accounts: [{ name: 'org', cols: ['org_id'] }, { name: 'request', cols: ['request_id'] }] } })
/** What the database fills in by itself and the fake does not: `created_at`, and a blank in every column left out. */
const BLANK = Object.fromEntries('org_id request_id start_date price_cents contact_name contact_email contact_phone moved_on set_up_on trained_on first_bill_on already_on ended_on back_on'.split(' ').map((c) => [c, null]))
function client(db: ReturnType<typeof makeDb>): SupabaseClient {
  const real = db.client as unknown as SupabaseClient
  return new Proxy(real, { get: (t, k) => (k !== 'from' ? Reflect.get(t, k) : (table: string) => {
    const q = t.from(table)
    if (table.startsWith('hq_')) { const insert = q.insert.bind(q); q.insert = ((row: object) => insert({ ...(table === 'hq_accounts' ? BLANK : table === 'hq_notes' ? { version: 1 } : {}), created_at: NOW.toISOString(), ...row } as never)) as never }
    return q
  }) }) as SupabaseClient
}

/** The same database with HQ's tables not made yet: every call on one answers as PostgREST does. */
function withoutHqTables(admin: SupabaseClient): SupabaseClient {
  const gone = { data: null, error: { code: 'PGRST205', message: 'Could not find the table in the schema cache' } }
  const chain: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve(gone).then(ok) : () => chain) })
  return new Proxy(admin, { get: (t, k) => (k === 'from' ? (table: string) => (table.startsWith('hq_') ? chain : t.from(table)) : Reflect.get(t, k)) }) as SupabaseClient
}

describe('what HQ reads', () => {
  const walk = (dir: string): string[] => fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  const files = ['lib/hq', 'app/hq', 'app/api/hq', 'components/hq'].flatMap(walk)
  const source = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8')

  it('a company table is read in two places only, and only these columns', () => {
    const found = files.flatMap((f) => Array.from(source(f).matchAll(/\.from\('(\w+)'\)\s*\.(\w+)\(([^)]*)\)/g), (m) => [f, m[1], m[2], m[3]])).filter(([, table]) => !table.startsWith('hq_'))
    expect(found).toEqual([
      ['lib/hq/access.ts', 'users', 'select', "'id'"], // is this sign-in in a company at all (then it is refused)
      ['lib/hq/facts.ts', 'users', 'select', "'org_id, active, last_seen_at'"],
      ['lib/hq/facts.ts', 'orgs', 'select', "'id, subdomain, is_demo'"],
      ['lib/hq/facts.ts', 'support_access_log', 'select', "'at'"],
      ['lib/hq/facts.ts', 'orgs', 'select', "'subdomain'"],
    ])
    // Every .from( is in that shape, so none hides from the list above; no database function, file or company sign-in is used.
    for (const f of files) {
      expect([f, (source(f).match(/\.from\(/g) ?? []).length]).toEqual([f, (source(f).match(/\.from\('\w+'\)\s*\.\w+\(/g) ?? []).length])
      expect([f, /\.rpc\(|\.storage|\.delete\(|requireAuth|@\/lib\/supabase\/client/.test(source(f).replace(/request\.cookies\.delete\(|headers\.delete\(/g, ''))]).toEqual([f, false])
    }
  })

  it('nothing private reaches a screen, and no company sees into another', async () => {
    const db = makeDb()
    const { customers } = await loadCustomers(client(db), NOW)
    expect(customers.map((c) => [c.name, c.facts!.people, c.facts!.peopleLately, c.facts!.address?.split('.')[0]])).toEqual([['Precision', 1, 0, 'precision'], ['ARX Roofing', 2, 1, 'arxhome']])
    const support = await supportFacts(client(db), PRECISION)
    expect(support).toMatchObject({ on: false, visits: ['2027-01-08T15:00:00Z'] })
    const html = customers.map((c) => renderToStaticMarkup(createElement(CustomerView, { customer: c, notes: [], support, ready: true, today: '2027-02-10', crms: [], newPeople: 0 }))).join('') + renderToStaticMarkup(createElement(HomeView, { customers, ready: true, newPeople: 0, day: '2027-02-10' }))
    expect(html).toContain('Precision')
    expect(html + JSON.stringify([customers, support])).not.toContain(PRIVATE)
    expect(db.writes).toEqual([])
  })
})

beforeAll(() => { process.env.APP_BASE_DOMAIN = 'crm-product.test' })

describe('what HQ writes', () => {
  it('only its own tables, whatever is done', async () => {
    const db = makeDb()
    const admin = client(db)
    expect(await saveCard(admin, by, PRECISION, { price: '399', start_date: '2027-01-04', moved_on: '2027-01-02' }, NOW)).toMatchObject({ ok: true })
    expect(await addNote(admin, by, ARX, { id: id(50), kind: 'ask', body: 'A bigger font', happened_on: '2027-02-09' }, NOW)).toEqual({ ok: true })
    expect(await setAskDone(admin, by, ARX, id(50), true, NOW)).toEqual({ ok: true })
    expect(await correctNote(admin, by, ARX, { id: id(50), change_id: id(51), version: 1, body: 'A bigger font on the day sheet', happened_on: '2027-02-08' }, NOW)).toEqual({ ok: true })
    expect(await saveCard(admin, by, ARX, { ended_on: '2027-02-10' }, NOW)).toMatchObject({ ok: true })
    expect(await saveCard(admin, by, ARX, { orgId: null }, NOW)).toMatchObject({ ok: true })
    expect(await addRequest(admin, 'by_hand', { id: id(60), name: 'Sam Lee', company: 'Lee Lawn', phone: '555-0100' })).toEqual({ ok: true })
    expect(await requestToCustomer(admin, by, id(60), NOW)).toMatchObject({ ok: true })
    expect(new Set(db.writes.map((w) => w.table))).toEqual(new Set(['hq_accounts', 'hq_notes', 'hq_people_requests']))
    expect(db.tables.orgs).toEqual(seed().orgs)
  })
  it('a card changes only what was named, and the change is written down', async () => {
    const db = makeDb()
    const admin = client(db)
    await saveCard(admin, by, PRECISION, { price: '$1,299.50', contact_name: 'Pat' }, NOW)
    await saveCard(admin, by, PRECISION, { start_date: '2027-01-04' }, NOW)
    expect(db.tables.hq_accounts).toHaveLength(1)
    expect(db.tables.hq_accounts[0]).toMatchObject({ org_id: PRECISION, price_cents: 129950, contact_name: 'Pat', start_date: '2027-01-04' })
    const { customers } = await loadCustomers(admin, NOW)
    expect(customers[0]).toMatchObject({ name: 'Precision', nextCallOn: '2027-03-04' }) // the card was made Feb 10: the Feb 4 call is nobody's debt
    expect((await loadNotes(admin, String(db.tables.hq_accounts[0].id))).map((x) => x.body).sort()).toEqual(['Contact: blank → Pat. Price: blank → $1,299.50 a month', 'Start date: blank → Jan 4, 2027'])
  })
  it('refuses what is not a customer, a made-up company, a bad day or a bad price', async () => {
    const admin = client(makeDb())
    for (const key of [DEMO, id(77), 'x', undefined]) expect(await saveCard(admin, by, key, { price: '1' }, NOW)).toMatchObject({ ok: false, status: 404 })
    expect(await saveCard(admin, by, ARX, { start_date: '2027-02-30' }, NOW)).toMatchObject({ status: 400 })
    expect(await saveCard(admin, by, ARX, { price: 'a lot' }, NOW)).toMatchObject({ status: 400 })
    expect(await saveCard(admin, by, ARX, { is_demo: true, org_id: ARX }, NOW)).toMatchObject({ status: 400 })
    expect(await saveCard(admin, by, ARX, { orgId: DEMO }, NOW)).toMatchObject({ status: 400 })
    expect(await saveCard(admin, by, ARX, { name: ' ' }, NOW)).toMatchObject({ status: 400 })
    expect(await addNote(admin, by, ARX, { id: id(51), kind: 'change', body: 'x', happened_on: '2027-02-09' }, NOW)).toMatchObject({ status: 400 })
    expect(await addNote(admin, by, ARX, { id: id(51), kind: 'call', body: 'x', happened_on: '2027-02-11' }, NOW)).toMatchObject({ status: 400 })
  })
  it('one request makes one customer, tapped twice or cut off half way, and it is tied to one CRM', async () => {
    const request = { id: id(60), name: 'Sam Lee', company: 'Lee Lawn', email: 'sam@lee.test', phone: null, details: null, source: 'website', outcome: null, closed_at: null, created_at: NOW.toISOString() }
    const db = makeDb({ hq_people_requests: [request] })
    const admin = client(db)
    const first = await requestToCustomer(admin, by, id(60), NOW)
    db.tables.hq_people_requests[0].closed_at = null // as if the last step had been lost
    expect(await requestToCustomer(admin, by, id(60), NOW)).toEqual(first)
    expect(db.tables.hq_accounts).toHaveLength(1)
    const key = (first as { key: string }).key
    expect((await loadCustomers(admin, NOW)).customers.find((c) => c.key === key)).toMatchObject({ name: 'Lee Lawn', facts: null, account: { contact_email: 'sam@lee.test' } })
    expect(await saveCard(admin, by, key, { orgId: PRECISION }, NOW)).toMatchObject({ ok: true })
    expect(await saveCard(admin, by, key, { orgId: ARX }, NOW)).toMatchObject({ status: 409 })
    expect((await loadCustomers(admin, NOW)).customers).toHaveLength(2)
    expect(await closeRequest(admin, by, id(60), NOW)).toMatchObject({ status: 409 })
  })
  it('tied to the wrong CRM: untied and tied again, by whichever address the page had', async () => {
    const db = makeDb({ hq_accounts: [{ id: id(70), org_id: null, request_id: id(60), name: 'Lee Lawn', price_cents: 39900, start_date: null, contact_name: null, contact_email: null, contact_phone: null, moved_on: null, set_up_on: null, trained_on: null, first_bill_on: null, already_on: null, ended_on: null, back_on: null, created_at: NOW.toISOString() }] })
    const admin = client(db)
    const card = () => db.tables.hq_accounts.find((a) => a.id === id(70))!
    expect(await saveCard(admin, by, id(70), { orgId: ARX }, NOW)).toEqual({ ok: true, key: id(70) })
    expect(await saveCard(admin, by, id(70), { orgId: PRECISION }, NOW)).toMatchObject({ status: 409 })
    expect(await saveCard(admin, by, ARX, { orgId: null }, NOW)).toEqual({ ok: true, key: id(70) })
    // The other owner's untie, a moment later by the company's address: no card is there, and none is made.
    expect(await saveCard(admin, by, ARX, { orgId: null }, NOW)).toMatchObject({ status: 404 })
    expect(await saveCard(admin, by, id(70), { orgId: null }, NOW)).toEqual({ ok: true, key: id(70) })
    expect(db.tables.hq_accounts).toHaveLength(1)
    expect(await saveCard(admin, by, id(70), { orgId: PRECISION }, NOW)).toEqual({ ok: true, key: id(70) })
    expect(card()).toMatchObject({ org_id: PRECISION, price_cents: 39900 })
    expect((await loadNotes(admin, id(70))).map((x) => x.body)).toEqual(expect.arrayContaining(['Tied to the CRM of ARX Roofing', 'Untied from the CRM of ARX Roofing', 'Tied to the CRM of Precision']))
    // The database refuses a second card for one company (unique): said in words, with the way out.
    await saveCard(admin, by, id(70), { orgId: null }, NOW)
    const clash: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '23505' } }).then(ok) : () => clash) })
    const taken = new Proxy(admin, { get: (t, k) => (k !== 'from' ? Reflect.get(t, k) : (table: string) => { const q = t.from(table); if (table === 'hq_accounts') q.update = (() => clash) as never; return q }) }) as SupabaseClient
    expect(await saveCard(taken, by, id(70), { orgId: ARX }, NOW)).toMatchObject({ status: 409, error: expect.stringContaining('Untie it there first') })
  })
  it('no longer a customer: off the list and out of Today, the company untouched, and back again', async () => {
    const db = makeDb()
    const admin = client(db)
    await saveCard(admin, by, PRECISION, { start_date: '2027-01-04' }, NOW)
    const home = async () => {
      const { customers } = await loadCustomers(admin, NOW)
      return { flags: customers.find((c) => c.name === 'Precision')!.flags.length, html: renderToStaticMarkup(createElement(HomeView, { customers, ready: true, newPeople: 0, day: '2027-02-10' })) }
    }
    const before = await home()
    expect(before.flags).toBeGreaterThan(0)
    await saveCard(admin, by, PRECISION, { ended_on: '2027-02-10' }, NOW)
    const ended = await home()
    expect([ended.flags, ended.html.includes('Past customers (1)'), ended.html.includes('Customers (1)')]).toEqual([0, true, true])
    expect(db.tables.orgs).toEqual(seed().orgs)
    await saveCard(admin, by, PRECISION, { ended_on: null }, NOW)
    // The same day: a wrong tap, and everything is as it was, the late call included.
    expect(await home()).toEqual(before)
    expect(db.tables.hq_accounts[0].back_on).toBeNull()
    // A month later: they really came back, and their calls start afresh.
    await saveCard(admin, by, PRECISION, { ended_on: '2027-02-10' }, NOW)
    await saveCard(admin, by, PRECISION, { ended_on: null }, new Date('2027-07-20T17:00:00Z'))
    expect(db.tables.hq_accounts[0]).toMatchObject({ ended_on: null, back_on: '2027-07-20' })
    const again = (await loadCustomers(admin, new Date('2027-07-20T17:00:00Z'))).customers.find((x) => x.name === 'Precision')!
    expect([again.nextCallOn, again.flags.some((f) => f.kind === 'call')]).toEqual(['2027-08-20', false])
  })
  it('a very long note is corrected without its words in the web address; a tab opened before that is refused', async () => {
    const db = makeDb()
    const real = client(db)
    const filters: unknown[] = []
    const admin = new Proxy(real, { get: (t, k) => (k !== 'from' ? Reflect.get(t, k) : (table: string) => {
      const q = t.from(table)
      const update = q.update.bind(q)
      q.update = ((row: never) => { const u = update(row); const eq = u.eq.bind(u); u.eq = ((c: never, v: never) => { filters.push(v); return eq(c, v) }) as never; return u }) as never
      return q
    }) }) as SupabaseClient
    const long = '“It’s fine” 👍 '.repeat(250)
    await addNote(admin, by, ARX, { id: id(90), kind: 'note', body: long, happened_on: '2027-02-08' }, NOW)
    const fix = { id: id(90), change_id: id(91), version: 1, body: `${long}!`, happened_on: '2027-02-08' }
    expect(await correctNote(admin, by, ARX, fix, NOW)).toEqual({ ok: true })
    expect(filters.length).toBeGreaterThan(0)
    expect(Math.max(...filters.map((f) => String(f).length))).toBeLessThan(40)
    expect(db.tables.hq_notes[0]).toMatchObject({ body: `${long}!`, version: 2 })
    expect(await correctNote(admin, by, ARX, { ...fix, change_id: id(92), body: 'From the old tab' }, NOW)).toMatchObject({ status: 409 })
    expect(await correctNote(admin, by, ARX, { ...fix, change_id: id(92), version: undefined, body: 'No version' }, NOW)).toMatchObject({ status: 409 })
    expect(db.tables.hq_notes).toHaveLength(2)
  })
  it('a corrected note keeps its old words, once; a stale screen and a change line are refused', async () => {
    const db = makeDb()
    const admin = client(db)
    await addNote(admin, by, ARX, { id: id(80), kind: 'call', body: 'Old words', happened_on: '2027-02-08' }, NOW)
    const fix = { id: id(80), change_id: id(81), version: 1, body: 'New words', happened_on: '2027-02-07' }
    expect([await correctNote(admin, by, ARX, fix, NOW), await correctNote(admin, by, ARX, fix, NOW)]).toEqual([{ ok: true }, { ok: true }])
    expect(db.tables.hq_notes.map((x) => [x.kind, x.body, x.happened_on])).toEqual([['call', 'New words', '2027-02-07'], ['change', 'Corrected the check-in call. Before, on Feb 8, 2027: Old words', '2027-02-10']])
    expect(await correctNote(admin, by, ARX, { ...fix, change_id: id(82), body: 'Other' }, NOW)).toMatchObject({ status: 409 })
    expect(await correctNote(admin, by, ARX, { ...fix, id: id(81), change_id: id(83) }, NOW)).toMatchObject({ status: 404 })
    expect(await correctNote(admin, by, PRECISION, fix, NOW)).toMatchObject({ status: 404 })
    expect(db.tables.hq_notes).toHaveLength(2)
  })
  it('a second tap keeps one note; other words under the same id are never dropped in silence', async () => {
    const db = makeDb()
    const admin = client(db)
    const note = { id: id(52), kind: 'call', body: 'Going well', happened_on: '2027-02-09' }
    expect([await addNote(admin, by, ARX, note, NOW), await addNote(admin, by, ARX, note, NOW)]).toEqual([{ ok: true }, { ok: true }])
    expect(await addNote(admin, by, ARX, { ...note, body: 'Going badly' }, NOW)).toMatchObject({ status: 409 })
    expect(db.tables.hq_notes).toHaveLength(1)
  })
})

it('support access that cannot be read is never shown as off, or as "never been in"', async () => {
  const db = makeDb()
  const failing = (broken: string) => {
    const bad = { data: null, error: { code: '57014', message: 'timeout' } }
    const chain: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve(bad).then(ok) : () => chain) })
    const real = client(db)
    return new Proxy(real, { get: (t, k) => (k === 'from' ? (table: string) => (table === broken ? chain : t.from(table)) : Reflect.get(t, k)) }) as SupabaseClient
  }
  const c = (await loadCustomers(client(db), NOW)).customers.find((x) => x.name === 'Precision')!
  const shown = async (broken: string) => {
    const support = await supportFacts(failing(broken), PRECISION)
    return { support, html: renderToStaticMarkup(createElement(CustomerView, { customer: c, notes: [], support, ready: true, today: '2027-02-10', crms: [], newPeople: 0 })) }
  }
  for (const broken of ['support_access_grants', 'orgs']) {
    const { support, html } = await shown(broken)
    expect([broken, support.on]).toEqual([broken, null])
    expect(html).toContain('check right now')
    expect(html).not.toContain('Off.')
    // The door itself still reads a failed check as "no".
    expect(await liveSupportAccess(failing(broken), PRECISION, NOW)).toBeNull()
  }
  const log = await shown('support_access_log')
  expect([log.support.on, log.support.visits]).toEqual([false, null])
  expect(log.html).not.toContain('We have not been in their CRM')
})

describe('the website copy', () => {
  const ask = { name: 'Sam Lee', company: 'Lee Lawn', email: 'sam@lee.test', phone: '555-0100', details: '' }
  it('sent again while still open, or twice at once: one row; after it was dealt with: a new one', async () => {
    const db = makeDb()
    const admin = client(db)
    await Promise.all([keepWebsiteRequest(admin, ask), keepWebsiteRequest(admin, ask)])
    await keepWebsiteRequest(admin, { ...ask, company: 'LEE LAWN' })
    expect(db.tables.hq_people_requests).toHaveLength(1)
    await closeRequest(admin, by, db.tables.hq_people_requests[0].id, NOW)
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000)
    await keepWebsiteRequest(admin, ask)
    jest.restoreAllMocks()
    expect(db.tables.hq_people_requests).toHaveLength(2)
  })
  it('a database that never answers holds nobody up', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const chain: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? () => undefined : () => chain) })
    await keepWebsiteRequest({ from: () => chain } as unknown as SupabaseClient, ask, 20)
    expect(console.error).toHaveBeenCalledWith(expect.any(String), 'too slow')
    jest.restoreAllMocks()
  })
})

it('before its tables are made: companies show, everything else says "not set up yet"', async () => {
  const db = makeDb()
  const admin = withoutHqTables(client(db))
  const { ready, customers } = await loadCustomers(admin, NOW)
  expect([ready, customers.length]).toEqual([false, 2])
  expect(await loadRequests(admin)).toEqual({ ready: false, requests: [] })
  expect(renderToStaticMarkup(createElement(HomeView, { customers, ready, newPeople: 0, day: '2027-02-10' }))).toContain('HQ is not set up yet')
  for (const r of [await saveCard(admin, by, ARX, { price: '1' }, NOW), await addNote(admin, by, ARX, { id: id(53), kind: 'call', body: 'x', happened_on: '2027-02-09' }, NOW), await addRequest(admin, 'website', { name: 'a', company: 'b' }), await requestToCustomer(admin, by, id(60), NOW)]) {
    expect(r).toMatchObject({ ok: false, status: 503 })
  }
  expect(db.writes).toEqual([])
})
