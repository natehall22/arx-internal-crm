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
import { addNote, addRequest, closeRequest, loadCustomers, loadNotes, loadRequests, requestToCustomer, saveCard, setAskDone } from '@/lib/hq/store'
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
/** The database's own `created_at default now()`, which the fake does not have. */
function client(db: ReturnType<typeof makeDb>): SupabaseClient {
  const real = db.client as unknown as SupabaseClient
  return new Proxy(real, { get: (t, k) => (k !== 'from' ? Reflect.get(t, k) : (table: string) => {
    const q = t.from(table)
    if (table.startsWith('hq_')) { const insert = q.insert.bind(q); q.insert = ((row: object) => insert({ created_at: NOW.toISOString(), ...row } as never)) as never }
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
    const html = customers.map((c) => renderToStaticMarkup(createElement(CustomerView, { customer: c, notes: [], support, ready: true, today: '2027-02-10', crms: [] }))).join('') + renderToStaticMarkup(createElement(HomeView, { customers, ready: true, newPeople: 0, day: '2027-02-10' }))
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
    expect(await saveCard(admin, by, PRECISION, { price: '399', start_date: '2027-01-04', moved_on: '2027-01-02' }, NOW)).toEqual({ ok: true })
    expect(await addNote(admin, by, ARX, { id: id(50), kind: 'ask', body: 'A bigger font', happened_on: '2027-02-09' }, NOW)).toEqual({ ok: true })
    expect(await setAskDone(admin, by, ARX, id(50), true, NOW)).toEqual({ ok: true })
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
    expect(customers[0]).toMatchObject({ name: 'Precision', nextCallOn: '2027-02-04' })
    expect((await loadNotes(admin, String(db.tables.hq_accounts[0].id))).map((x) => x.body).sort()).toEqual(['Contact: Pat. Price: $1,299.50 a month', 'Start date: Jan 4, 2027'])
  })
  it('refuses what is not a customer, a made-up company, a bad day or a bad price', async () => {
    const admin = client(makeDb())
    for (const key of [DEMO, id(77), 'x', undefined]) expect(await saveCard(admin, by, key, { price: '1' }, NOW)).toMatchObject({ ok: false, status: 404 })
    expect(await saveCard(admin, by, ARX, { start_date: '2027-02-30' }, NOW)).toMatchObject({ status: 400 })
    expect(await saveCard(admin, by, ARX, { price: 'a lot' }, NOW)).toMatchObject({ status: 400 })
    expect(await saveCard(admin, by, ARX, { name: 'x', org_id: ARX }, NOW)).toMatchObject({ status: 400 })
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
    expect(await saveCard(admin, by, key, { orgId: PRECISION }, NOW)).toEqual({ ok: true })
    expect(await saveCard(admin, by, key, { orgId: ARX }, NOW)).toMatchObject({ status: 409 })
    expect((await loadCustomers(admin, NOW)).customers).toHaveLength(2)
    expect(await closeRequest(admin, by, id(60), NOW)).toMatchObject({ status: 409 })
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
