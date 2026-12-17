import { readFileSync } from 'fs'
import { join } from 'path'

import { act, fireEvent, render, screen } from '@testing-library/react'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const USER = 'u-1'
const created: Array<Record<string, unknown>> = []
let fake: ReturnType<typeof createFakeDb>

jest.mock('@/lib/customer-file/quote-href', () => ({ mayQuote: jest.fn(() => true) }))
jest.mock('@/lib/customer-file/access', () => ({ tabsFor: jest.fn(() => ({})) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: jest.fn(async () => ({ fullAccess: true, permissionNames: new Set() })) }))
jest.mock('@/lib/permissions', () => ({ canEditCustomerRecordsFromPermissionNames: jest.fn(() => true) }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: jest.fn(() => null), customerInScope: jest.fn(async () => true) }))
jest.mock('@/lib/properties-db', () => ({ loadProperty: jest.fn(async (_a: unknown, _o: string, id: string) => (id === 'lot-1' ? { id: 'lot-1', customer_id: 'builder-1', active: true, address_text: '14 Oak Ridge Ln', lat: 30.1, lng: -84.3 } : null)) }))
// The ONE customer door: matches an existing customer by name (no duplicate), else makes one.
jest.mock('@/lib/customer-file/create-customer', () => ({
  createCustomerOnly: jest.fn(async (_a: unknown, _actor: unknown, body: { name: string; address_text: string }) => {
    const hit = fake.tables.customers.find((c) => String(c.name).toLowerCase() === body.name.toLowerCase())
    if (hit) return { ok: true, customerId: hit.id, name: hit.name, matchedExisting: true }
    const id = `cust-${fake.tables.customers.length + 1}`
    fake.tables.customers.push({ id, org_id: ORG, name: body.name, address_text: body.address_text })
    return { ok: true, customerId: id, name: body.name, matchedExisting: false }
  }),
}))
// The ONE customer-deal creator.
jest.mock('@/lib/new-deal', () => ({
  insertCustomerDealWithLead: jest.fn(async (_a: unknown, _o: string, _u: string, _c: unknown, row: Record<string, unknown>) => {
    const r = { id: `opp-${created.length + 1}`, created_at: new Date().toISOString(), ...row }
    created.push(r)
    fake.tables.opportunities.push(r)
    return { data: { id: r.id }, error: null }
  }),
}))

// eslint-disable-next-line import/first
import { fastStartQuote, readFastStartInput, fastStartNote } from '@/lib/fast-start'
// eslint-disable-next-line import/first
import FastStartSheet from '@/components/proposals/FastStartSheet'

const profile = { id: USER, org_id: ORG, role: 'admin' }
const viewer = {} as never
const on = { quoteMargin: { quickPricing: true } }

function seed(settings: Record<string, unknown> = on) {
  created.length = 0
  fake = createFakeDb({
    orgs: [{ id: ORG, settings }],
    customers: [{ id: 'builder-1', org_id: ORG, name: 'D.R. Horton', address_text: null }, { id: 'pat', org_id: ORG, name: 'Pat Doe', address_text: '1 Elm St' }],
    opportunities: [],
    activities: [],
  })
}
const run = (body: unknown) => {
  const input = readFastStartInput(body)
  if ('error' in input) throw new Error(input.error)
  return fastStartQuote(fake.client, { profile, viewer }, input)
}
const KEY = 'abcdef12-3456'

