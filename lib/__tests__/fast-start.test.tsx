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
jest.mock('@/lib/category-scope', () => ({ recordScopeOf: jest.fn(() => null), customerInScope: jest.fn(async () => true) }))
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
import { fastStartQuote, readFastStartInput, FAST_START_NOTE } from '@/lib/fast-start'
// eslint-disable-next-line import/first
import { moveLinesToList } from '@/lib/price-list'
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
    proposals: [],
  })
}
const run = (body: unknown) => {
  const input = readFastStartInput(body)
  if ('error' in input) throw new Error(input.error)
  return fastStartQuote(fake.client, { profile, viewer }, input)
}

describe('Fast start (one customer, one deal, through the existing doors)', () => {
  beforeEach(() => seed())

  it('new customer: one customer, one deal on their typed address, an audit row; nothing writes a proposal', async () => {
    const r = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd, Crawfordville' })
    expect(r).toMatchObject({ ok: true, reused: false, matchedExisting: false })
    expect(fake.tables.customers.filter((c) => c.name === 'Sam New')).toHaveLength(1)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ customer_id: 'cust-3', owner_user_id: USER, address_text: '9 Pine Rd, Crawfordville', notes: FAST_START_NOTE })
    expect(fake.tables.activities).toHaveLength(1)
    expect(fake.writes.some((w) => w.table === 'proposals' || w.table === 'proposal_line_items')).toBe(false)
  })

  it('a typed name that matches an existing customer reuses them (no duplicate)', async () => {
    const r = await run({ kind: 'new', name: 'pat doe', address: '1 Elm St' })
    expect(r).toMatchObject({ ok: true, customerId: 'pat', matchedExisting: true })
    expect(fake.tables.customers).toHaveLength(2)
  })

  it('double tap / retry with the same sheet: the second call reuses the first deal', async () => {
    const a = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })
    const b = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })
    expect(b).toMatchObject({ ok: true, reused: true })
    expect(a.ok && b.ok && a.opportunityId === b.opportunityId).toBe(true)
    expect(created).toHaveLength(1)
    expect(fake.tables.customers.filter((c) => c.name === 'Sam New')).toHaveLength(1)
  })

  it('a reopened sheet after a lost answer reuses the empty deal; once a quote is saved on it, the next start is a new deal', async () => {
    const a = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })
    const again = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })
    expect(again.ok && a.ok && again.opportunityId === a.opportunityId).toBe(true)
    fake.tables.proposals.push({ id: 'p1', org_id: ORG, opportunity_id: a.ok ? a.opportunityId : '' })
    const next = await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })
    expect(next).toMatchObject({ ok: true, reused: false })
    expect(created).toHaveLength(2)
  })

  it('notes carry no internal key', async () => {
    await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })
    expect(created[0].notes).toBe('Quote started with Fast start.')
  })

  it('builder + lot: the deal is on the lot (its address and point); a lot of another customer is refused', async () => {
    const r = await run({ kind: 'existing', customerId: 'builder-1', propertyId: 'lot-1' })
    expect(r.ok).toBe(true)
    expect(created[0]).toMatchObject({ customer_id: 'builder-1', property_id: 'lot-1', address_text: '14 Oak Ridge Ln', lat: 30.1, lng: -84.3 })
    expect(await run({ kind: 'existing', customerId: 'pat', propertyId: 'lot-1' })).toMatchObject({ ok: false, status: 400 })
  })

  it('company switch off (the original company and everyone else by default): 404, nothing written', async () => {
    seed({})
    expect(await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })).toMatchObject({ ok: false, status: 404 })
    expect(created).toHaveLength(0)
    expect(fake.tables.customers).toHaveLength(2)
  })

  it('people who may not quote are refused before anything is written', async () => {
    const qh = jest.requireMock('@/lib/customer-file/quote-href') as { mayQuote: jest.Mock }
    qh.mayQuote.mockReturnValueOnce(false)
    expect(await run({ kind: 'new', name: 'Sam New', address: '9 Pine Rd' })).toMatchObject({ ok: false, status: 403 })
    expect(fake.tables.customers).toHaveLength(2)
  })

  it('input: needs a name and an address', () => {
    expect(readFastStartInput({ kind: 'new', name: 'A', address: 'B' })).not.toHaveProperty('error')
    expect(readFastStartInput({ kind: 'new', name: '', address: 'B' })).toHaveProperty('error')
    expect(readFastStartInput({ kind: 'new', name: 'A', address: '' })).toHaveProperty('error')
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
    expect(page).toMatch(/if \(scratch && !attach && !resolvedOpportunityId\) \{\s+if \(await saysZeroIsFine\(\)\) setScratchSheetOpen\(true\)\s+return\s+\}/)
  })
  it('one save at a time: the guard is armed before any await, released on failure', () => {
    const body = page.slice(page.indexOf('const saveProposal = async'), page.indexOf("const response = await fetch('/api/proposals/builder', {") + 30).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(body).toMatch(/if \(savingRef\.current\) return/)
    expect(body.indexOf('savingRef.current = true')).toBeGreaterThan(-1)
    const afterGuard = body.slice(body.indexOf('if (savingRef.current) return'))
    expect(afterGuard.indexOf('savingRef.current = true')).toBeGreaterThan(-1)
    expect(afterGuard.indexOf('savingRef.current = true')).toBeLessThan(afterGuard.search(/\bawait\b/))
  })
  it('Save as quote saves the SAME lines and totals onto the Fast start deal (no re-pricing in between)', () => {
    expect(page).toMatch(/onDone=\{\(r\) => \{ setScratchSheetOpen\(false\); void saveProposal\(r\) \}\}/)
    expect(page).toMatch(/opportunity_id: attach\?\.opportunityId \|\| effectiveOpportunityId \|\| null/)
  })
  it('the builder remounts on every URL change, so Just price it never inherits an earlier quote', () => {
    expect(page).toMatch(/export default function ProposalBuilderPage\(\) \{\n\s+const searchParams = useSearchParams\(\)\n\s+return <ProposalBuilder key=\{searchParams\.toString\(\)\} \/>/)
    expect(page.match(/export default/g)).toHaveLength(1)
  })
  it('scratch needs the company switch and a brand-new quote; leaving warns in plain words', () => {
    expect(page).toMatch(/const scratch = quickPricingOn && searchParams\.get\('scratch'\) === '1' && !opportunityId && !proposalIdParam && !editingProposalId/)
    // The leave-with-unsaved-work warning is one hook (the Visits stop order uses it too).
    expect(page).toMatch(/useLeaveWarning\(scratchUnsaved\)/)
    expect(readFileSync('hooks/useLeaveWarning.ts', 'utf8')).toMatch(/This isn’t saved\. Leave anyway\?/)
    expect(page).toMatch(/This isn&apos;t saved\./)
  })
})

