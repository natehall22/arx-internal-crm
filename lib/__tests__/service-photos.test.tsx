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
import { PLAN_TEMPLATE_PHOTO, loadPhotoUrls, ownObjectPath, planPhotosReady, removePhoto, safePhotoUrl, savePhoto } from '@/lib/entity-photo'
import { buildQuoteView, loadQuotePhotos, type QuoteContext, type QuoteLineRow } from '@/lib/quotes/load'

type Row = Record<string, unknown>
type Call = { table: string; op: string; filters: Array<[string, unknown]>; values?: Row }
let calls: Call[] = []
let db: Record<string, Row[]> = {}
let errors: Record<string, { code: string; message: string }> = {} // "table:op" (op = select | update)
let objects = new Set<string>()
let events: string[] = []
let stamp = 0
let beforeUpdate: (() => void) | null = null
const uploads: string[] = []

/** A small in-memory database: select / update with eq, is, in, maybeSingle; templates get a new updated_at on every update (the DB trigger). */
function chain(table: string, op: 'select' | 'update', values?: Row) {
  const c: Call = { table, op, filters: [], values }
  calls.push(c)
  const run = () => {
    const err = errors[`${table}:${op}`]
    if (err) return { data: null, error: err }
    let rows = (db[table] ?? []).filter((r) => c.filters.every(([k, v]) => (k.startsWith('is:') ? r[k.slice(3)] === null : Array.isArray(v) ? v.includes(r[k]) : r[k] === v)))
    if (op === 'update') {
      beforeUpdate?.()
      rows = (db[table] ?? []).filter((r) => c.filters.every(([k, v]) => (k.startsWith('is:') ? r[k.slice(3)] === null : Array.isArray(v) ? v.includes(r[k]) : r[k] === v)))
      for (const r of rows) {
        Object.assign(r, values)
        if (table === 'service_plan_templates') r.updated_at = `2026-12-05T00:00:0${++stamp}Z`
      }
      events.push(`row:${JSON.stringify(values)}`)
    }
    return { data: rows.map((r) => ({ ...r })), error: null }
  }
  const q: Record<string, unknown> = {}
  q.select = () => q
  q.eq = (k: string, v: unknown) => (c.filters.push([k, v]), q)
  q.is = (k: string) => (c.filters.push([`is:${k}`, null]), q)
  q.in = (k: string, v: unknown) => (c.filters.push([k, v]), q)
  q.limit = () => q
  q.maybeSingle = async () => {
    const r = run()
    return r.error ? r : { data: (r.data as unknown[])[0] ?? null, error: null }
  }
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok)
  return q
}
const fakeAdmin = {
  from: (table: string) => ({ select: () => chain(table, 'select'), update: (v: Row) => chain(table, 'update', v) }),
  storage: {
    from: () => ({
      remove: async (paths: string[]) => (paths.forEach((p) => (objects.delete(p), events.push(`file-removed:${p}`))), {}),
      upload: async (p: string) => (uploads.push(p), objects.add(p), events.push(`file-added:${p}`), { error: null }),
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/pricebook-item-images/${p}` } }),
    }),
  },
} as never

beforeEach(() => {
  calls = []
  db = {}
  errors = {}
  objects = new Set()
  events = []
  stamp = 0
  beforeUpdate = null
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

const OLD = 'https://x.supabase.co/storage/v1/object/public/pricebook-item-images/o1/plan-t1.jpg?v=1'
const jpg = () => new File([new Uint8Array([1, 2, 3])], 'a.jpg', { type: 'image/jpeg' })
const formWith = (extra: Record<string, string> = {}) => {
  const f = new FormData()
  f.append('file', jpg())
  for (const [k, v] of Object.entries(extra)) f.append(k, v)
  return new Request('http://x', { method: 'POST', body: f })
}
const tpl = (over: Row = {}): Row => ({ id: 't1', org_id: 'o1', image_url: null, updated_at: 'v1', ...over })

describe('safePhotoUrl / loadPhotoUrls', () => {
  it('only https pictures; anything else is no photo', () => {
    expect(safePhotoUrl(img('a'))).toBe(img('a'))
    for (const bad of ['javascript:alert(1)', 'http://x/a.jpg', '/relative.jpg', 'https://x/a b.jpg', '', null, 5]) expect(safePhotoUrl(bad)).toBeNull()
  })
  it('reads only the asked ids in the asked company, drops unsafe values', async () => {
    db['pricebook_items'] = [{ id: 'i1', org_id: 'o1', image_url: img('i1') }, { id: 'i2', org_id: 'o1', image_url: 'javascript:x' }, { id: 'i3', org_id: 'o2', image_url: img('i3') }]
    const m = await loadPhotoUrls(fakeAdmin, 'o1', 'pricebook_items', ['i1', 'i2', 'i3', null, 'i1'])
    expect(Array.from(m.entries())).toEqual([['i1', img('i1')]])
    expect(calls[0].filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', ['i1', 'i2', 'i3']]]))
  })
  it('a database without the column (migration not applied) gives no photos and no error', async () => {
    errors['service_plan_templates:select'] = { code: '42703', message: 'column service_plan_templates.image_url does not exist' }
    expect((await loadPhotoUrls(fakeAdmin, 'o1', 'service_plan_templates', ['t1'])).size).toBe(0)
    expect(await planPhotosReady(fakeAdmin, 'o1')).toBe(false)
  })
})

describe('the customer quote page', () => {
  it('shows a photo only on the lines of that quote that have one', async () => {
    db['pricebook_items'] = [{ id: 'item-1', org_id: 'o1', image_url: img('item-1') }]
    db['service_plan_templates'] = [{ id: 'tpl-1', org_id: 'o1', image_url: img('tpl-1') }]
    const c = ctx([line('a', 'Spring cleanup', { pricebook_item_id: 'item-1' }), line('b', 'Typed line'), line('r', 'Gold plan', { service_plan_template_id: 'tpl-1', plan_start_date: '2027-01-01' } as Partial<QuoteLineRow>)])
    const photos = await loadQuotePhotos(fakeAdmin, 'o1', c)
    expect(photos).toEqual({ a: img('item-1'), r: img('tpl-1') })
    expect(calls.find((x) => x.table === 'pricebook_items')!.filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', ['item-1']]]))
    expect(calls.find((x) => x.table === 'service_plan_templates')!.filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', ['tpl-1']]]))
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
  it('a plan photo sits inside the tappable label', () => {
    const c = ctx([line('r', 'Gold plan', { service_plan_template_id: 'tpl-1', is_optional: true, plan_start_date: '2027-01-01' } as Partial<QuoteLineRow>)])
    c.recurring = { r: { template: { id: 'tpl-1', version: 1, name: 'Gold', billing_basis: 'per_month', seasons: [], allowCustom: true, active: true }, facts: { detail: '$10 a month', termsLine: 'x' } } } as never
    const html = renderToStaticMarkup(<QuoteClient token="t" view={buildQuoteView({ ctx: c, state: 'open', company, approval: null, photos: { r: img('tpl-1') } })} />)
    const label = html.slice(html.indexOf('<label'), html.indexOf('</label>'))
    expect(label).toContain(img('tpl-1'))
  })
  it('a photo failing to load never fails the page', async () => {
    errors['pricebook_items:select'] = { code: 'XX000', message: 'boom' }
    expect(await loadQuotePhotos(fakeAdmin, 'o1', ctx([line('a', 'x', { pricebook_item_id: 'item-1' })]))).toEqual({})
  })
})

describe('who may change a photo', () => {
  it('a plan photo needs the template editor guard; a refusal saves and uploads nothing', async () => {
    mockAuth.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Only an admin or owner can change plan templates' }), { status: 403 }))
    expect((await planPhotoPost(formWith(), { params: { id: 't1' } })).status).toBe(403)
    mockAuth.mockResolvedValueOnce(new Response('{}', { status: 403 }))
    expect((await planPhotoDelete(new Request('http://x', { method: 'DELETE' }), { params: { id: 't1' } })).status).toBe(403)
    expect(mockAuth).toHaveBeenCalledWith('templates')
    expect(uploads).toEqual([])
    expect(calls).toEqual([])
  })
  it('field roles and signed-out people cannot change a price-book item photo', async () => {
    mockRequireAuth.mockResolvedValueOnce({ profile: { role: 'setter', org_id: 'o1' } })
    expect((await itemPhotoPost(formWith() as never, { params: { id: 'i1' } })).status).toBe(403)
    mockRequireAuth.mockRejectedValueOnce(new Error('no'))
    expect((await itemPhotoPost(formWith() as never, { params: { id: 'i1' } })).status).toBe(401)
    expect(uploads).toEqual([])
  })
})

describe('price-book item route (happy path)', () => {
  it('stores under the company folder with a unique name and writes exactly that URL; the old object goes after the row switched', async () => {
    mockRequireAuth.mockResolvedValue({ profile: { role: 'admin', org_id: 'o1' } })
    db['pricebook_items'] = [{ id: 'i1', org_id: 'o1', image_url: 'https://x.supabase.co/storage/v1/object/public/pricebook-item-images/o1/i1.png' }]
    const r = await itemPhotoPost(formWith() as never, { params: { id: 'i1' } })
    expect(r.status).toBe(200)
    const { image_url } = await r.json()
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toMatch(/^o1\/i1-\d+[a-z0-9]*\.jpg$/)
    expect(image_url).toBe(`https://x.supabase.co/storage/v1/object/public/pricebook-item-images/${uploads[0]}`)
    const upd = calls.find((c) => c.op === 'update')!
    expect(upd.values).toEqual({ image_url })
    expect(upd.filters).toEqual(expect.arrayContaining([['org_id', 'o1'], ['id', 'i1']]))
    // order: new file, row switched, THEN the old (legacy-named) file removed
    expect(events.map((e) => e.split(':')[0])).toEqual(['file-added', 'row', 'file-removed'])
    expect(events[2]).toBe('file-removed:o1/i1.png')
  })
  it('an unknown id is 404, a database error is 500 (never 404)', async () => {
    mockRequireAuth.mockResolvedValue({ profile: { role: 'admin', org_id: 'o1' } })
    db['pricebook_items'] = []
    expect((await itemPhotoPost(formWith() as never, { params: { id: 'nope' } })).status).toBe(404)
    errors['pricebook_items:select'] = { code: 'XX000', message: 'boom' }
    expect((await itemPhotoPost(formWith() as never, { params: { id: 'i1' } })).status).toBe(500)
    errors['pricebook_items:select'] = { code: '22P02', message: 'invalid input syntax for type uuid' }
    expect((await itemPhotoPost(formWith() as never, { params: { id: 'not-a-uuid' } })).status).toBe(404)
    expect(uploads).toEqual([])
  })
})

