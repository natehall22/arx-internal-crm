/** @jest-environment node */
/**
 * Sender blanks (owner, 2026-12-21): the ONE prefill. Values the sender's side fills (and the automatic send day / cancel-by day)
 * are stamped into a copy of the PDF at send time, identical on every field with the same label; signers never get those fields;
 * a saved form without sender blanks is sent exactly as before.
 */
import { readFileSync } from 'fs'
import path from 'path'

import { PDFDocument, PDFPage } from 'pdf-lib'

const mockAdopt = jest.fn(async (_a: unknown, _org: string, p: string) => ({ ok: true as const, path: p, sha256: 'b'.repeat(64), info: { pageCount: 3 } }))
jest.mock('@/lib/signing/requests/store', () => ({
  ...jest.requireActual('@/lib/signing/requests/store'),
  adoptUploadedPdf: (...a: [unknown, string, string]) => mockAdopt(...a),
}))

import { cancelByYmd } from '@/lib/door-sale-cancel'
import { cleanFormDoc, renderFormPdf } from '@/lib/signing/form-pdf'
import { createRequest } from '@/lib/signing/requests/db'
import { autoDateOf, autoDateValue, parseAutoValue, previewAutoDate } from '@/lib/signing/requests/auto-dates'
import { applySenderValues, resolveSenderValues } from '@/lib/signing/requests/prefill'
import { stampSignedPdf } from '@/lib/signing/requests/pdf'
import { cleanFields, cleanRoles, senderBlanks, type PlacedField } from '@/lib/signing/requests/types'
import { filledStarter, findStarter, initialSenderBlanks } from '@/lib/signing/starter-forms'

const BRAND = { name: 'Bravo Lawn Care LLC', addressLine: '12 Elm St, Springfield', phone: '555-0100' }

async function starterForm(id: string) {
  const st = findStarter(id, 'lawn')!
  const f = filledStarter(st, BRAND)
  const doc = cleanFormDoc({ title: f.title, sections: f.sections, signers: f.signers, notice: f.notice === true, senderBlanks: initialSenderBlanks(f.sections.map((x) => x.body).join('\n'), f.signers, st.sender) })
  if ('error' in doc) throw new Error(doc.error)
  return renderFormPdf(doc, { legalName: BRAND.name, addressLine: BRAND.addressLine, phone: BRAND.phone, email: '' })
}

function fakeStorage(source: Uint8Array | null) {
  const uploads: Array<{ path: string; bytes: Uint8Array }> = []
  const admin = {
    storage: {
      from: () => ({
        download: async () => (source ? { data: new Blob([source as unknown as BlobPart]), error: null } : { data: null, error: { message: 'gone' } }),
        upload: async (p: string, bytes: Uint8Array) => { uploads.push({ path: p, bytes }); return { error: null } },
        remove: async () => ({ error: null }),
      }),
    },
  }
  return { admin: admin as never, uploads }
}

beforeEach(() => { mockAdopt.mockClear() })

describe('the cancel-by day', () => {
  it('third business day after the transaction day (Sunday and federal holidays skipped, Saturday counts)', () => {
    expect(cancelByYmd('2026-12-21')).toBe('2026-12-24')
    expect(cancelByYmd('2026-12-22')).toBe('2026-12-26')
    expect(autoDateValue('cancelBy', '2026-12-21')).toBe('Thursday, December 24, 2026')
    expect(autoDateValue('today', '2026-12-21')).toBe('Monday, December 21, 2026')
    expect(autoDateOf(' Cancel-by DATE ')).toBe('cancelBy')
    expect(autoDateOf('Date')).toBeNull()
  })
  it('the signer preview uses the COMPANY zone: late evening in Los Angeles is still the 21st even when the phone or UTC says the 22nd', () => {
    const now = new Date('2026-12-22T06:30:00Z')
    expect(previewAutoDate('today', 'America/Los_Angeles', now)).toBe('Monday, December 21, 2026')
    expect(previewAutoDate('today', 'America/New_York', now)).toBe('Tuesday, December 22, 2026')
    expect(previewAutoDate('cancelBy', 'America/Los_Angeles', now)).toBe('Thursday, December 24, 2026')
  })
  it('stored markers parse only for known kinds', () => {
    expect(parseAutoValue('auto:cancelBy|Saturday, December 26, 2026')).toEqual({ auto: 'cancelBy', text: 'Saturday, December 26, 2026' })
    expect(parseAutoValue('auto:nope|x')).toBeNull()
    expect(parseAutoValue('12/22/2026')).toBeNull()
  })
})