describe('Scratch pad saved for a builder: lines move to the builder\'s price list (D.R. Horton)', () => {
  // Scratch priced on the Default list; D.R. Horton's list has its own sod price and no Default-only items.
  const defaultItems = new Map([['d-sod', 'Sod installation'], ['d-tree', 'Tree'], ['d-wash', 'Soft wash']])
  const horton = [
    { id: 'h-sod', name: 'Sod installation', unit_price: 210 },
    { id: 'h-tree', name: 'Tree', unit_price: 350 },
    { id: 'h-pad', name: 'Pad (includes lot scrape)', unit_price: 650 },
  ]
  const lines = [
    { id: '1', pricebook_item_id: 'd-sod', name: 'Sod installation', quantity: 11, unit_price: 220, line_total: 2420 },
    { id: '2', pricebook_item_id: 'd-tree', name: 'Tree', quantity: 2, unit_price: 350, line_total: 700 },
    { id: '3', pricebook_item_id: 'd-wash', name: 'Soft wash', quantity: 1, unit_price: 225, line_total: 225 },
    { id: '4', pricebook_item_id: null, name: 'Typed line', quantity: 1, unit_price: 40, line_total: 40 },
  ]
  it('sod takes Horton\'s $210 and its item row; an item Horton does not sell is kept and flagged; typed lines untouched', () => {
    const r = moveLinesToList(lines, horton, (id) => defaultItems.get(id) ?? null)
    expect(r.lines[0]).toMatchObject({ pricebook_item_id: 'h-sod', unit_price: 210, line_total: 2310, list_unmatched: false })
    expect(r.lines[1]).toMatchObject({ pricebook_item_id: 'h-tree', unit_price: 350 })
    expect(r.lines[2]).toMatchObject({ pricebook_item_id: 'd-wash', unit_price: 225, list_unmatched: true })
    expect(r.lines[3]).toEqual(lines[3])
    expect(r.unmatched).toEqual(['Soft wash'])
    expect(r.moved).toBe(2)
  })
  it('the builder moves the lines and does NOT save when the customer\'s list differs (or cannot be read)', () => {
    const page = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(page).toMatch(/if \(attach && scratch && \(attach\.priceListId === undefined \|\| \(attach\.priceListId \?\? null\) !== \(priceListId \?\? null\)\)\) \{\n\s+await moveScratchToCustomerList\(attach\)\n\s+return/)
    expect(page).toMatch(/Prices changed for this builder — check before sending\./)
    expect(readFileSync(join(process.cwd(), 'app/api/proposals/fast-start/route.ts'), 'utf8')).toMatch(/resolveQuotePriceList\(ctx\.admin, ctx\.profile\.org_id, \{ customerId: r\.customerId, propertyId: input\.kind === 'existing' \? input\.propertyId : null \}\)/)
  })
  it('every price list names its sod the same, so it moves by name', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/data-fixes/2026-12-16_precision_calculator_rates.sql'), 'utf8')
    expect(sql).toMatch(/SELECT 'horton', 'Sod installation', 'pallet', 210\.00/)
    expect(sql).toMatch(/SELECT 'builders', 'Sod installation', 'pallet', 225\.00/)
  })
})