describe('plan photo: save, replace, remove', () => {
  it('an admin saves under the company folder with the plan- name and gets the new save version back', async () => {
    mockAuth.mockResolvedValue({ admin: fakeAdmin, orgId: 'o1', userId: 'u1' })
    db['service_plan_templates'] = [tpl()]
    const r = await planPhotoPost(formWith({ expectedUpdatedAt: 'v1' }), { params: { id: 't1' } })
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(uploads[0]).toMatch(/^o1\/plan-t1-\d+[a-z0-9]*\.jpg$/)
    expect(body.updated_at).toBe('2026-12-05T00:00:01Z')
    expect(body.image_url).toContain(uploads[0])
    expect(calls.every((c) => c.filters.some(([k, v]) => k === 'org_id' && v === 'o1'))).toBe(true)
  })
  it('another company’s template id finds nothing: 404, nothing uploaded', async () => {
    db['service_plan_templates'] = [tpl({ org_id: 'o2' })]
    const r = await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })
    expect(r).toMatchObject({ ok: false, status: 404 })
    expect(uploads).toEqual([])
  })
  it('before the database update, saving a photo says so (503) and uploads nothing', async () => {
    errors['service_plan_templates:select'] = { code: '42703', message: 'column service_plan_templates.image_url does not exist' }
    expect(await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })).toMatchObject({ ok: false, status: 503 })
    expect(uploads).toEqual([])
  })
  it('removePhoto updates the row FIRST, then deletes the file (only its own)', async () => {
    db['service_plan_templates'] = [tpl({ image_url: OLD })]
    objects.add('o1/plan-t1.jpg')
    const r = await removePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', { expectedUpdatedAt: 'v1' })
    expect(r).toMatchObject({ ok: true, image_url: null })
    expect(db['service_plan_templates'][0].image_url).toBeNull()
    expect(events.map((e) => e.split(':')[0])).toEqual(['row', 'file-removed'])
    expect(events[1]).toBe('file-removed:o1/plan-t1.jpg')
  })
  it('never deletes an object that is not under this row’s own name', async () => {
    db['service_plan_templates'] = [tpl({ image_url: 'https://x.supabase.co/storage/v1/object/public/pricebook-item-images/o2/plan-t1.jpg' })]
    await removePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', { expectedUpdatedAt: 'v1' })
    expect(events.filter((e) => e.startsWith('file-removed'))).toEqual([])
    expect(ownObjectPath('o1', PLAN_TEMPLATE_PHOTO, 't1', 'https://x/storage/v1/object/public/pricebook-item-images/o1/plan-t10.jpg')).toBeNull()
    expect(ownObjectPath('o1', PLAN_TEMPLATE_PHOTO, 't1', 'https://x/storage/v1/object/public/pricebook-item-images/o1/plan-t1-123abc.png?v=2')).toBe('o1/plan-t1-123abc.png')
  })
})