describe('resolveSenderValues', () => {
  const fields = [
    { id: 'a', roleKey: 'c', kind: 'text', page: 0, x: 0, y: 0, w: 0.1, h: 0.1, required: true, label: 'Price', sender: true },
    { id: 'b', roleKey: 'c', kind: 'text', page: 1, x: 0, y: 0, w: 0.1, h: 0.1, required: true, label: 'Price', sender: true },
    { id: 'c', roleKey: 'c', kind: 'text', page: 0, x: 0, y: 0, w: 0.1, h: 0.1, required: true, label: 'Cancel-by date', sender: true, auto: 'cancelBy' },
    { id: 'd', roleKey: 'c', kind: 'text', page: 0, x: 0, y: 0, w: 0.1, h: 0.1, required: true, label: 'Pet' },
  ] as PlacedField[]
  it('one value per label; signer fields are not asked', () => {
    expect(senderBlanks(fields)).toEqual([{ label: 'Price' }, { label: 'Cancel-by date', auto: 'cancelBy' }])
  })
  it('refuses a missing value; an automatic date is never asked or taken from the sender', () => {
    expect(resolveSenderValues(fields, {})).toEqual({ ok: false, error: 'Fill in "Price" before sending' })
    const r = resolveSenderValues(fields, { Price: ' $1,200 ', 'Cancel-by date': 'never' })
    if (!r.ok) throw new Error(r.error)
    expect(r.values.get('Price')).toBe('$1,200')
    expect(r.values.has('Cancel-by date')).toBe(false)
  })
})

describe('applySenderValues (single send and bulk)', () => {
  it('a saved form without sender blanks is sent as before: same file, same fields, no copy', async () => {
    const f = fakeStorage(null)
    const fields = [{ id: 'f1', roleKey: 'c', kind: 'signature', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true }]
    const r = await applySenderValues(f.admin, 'org-b', { source_path: 'org/org-b/t.pdf', source_sha256: 'a'.repeat(64), page_count: 1, fields }, undefined)
    expect(r).toEqual({ ok: true, path: 'org/org-b/t.pdf', sha256: 'a'.repeat(64), pageCount: 1, fields })
    expect(f.uploads).toHaveLength(0)
  })
  it('the notice: nothing stamped at send; both dates become the customer\'s date fields (filled when they sign), labels kept', async () => {
    const out = await starterForm('cancellation-notice')
    const f = fakeStorage(out.bytes)
    const r = await applySenderValues(f.admin, 'org-b', { source_path: 'org/org-b/n.pdf', source_sha256: 'a'.repeat(64), page_count: out.pageCount, fields: out.fields }, {})
    if (!r.ok) throw new Error(r.error)
    expect(f.uploads).toHaveLength(0)
    expect(r.path).toBe('org/org-b/n.pdf')
    expect(r.fields.some((x) => x.sender)).toBe(false)
    const autos = r.fields.filter((x) => x.auto)
    expect(autos.map((x) => x.kind)).toEqual(['date', 'date', 'date', 'date'])
    expect(autos.map((x) => x.label).sort()).toEqual(['Cancel-by date', 'Cancel-by date', 'Transaction date', 'Transaction date'])
    const roles = cleanRoles(out.roles)
    if ('error' in roles) throw new Error(roles.error)
    expect('error' in (cleanFields(r.fields, roles, out.pageCount) as object)).toBe(false)
  })
  it('the stamped signed copy prints the automatic dates bold and at least 10 pt', async () => {
    const out = await starterForm('cancellation-notice')
    const r = await applySenderValues(fakeStorage(out.bytes).admin, 'org-b', { source_path: 'p', source_sha256: 'a'.repeat(64), page_count: out.pageCount, fields: out.fields }, {})
    if (!r.ok) throw new Error(r.error)
    const drawn: Array<{ t: string; size: number; font: string }> = []
    const spy = jest.spyOn(PDFPage.prototype, 'drawText')
    spy.mockImplementation(function (this: PDFPage, t: string, o?: { size?: number; font?: { name: string } }) { drawn.push({ t, size: o?.size ?? 0, font: o?.font?.name ?? '' }) } as never)
    try {
      await stampSignedPdf(out.bytes, r.fields.filter((x) => x.auto).map((x) => ({ ...x, value: x.auto === 'cancelBy' ? 'Wednesday, September 30, 2026' : 'Wednesday, September 23, 2026' })), [])
    } finally {
      spy.mockRestore()
    }
    expect(drawn).toHaveLength(4)
    for (const d of drawn) { expect(d.size).toBeGreaterThanOrEqual(10); expect(d.font).toMatch(/Bold/) }
    // An ordinary date field with the same label (an uploaded form) is not made bold.
    const plain: Array<{ font: string }> = []
    const spy2 = jest.spyOn(PDFPage.prototype, 'drawText')
    spy2.mockImplementation(function (this: PDFPage, _t: string, o?: { font?: { name: string } }) { plain.push({ font: o?.font?.name ?? '' }) } as never)
    try {
      await stampSignedPdf(out.bytes, [{ id: 'p', roleKey: 'customer', kind: 'date', page: 0, x: 0.1, y: 0.1, w: 0.3, h: 0.03, required: true, label: 'Cancel-by date', value: '12/22/2026' }], [])
    } finally {
      spy2.mockRestore()
    }
    expect(plain[0].font).not.toMatch(/Bold/)
  })
  it('a change order needs every price before it can go; nothing is stored until then', async () => {
    const out = await starterForm('change-order')
    const f = fakeStorage(out.bytes)
    const r = await applySenderValues(f.admin, 'org-b', { source_path: 'p', source_sha256: 'a'.repeat(64), page_count: out.pageCount, fields: out.fields }, { 'Original price': '$9,000' })
    expect(r.ok).toBe(false)
    expect(f.uploads).toHaveLength(0)
  })
  it('a change order with its prices: one stamped copy in the company folder, signers keep only their own fields', async () => {
    const out = await starterForm('change-order')
    const f = fakeStorage(out.bytes)
    const typed = Object.fromEntries(senderBlanks(out.fields).map((b) => [b.label, 'x']))
    const r = await applySenderValues(f.admin, 'org-b', { source_path: 'p', source_sha256: 'a'.repeat(64), page_count: out.pageCount, fields: out.fields }, typed)
    if (!r.ok) throw new Error(r.error)
    expect(f.uploads).toHaveLength(1)
    expect(f.uploads[0].path).toMatch(/^org\/org-b\/signing\/uploads\/.+\.pdf$/)
    expect((await PDFDocument.load(f.uploads[0].bytes)).getPageCount()).toBe(out.pageCount)
    expect(r.fields.some((x) => x.sender)).toBe(false)
  })
})