describe('Fast start (one customer, one deal, through the existing doors)', () => {
  beforeEach(() => seed())

  it('new customer: one customer, one deal on their typed address, an audit row; nothing writes a proposal', async () => {
    const r = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd, Crawfordville', startKey: KEY })
    expect(r).toMatchObject({ ok: true, reused: false, matchedExisting: false })
    expect(fake.tables.customers.filter((c) => c.name === 'Sam New')).toHaveLength(1)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ customer_id: 'cust-3', owner_user_id: USER, address_text: '9 Pine Rd, Crawfordville', notes: fastStartNote(KEY) })
    expect(fake.tables.activities).toHaveLength(1)
    expect(fake.writes.some((w) => w.table === 'proposals' || w.table === 'proposal_line_items')).toBe(false)
  })

  it('a typed name that matches an existing customer reuses them (no duplicate)', async () => {
    const r = await run({ kind: 'new', name: 'pat doe', address: '1 Elm St', startKey: KEY })
    expect(r).toMatchObject({ ok: true, customerId: 'pat', matchedExisting: true })
    expect(fake.tables.customers).toHaveLength(2)
  })

  it('double tap / retry with the same sheet: the second call reuses the first deal', async () => {
    const a = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd', startKey: KEY })
    const b = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd', startKey: KEY })
    expect(b).toMatchObject({ ok: true, reused: true })
    expect(a.ok && b.ok && a.opportunityId === b.opportunityId).toBe(true)
    expect(created).toHaveLength(1)
    expect(fake.tables.customers.filter((c) => c.name === 'Sam New')).toHaveLength(1)
  })

  it('a new sheet (new key) is a new quote', async () => {
    await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd', startKey: KEY })
    await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd', startKey: 'zzzzzzzz-9999' })
    expect(created).toHaveLength(2)
  })

  it('builder + lot: the deal is on the lot (its address and point); a lot of another customer is refused', async () => {
    const r = await run({ kind: 'existing', customerId: 'builder-1', propertyId: 'lot-1', startKey: KEY })
    expect(r.ok).toBe(true)
    expect(created[0]).toMatchObject({ customer_id: 'builder-1', property_id: 'lot-1', address_text: '14 Oak Ridge Ln', lat: 30.1, lng: -84.3 })
    expect(await run({ kind: 'existing', customerId: 'pat', propertyId: 'lot-1', startKey: 'other-key-123' })).toMatchObject({ ok: false, status: 400 })
  })

  it('company switch off (the original company and everyone else by default): 404, nothing written', async () => {
    seed({})
    expect(await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd', startKey: KEY })).toMatchObject({ ok: false, status: 404 })
    expect(created).toHaveLength(0)
    expect(fake.tables.customers).toHaveLength(2)
  })

  it('people who may not quote are refused before anything is written', async () => {
    const qh = jest.requireMock('@/lib/customer-file/quote-href') as { mayQuote: jest.Mock }
    qh.mayQuote.mockReturnValueOnce(false)
    expect(await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd', startKey: KEY })).toMatchObject({ ok: false, status: 403 })
    expect(fake.tables.customers).toHaveLength(2)
  })

  it('input: needs a key, a name and an address', () => {
    expect(readFastStartInput({ kind: 'new', name: 'A', address: 'B' })).toHaveProperty('error')
    expect(readFastStartInput({ kind: 'new', name: '', address: 'B', startKey: KEY })).toHaveProperty('error')
    expect(readFastStartInput({ kind: 'new', name: 'A', address: '', startKey: KEY })).toHaveProperty('error')
  })
})

describe('Fast start sheet', () => {
  it('a double tap on Start sends ONE request', async () => {
    let resolve: (r: Response) => void = () => undefined
    const fetchMock = jest.fn((url: string) => (String(url).includes('/api/proposals/fast-start') ? new Promise<Response>((r) => { resolve = r }) : Promise.resolve(new Response('{}'))))
    global.fetch = fetchMock as never
    const done = jest.fn()
    render(<FastStartSheet onDone={done} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('tab', { name: 'New customer' }))
    fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Sam New' } })
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: '9 Pine Rd' } })
    const go = screen.getByTestId('fast-start-go')
    fireEvent.click(go)
    fireEvent.click(go)
    const posts = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/proposals/fast-start'))
    expect(posts).toHaveLength(1)
    await act(async () => { resolve({ ok: true, json: async () => ({ opportunityId: 'opp-1', customer: { name: 'Sam New', phone: '', email: '', address: '9 Pine Rd' } }) } as Response) })
    expect(done).toHaveBeenCalledTimes(1)
  })
})

describe('Scratch pad (builder source rules)', () => {
  const page = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
  it('the builder writes only through saveProposal (one POST / PUT), and scratch mode opens Fast start instead of saving', () => {
    expect(page.match(/method: /g)).toHaveLength(1)
    expect(page).toMatch(/if \(scratch && !attach && !resolvedOpportunityId\) \{ setScratchSheetOpen\(true\); return \}/)
  })
  it('one save at a time: the guard is armed before any await, released on failure', () => {
    const body = page.slice(page.indexOf('const saveProposal = async'), page.indexOf("const response = await fetch('/api/proposals/builder', {") + 30).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(body).toMatch(/if \(savingRef\.current\) return/)
    expect(body.indexOf('savingRef.current = true')).toBeGreaterThan(-1)
    expect(body.indexOf('savingRef.current = true')).toBeLessThan(body.search(/\bawait\b/))
    expect(body.search(/\bawait\b/)).toBeGreaterThan(-1)
  })
  it('Save as quote saves the SAME lines and totals onto the Fast start deal (no re-pricing in between)', () => {
    expect(page).toMatch(/onDone=\{\(r\) => \{ setScratchSheetOpen\(false\); void saveProposal\(true, r\) \}\}/)
    expect(page).toMatch(/opportunity_id: attach\?\.opportunityId \|\| effectiveOpportunityId \|\| null/)
  })
  it('scratch needs the company switch and a brand-new quote; leaving warns in plain words', () => {
    expect(page).toMatch(/const scratch = quickPricingOn && searchParams\.get\('scratch'\) === '1' && !opportunityId && !proposalIdParam && !editingProposalId/)
    expect(page).toMatch(/This isn’t saved\. Leave anyway\?/)
    expect(page).toMatch(/This isn&apos;t saved\./)
  })
})