describe('a template photo change must name the version it holds', () => {
  it('no expectedUpdatedAt: 400 for save and remove, nothing uploaded or written', async () => {
    db['service_plan_templates'] = [tpl({ image_url: OLD })]
    expect(await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg())).toMatchObject({ ok: false, status: 400 })
    expect(await removePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1')).toMatchObject({ ok: false, status: 400 })
    expect(uploads).toEqual([])
    expect(calls.some((c) => c.op === 'update')).toBe(false)
  })
})

describe('M2: a lost race never damages either picture', () => {
  it('the row changed after we read it: 409, our new object is deleted, the other picture is untouched', async () => {
    db['service_plan_templates'] = [tpl({ image_url: OLD })]
    objects.add('o1/plan-t1.jpg')
    // someone else switches the photo between our read and our update
    beforeUpdate = () => {
      db['service_plan_templates'][0].image_url = 'https://x.supabase.co/storage/v1/object/public/pricebook-item-images/o1/plan-t1-other.jpg'
    }
    const r = await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(uploads).toHaveLength(1)
    expect(objects.has(uploads[0])).toBe(false) // ours is gone
    expect(objects.has('o1/plan-t1.jpg')).toBe(true) // the old file was never deleted before a successful switch
    expect(events.filter((e) => e.startsWith('file-removed'))).toEqual([`file-removed:${uploads[0]}`])
  })
  it('a failed row write leaves the old picture in place', async () => {
    db['service_plan_templates'] = [tpl({ image_url: OLD })]
    objects.add('o1/plan-t1.jpg')
    errors['service_plan_templates:update'] = { code: 'XX000', message: 'boom' }
    expect(await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })).toMatchObject({ ok: false, status: 500 })
    expect(objects.has('o1/plan-t1.jpg')).toBe(true)
    expect(objects.size).toBe(1)
  })
})

