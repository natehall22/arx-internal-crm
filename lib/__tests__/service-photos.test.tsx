/** @jest-environment node */
/**
 * One optional photo on a plan template / package and on price-book items: who may change it, that the customer quote page
 * shows only the photos of THAT quote's own lines, and that a database without the column behaves (no photo, never an error).
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const mockAuth = jest.fn()
const mockRequireAuth = jest.fn()
jest.mock('@/lib/service-plans-access', () => ({ servicePlanRouteAuth: (...a: unknown[]) => mockAuth(...a) }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: (...a: unknown[]) => mockRequireAuth(...a) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => fakeAdmin }))

import QuoteClient from '@/components/quotes/QuoteClient'
import { POST as planPhotoPost, DELETE as planPhotoDelete } from '@/app/api/admin/service-plan-templates/[id]/image/route'
import { POST as itemPhotoPost } from '@/app/api/admin/pricing/items/[id]/image/route'
import { PLAN_TEMPLATE_PHOTO, loadPhotoUrls, safePhotoUrl, savePhoto } from '@/lib/entity-photo'
import { buildQuoteView, loadQuotePhotos, type QuoteContext, type QuoteLineRow } from '@/lib/quotes/load'

type Call = { table: string; op: string; filters: Array<[string, unknown]> }
let calls: Call[] = []
let tables: Record<string, { rows?: Array<Record<string, unknown>>; error?: { code: string; message: string } }> = {}
const uploads: string[] = []

function chain(table: string, op: string) {
  const c: Call = { table, op, filters: [] }
  calls.push(c)
  const res = () => {
    const t = tables[`${table}:${op}`] ?? tables[table] ?? { rows: [] }
    return t.error ? { data: null, error: t.error } : { data: t.rows ?? [], error: null }
  }
  const q: Record<string, unknown> = {}
  const self = () => q
  for (const m of ['select', 'update', 'order', 'limit']) q[m] = (..._a: unknown[]) => q
  q.eq = (k: string, v: unknown) => (c.filters.push([k, v]), q)
  q.in = (k: string, v: unknown) => (c.filters.push([k, v]), q)
  q.maybeSingle = async () => {
    const r = res()
    return r.error ? r : { data: (r.data as unknown[])[0] ?? null, error: null }
  }
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve(res()).then(ok)
  void self
  return q
}
const fakeAdmin = {
  from: (table: string) => ({
    select: (...a: unknown[]) => { const q = chain(table, 'select') as { select: (...x: unknown[]) => unknown }; return q.select(...a) },
    update: (...a: unknown[]) => { const q = chain(table, 'update') as { select: (...x: unknown[]) => unknown }; void a; return q },
  }),
  storage: { from: () => ({ remove: async () => ({}), upload: async (p: string) => (uploads.push(p), { error: null }), getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/pricebook-item-images/${p}` } }) }) },
} as never

beforeEach(() => {
  calls = []
  tables = {}
  uploads.length = 0
  jest.resetAllMocks()
})

const img = (id: string) => `https://x.supabase.co/storage/v1/object/public/pricebook-item-images/o1/${id}.jpg`

const line = (id: string, name: string, over: Partial<QuoteLineRow> = {}): QuoteLineRow =>
  ({ id, name, description: null, category: null, quantity: 1, unit: 'home', unit_price: 100, line_total: 100, taxable: null, show_to_customer: false, sort_order: 0, is_optional: null, optional_default_on: null, pricebook_item_id: null, ...over }) as QuoteLineRow
const ctx = (lines: QuoteLineRow[]): QuoteContext =>
  ({
    proposal: { id: 'p1', status: 'sent', title: 'Quote', proposal_number: 'P-1', customer_name: 'Pat', customer_address: '1 Oak', discount_amount: 0, discount_percent: 0, tax_rate: 0, scope_of_work: '', terms_conditions: '', deposit_mode: null, deposit_value: null },
    lines,
    tax: { kind: 'legacy', percent: 0 },
    settings: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0, linkDays: 30, terms: '' },
    customerId: null,
    today: '2026-12-04',
    recurring: {},
  }) as unknown as QuoteContext
const company = { name: 'Precision', phone: '', email: '', logoHref: null }

describe('safePhotoUrl / loadPhotoUrls', () => {
  it('only https pictures; anything else is no photo', () => {
    expect(safePhotoUrl(img('a'))).toBe(img('a'))
    for (const bad of ['javascript:alert(1)', 'http://x/a.jpg', '/relative.jpg', 'https://x/a b.jpg', '', null, 5]) expect(safePhotoUrl(bad)).toBeNull()
  })
  it('reads only the asked ids in the asked company, drops unsafe values', async () => {
    tables['pricebook_items'] = { rows: [{ id: 'i1', image_url: img('i1') }, { id: 'i2', image_url: 'javascript:x' }] }
    const m = await loadPhotoUrls(fakeAdmin, 'o1', 'pricebook_items', ['i1', 'i2', null, 'i1'])
    expect(Array.from(m.entries())).toEqual([['i1', img('i1')]])
    expect(calls[0].filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', ['i1', 'i2']]]))
  })
  it('a database without the column (migration not applied) gives no photos and no error', async () => {
    tables['service_plan_templates'] = { error: { code: '42703', message: 'column service_plan_templates.image_url does not exist' } }
    expect((await loadPhotoUrls(fakeAdmin, 'o1', 'service_plan_templates', ['t1'])).size).toBe(0)
  })
})

describe('the customer quote page', () => {
  it('shows a photo only on the lines of that quote that have one', async () => {
    tables['pricebook_items'] = { rows: [{ id: 'item-1', image_url: img('item-1') }] }
    tables['service_plan_templates'] = { rows: [{ id: 'tpl-1', image_url: img('tpl-1') }] }
    const c = ctx([line('a', 'Spring cleanup', { pricebook_item_id: 'item-1' }), line('b', 'Typed line'), line('r', 'Gold plan', { service_plan_template_id: 'tpl-1', plan_start_date: '2027-01-01' } as Partial<QuoteLineRow>)])
    const photos = await loadQuotePhotos(fakeAdmin, 'o1', c)
    expect(photos).toEqual({ a: img('item-1'), r: img('tpl-1') })
    // The lookups name only this quote's own item / template ids, inside this company.
    const itemCall = calls.find((x) => x.table === 'pricebook_items')!
    expect(itemCall.filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', ['item-1']]]))
    const tplCall = calls.find((x) => x.table === 'service_plan_templates')!
    expect(tplCall.filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', ['tpl-1']]]))
    const view = buildQuoteView({ ctx: c, state: 'open', company, approval: null, photos })
    expect(view.required.find((l) => l.id === 'a')?.imageUrl).toBe(img('item-1'))
    expect(view.required.find((l) => l.id === 'b')?.imageUrl).toBeUndefined()
  })
  it('a photo for a line that is not on the quote never appears; no photos = markup without any image', () => {
    const c = ctx([line('a', 'Spring cleanup')])
    const view = buildQuoteView({ ctx: c, state: 'open', company, approval: null, photos: { zzz: img('other-customer') } })
    const html = renderToStaticMarkup(<QuoteClient token="t" view={view} />)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('other-customer')
    const withPhoto = renderToStaticMarkup(<QuoteClient token="t" view={buildQuoteView({ ctx: c, state: 'open', company, approval: null, photos: { a: img('item-1') } })} />)
    expect(withPhoto).toContain(img('item-1'))
    expect(withPhoto).toContain('alt="Spring cleanup"')
  })
  it('a photo failing to load never fails the page', async () => {
    tables['pricebook_items'] = { error: { code: 'XX000', message: 'boom' } }
    expect(await loadQuotePhotos(fakeAdmin, 'o1', ctx([line('a', 'x', { pricebook_item_id: 'item-1' })]))).toEqual({})
  })
})

describe('who may change a photo', () => {
  const form = () => {
    const f = new FormData()
    f.append('file', new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' }))
    return new Request('http://x', { method: 'POST', body: f })
  }
  it('a plan photo needs the template editor guard; a refusal saves and uploads nothing', async () => {
    mockAuth.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Only an admin or owner can change plan templates' }), { status: 403 }))
    expect((await planPhotoPost(form(), { params: { id: 't1' } })).status).toBe(403)
    mockAuth.mockResolvedValueOnce(new Response('{}', { status: 403 }))
    expect((await planPhotoDelete(new Request('http://x', { method: 'DELETE' }), { params: { id: 't1' } })).status).toBe(403)
    expect(mockAuth).toHaveBeenCalledWith('templates')
    expect(uploads).toEqual([])
    expect(calls).toEqual([])
  })
  it('field roles and signed-out people cannot change a price-book item photo', async () => {
    mockRequireAuth.mockResolvedValueOnce({ profile: { role: 'setter', org_id: 'o1' } })
    expect((await itemPhotoPost(form() as never, { params: { id: 'i1' } })).status).toBe(403)
    mockRequireAuth.mockRejectedValueOnce(new Error('no'))
    expect((await itemPhotoPost(form() as never, { params: { id: 'i1' } })).status).toBe(401)
    expect(uploads).toEqual([])
  })
  it('an admin saves to the company’s own folder, under the plan- name, and gets the new save version back', async () => {
    mockAuth.mockResolvedValueOnce({ admin: fakeAdmin, orgId: 'o1', userId: 'u1' })
    tables['service_plan_templates:select'] = { rows: [{ id: 't1', image_url: null }] }
    tables['service_plan_templates:update'] = { rows: [{ id: 't1', updated_at: '2026-12-05T00:00:00Z' }] }
    const r = await planPhotoPost(form(), { params: { id: 't1' } })
    expect(r.status).toBe(200)
    expect(uploads).toEqual(['o1/plan-t1.jpg'])
    const body = await r.json()
    expect(body.updated_at).toBe('2026-12-05T00:00:00Z')
    expect(body.image_url).toContain('o1/plan-t1.jpg?v=')
    expect(calls.every((c) => c.filters.some(([k, v]) => k === 'org_id' && v === 'o1'))).toBe(true)
  })
  it('another company’s template id finds nothing: 404, nothing uploaded', async () => {
    tables['service_plan_templates:select'] = { rows: [] }
    const r = await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 'someone-elses', new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' }))
    expect(r).toMatchObject({ ok: false, status: 404 })
    expect(uploads).toEqual([])
  })
  it('before the database update, saving a photo says so (503) and uploads nothing', async () => {
    tables['service_plan_templates:select'] = { error: { code: '42703', message: 'column service_plan_templates.image_url does not exist' } }
    const r = await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' }))
    expect(r).toMatchObject({ ok: false, status: 503 })
    expect(uploads).toEqual([])
  })
})