describe('Builder save guards and the New quote header', () => {
  const route = readFileSync(join(process.cwd(), 'app/api/proposals/builder/route.ts'), 'utf8')
  const put = route.slice(route.indexOf('// PUT'))
  const page = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
  const actions = readFileSync(join(process.cwd(), 'components/proposals/NewQuoteActions.tsx'), 'utf8')
  it('a PUT never moves a quote to another deal and checks the deal it attaches', () => {
    expect(put).toMatch(/\.select\('id, org_id, status, sent_at, opportunity_id, updated_at(?:, [a-z_]+)*'\)/)
    expect(put).toMatch(/if \(storedDealId && bodyDealId !== storedDealId\) \{\n\s+return NextResponse\.json\(\{ error: '[^']+' \}, \{ status: 409 \}\)/)
    expect(put).toMatch(/!storedDealId && bodyDealId && \(await dealHiddenFrom\(adminClient, profile, bodyDealId\)\)/)
  })
  it('a PUT is refused when the quote changed since the page loaded it', () => {
    expect(put).toMatch(/loaded_updated_at/)
    expect(put).toMatch(/This quote changed since you opened it — reload\./)
    expect(page).toMatch(/loaded_updated_at: loadedUpdatedAt/)
    expect(page).toMatch(/setLoadedUpdatedAt\(typeof p\.updated_at === 'string' \? p\.updated_at : null\)/)
  })
  it('the header keeps the same two slots before and after Fast start answers', () => {
    expect(actions).not.toMatch(/if \(!enabled\) return/)
    expect(actions).toMatch(/data-testid="scratch-pad-slot"/)
    expect(actions).toMatch(/invisible pointer-events-none/)
  })
  it('the stale check is atomic and a partial failure hands back the new stamp', () => {
    expect(put).toMatch(/\.eq\('updated_at', loadedAt\)/)
    expect(put.match(/await stale\(adminClient/g)).toHaveLength(3)
    expect(put).toMatch(/updateError\.code === 'PGRST116'/)
    expect(put).toMatch(/Failed to clear line items: \$\{delErr\.message\}`, proposal: updated \}/)
    expect(put).toMatch(/Failed to save proposal line items: \$\{lineItemsError\.message\}`, proposal: updated \}/)
    expect(page).toMatch(/if \(typeof data\?\.proposal\?\.updated_at === 'string'\) setLoadedUpdatedAt\(data\.proposal\.updated_at\)/)
  })
  it('header: placeholder only while loading, dropped once Fast start is not enabled', () => {
    expect(actions).toMatch(/\) : answered \? null : \(/)
    expect(actions).toMatch(/\.finally\(\(\) => setAnswered\(true\)\)/)
  })
})