describe('M1: two admins, one template', () => {
  it('A uploads against the version both hold; B, still holding it, is refused and the editors never get ahead of each other', async () => {
    db['service_plan_templates'] = [tpl()]
    const a = await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })
    expect(a).toMatchObject({ ok: true, updated_at: '2026-12-05T00:00:01Z' })
    // B's page still holds v1: its upload is refused (nothing left in storage) and so is its remove
    const b = await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })
    expect(b).toMatchObject({ ok: false, status: 409 })
    expect(uploads).toHaveLength(1)
    expect(await removePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', { expectedUpdatedAt: 'v1' })).toMatchObject({ ok: false, status: 409 })
    expect(db['service_plan_templates'][0].image_url).toBe((a as { image_url: string }).image_url)
    // B reloads, holds A's version, and succeeds
    expect(await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: '2026-12-05T00:00:01Z' })).toMatchObject({ ok: true })
  })
  it('B saves the template text (version moves) between A opening the editor and A adding a photo: A is refused', async () => {
    db['service_plan_templates'] = [tpl()]
    db['service_plan_templates'][0].updated_at = 'v2' // B's save
    expect(await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })).toMatchObject({ ok: false, status: 409 })
    expect(uploads).toEqual([])
  })
  it('the version can also move between our read and our write: still 409, new object cleaned up', async () => {
    db['service_plan_templates'] = [tpl()]
    beforeUpdate = () => {
      db['service_plan_templates'][0].updated_at = 'v2'
    }
    expect(await savePhoto(fakeAdmin, 'o1', PLAN_TEMPLATE_PHOTO, 't1', jpg(), { expectedUpdatedAt: 'v1' })).toMatchObject({ ok: false, status: 409 })
    expect(objects.size).toBe(0)
  })
})