describe('the engine never hands a sender field to a signer', () => {
  it('cleanFields keeps the sender flag (text only); createRequest refuses an unstamped sender field before writing', async () => {
    const roles = cleanRoles([{ key: 'customer', label: 'Customer' }])
    if ('error' in roles) throw new Error(roles.error)
    const raw = [
      { id: 's', roleKey: 'customer', kind: 'signature', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, sender: true },
      { id: 't', roleKey: 'customer', kind: 'text', page: 0, x: 0.1, y: 0.3, w: 0.2, h: 0.03, label: 'Price', sender: true },
    ]
    const fields = cleanFields(raw, roles, 1)
    if ('error' in fields) throw new Error(fields.error)
    expect(fields.map((f) => !!f.sender)).toEqual([false, true])
    const admin = { from: () => { throw new Error('must not write') } }
    const r = await createRequest(admin as never, { orgId: 'org-b', createdBy: 'u', title: 'X', sourcePath: 'p', sourceSha256: 'a', pageCount: 1, roles, fields, signers: [{ roleKey: 'customer', name: 'Pat', email: 'p@x.test' }] })
    expect(r).toMatchObject({ ok: false, status: 400 })
  })
  it('both send routes stamp through applySenderValues; the saved-form route checks permission before reading the body', () => {
    const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')
    expect(read('app/api/signing/requests/route.ts')).toMatch(/applySenderValues\(/)
    expect(read('app/api/signing/templates/[id]/bulk/route.ts')).toMatch(/applySenderValues\(/)
    const route = read('app/api/signing/templates/route.ts')
    const post = route.slice(route.indexOf('export async function POST'))
    expect(post.indexOf('savedFormRefusal(')).toBeGreaterThan(0)
    expect(post.indexOf('savedFormRefusal(')).toBeLessThan(post.indexOf('request.json()'))
  })
})
