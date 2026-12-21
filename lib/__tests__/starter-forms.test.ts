/** @jest-environment node */
/**
 * Starter forms + draft_saved_form (owner, 2026-12-21): every starter renders to a PDF with its fields placed, carries the company's
 * own brand only (no ARX / trade words for a non-roofing company), the door-sale notice is bold >= 10 pt and printed twice, the ONE
 * writer `createSavedForm` checks permission before writing, and the AI tool only prepares, through that same writer.
 */
import { readFileSync } from 'fs'
import path from 'path'

import { PDFDocument, PDFPage } from 'pdf-lib'

import { cleanFormDoc, renderFormPdf } from '@/lib/signing/form-pdf'
import { cleanFields, cleanRoles } from '@/lib/signing/requests/types'
import { filledStarter, findStarter, initialSenderBlanks, missingBrand, starterSummaries } from '@/lib/signing/starter-forms'

const { TERMS } = require('../../scripts/roofing-terms.cjs') as { TERMS: RegExp }

let mockBarred = false
let mockManager = true
let mockCustomDocs = true
let mockBrandOk = true
let mockProfileId = 'lawn'
let mockAddress = '12 Elm St, Springfield'
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn(async () => mockBarred) }))
jest.mock('@/lib/signing/access', () => ({ mayManageSavedForms: jest.fn(async () => mockManager) }))
jest.mock('@/lib/signing/settings-server', () => ({ loadSigningSettings: jest.fn(async () => ({ customDocuments: mockCustomDocs })) }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: jest.fn(async () => ({ id: mockProfileId })) }))
jest.mock('@/lib/org-brand', () => {
  const brand = () => ({ name: 'Bravo Lawn', legalName: 'Bravo Lawn Care LLC', addressLine: mockAddress, phone: '555-0100', email: 'office@bravo.test' })
  return {
    getOrgBrandResult: jest.fn(async () => ({ ok: mockBrandOk, brand: brand() })),
    brandDocument: (b: unknown) => b,
    getDocumentBrand: jest.fn(async () => brand()),
  }
})
const mockAdopt = jest.fn(async (_a: unknown, _org: string, p: string) => ({ ok: true as const, path: p, sha256: 'a'.repeat(64), info: { pageCount: 1 } }))
jest.mock('@/lib/signing/requests/store', () => ({ adoptUploadedPdf: (...a: [unknown, string, string]) => mockAdopt(...a) }))

import { draftSavedFormTool } from '@/lib/ai-connector/tools/forms'
import { ToolError, type ToolContext } from '@/lib/ai-connector/tools/types'
import { createSavedForm } from '@/lib/signing/saved-forms'

const BRAND = { name: 'Bravo Lawn Care LLC', addressLine: '12 Elm St, Springfield', phone: '555-0100' }
const PDF_BRAND = { legalName: 'Bravo Lawn Care LLC', addressLine: '12 Elm St, Springfield', phone: '555-0100', email: 'office@bravo.test' }
const ORG = 'org-b'

type Drawn = { text: string; size: number; font: string }
type DrawnAt = Drawn & { page: PDFPage; x: number; width: number }
async function renderDoc(input: Parameters<typeof cleanFormDoc>[0]) {
  const doc = cleanFormDoc(input)
  if ('error' in doc) throw new Error(doc.error)
  const drawn: DrawnAt[] = []
  const spy = jest.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, text: string, o?: { size?: number; x?: number; font?: { name: string; widthOfTextAtSize: (t: string, s: number) => number } }) {
    drawn.push({ text, size: o?.size ?? 0, font: o?.font?.name ?? '', page: this, x: o?.x ?? 0, width: o?.font ? o.font.widthOfTextAtSize(text, o.size ?? 0) : 0 })
  } as never)
  try {
    return { doc, out: await renderFormPdf(doc, PDF_BRAND), drawn }
  } finally {
    spy.mockRestore()
  }
}
async function render(id: string, profile = 'lawn') {
  const st = findStarter(id, profile)!
  const f = filledStarter(st, BRAND)
  const words = f.sections.map((x) => x.body).join('\n')
  return renderDoc({ title: f.title, sections: f.sections, signers: f.signers, notice: f.notice === true, senderBlanks: initialSenderBlanks(words, f.signers, st.sender) })
}

describe('every starter renders with its fields placed', () => {
  const ids = starterSummaries().map((s) => s.id)
  it('has the requested starters', () => {
    for (const id of ['change-order', 'work-authorization', 'completion-signoff', 'lien-conditional-progress', 'lien-unconditional-progress', 'lien-conditional-final', 'lien-unconditional-final', 'subcontractor-agreement', 'photo-release', 'hoa-request', 'warranty-transfer', 'cancellation-notice']) expect(ids).toContain(id)
  })
  it.each(ids)('%s: a valid saved form (every signer has signature + name + date), company brand only', async (id) => {
    const { out, drawn } = await render(id)
    const loaded = await PDFDocument.load(out.bytes)
    expect(loaded.getPageCount()).toBe(out.pageCount)
    const roles = cleanRoles(out.roles)
    if ('error' in roles) throw new Error(roles.error)
    const fields = cleanFields(out.fields, roles, out.pageCount)
    if ('error' in fields) throw new Error(fields.error)
    for (const r of roles) for (const k of ['signature', 'name', 'date']) expect(out.fields.some((f) => f.roleKey === r.key && f.kind === k)).toBe(true)
    const all = drawn.map((d) => d.text).join(' ')
    expect(all).toContain('Bravo Lawn Care LLC')
    expect(all).not.toMatch(TERMS) // no ARX / roofing / trade words for a lawn company
    expect(all).not.toMatch(/\{company|\{companyAddress|\{companyPhone/)
  })
  it('the roofing profile alone gets the manufacturer warranty section', () => {
    const lawn = findStarter('warranty-transfer', 'lawn')!
    const roof = findStarter('warranty-transfer', 'roofing')!
    expect(roof.sections.length).toBe(lawn.sections.length + 1)
    expect(JSON.stringify(lawn)).not.toMatch(TERMS)
  })
  it('a starter printing the company address or phone is refused while it is blank', () => {
    expect(missingBrand(findStarter('cancellation-notice', 'lawn')!, { ...BRAND, addressLine: '' })).toEqual(['address'])
    expect(missingBrand(findStarter('photo-release', 'lawn')!, { ...BRAND, phone: ' ' })).toEqual(['phone'])
    expect(missingBrand(findStarter('change-order', 'lawn')!, { ...BRAND, addressLine: '', phone: '' })).toEqual([])
    expect(missingBrand(findStarter('change-order', 'lawn')!, { name: '', addressLine: '', phone: '' })).toEqual(['company name'])
  })
})

describe('door-sale Notice of Cancellation', () => {
  it('the dates are computed at send (sender, auto, same label on both copies); the buyer types nothing; receipt signed before copy 2', async () => {
    const { out, drawn } = await render('cancellation-notice')
    const sender = out.fields.filter((f) => f.sender)
    expect(sender.map((f) => f.auto).sort()).toEqual(['cancelBy', 'cancelBy', 'today', 'today'])
    expect(new Set(sender.filter((f) => f.auto === 'cancelBy').map((f) => f.label)).size).toBe(1)
    expect(out.fields.filter((f) => !f.sender).map((f) => f.kind).sort()).toEqual(['date', 'name', 'signature'])
    const pages = Array.from(new Set(drawn.map((d) => d.page)))
    const copy2 = pages.indexOf(drawn.find((d) => d.text.includes('Copy 2 of 2'))!.page)
    const sig = out.fields.find((f) => f.kind === 'signature')!
    expect(sig.page).toBeLessThan(copy2)
    expect(out.fields.filter((f) => !f.sender).every((f) => f.page < copy2)).toBe(true)
  })
  it('every word bold and at least 10 pt, two copies, 3 business days', async () => {
    const { doc, drawn } = await render('cancellation-notice')
    expect(doc.notice).toBe(true)
    for (const d of drawn) {
      expect(d.size).toBeGreaterThanOrEqual(10)
      expect(d.font).toMatch(/Bold/)
    }
    const all = drawn.map((d) => d.text).join(' ')
    expect(all).toContain('Copy 1 of 2')
    expect(all).toContain('Copy 2 of 2')
    expect(all.split('THREE').length - 1).toBe(2)
  })
})

describe('blank ownership: money, dates and rates are the sender side, never the signer', () => {
  it('change order: prices and the change are sender fields; the customer types nothing of ours', async () => {
    const { out } = await render('change-order')
    const sender = new Set(out.fields.filter((f) => f.sender).map((f) => f.label))
    for (const l of ['Original price', 'Change amount', 'New total', 'Description of the change', 'Agreement date']) expect(sender).toContain(l)
    expect(out.fields.filter((f) => f.kind === 'text' && !f.sender)).toHaveLength(0)
  })
  it('subcontractor agreement: the sub types only their business name; rate, pay and coverage are ours', async () => {
    const { out } = await render('subcontractor-agreement')
    const signerText = out.fields.filter((f) => f.kind === 'text' && !f.sender).map((f) => f.label)
    expect(signerText).toEqual(['Subcontractor business name'])
    expect(out.fields.filter((f) => f.sender).map((f) => f.label)).toEqual(expect.arrayContaining(['Rate or pay split', 'Pay schedule', 'Coverage amount']))
  })
  it('warranty transfer: the transfer fee is ours', async () => {
    const { out } = await render('warranty-transfer')
    expect(out.fields.find((f) => f.label === 'Transfer fee')?.sender).toBe(true)
  })
  it('the editor (or AI) choice wins; unknown labels are ignored; default rule for forms without a list', () => {
    const doc = cleanFormDoc({ title: 'X', sections: [{ heading: '', body: 'Price: [Price]\nYour pet: [Pet name]\n[Customer name]' }], signers: [{ label: 'Customer' }], senderBlanks: ['Pet name', 'Nope', 'Customer name'] })
    if ('error' in doc) throw new Error(doc.error)
    expect(doc.senderBlanks).toEqual(['Pet name'])
    expect(initialSenderBlanks('Price: [Price]\nYour pet: [Pet name]', [{ label: 'Customer' }])).toEqual(['Price'])
  })
  it('unconditional lien waivers carry the bold do-not-sign line; conditional ones do not', async () => {
    const { drawn } = await render('lien-unconditional-final')
    // Words are drawn one by one: every word of that line is there, in bold.
    const words = ['NOTICE:', 'DO', 'NOT', 'SIGN', 'THIS', 'WAIVER', 'UNLESS', 'PAID']
    const line = drawn.filter((d) => words.includes(d.text))
    expect(new Set(line.map((d) => d.text)).size).toBe(words.length)
    expect(line.every((d) => /Bold/.test(d.font))).toBe(true)
    expect(JSON.stringify(findStarter('lien-conditional-final', 'lawn'))).not.toMatch(/DO NOT SIGN/)
  })
})

describe('nothing runs past the margins', () => {
  it('120-character title and headings and a 200-character word wrap inside the page', async () => {
    const long = 'Heading '.repeat(15).trim().slice(0, 120)
    const { drawn, out } = await renderDoc({ title: 'T'.repeat(120), sections: [{ heading: long, body: `${'x'.repeat(200)} and [Price] ${'W'.repeat(90)}` }, { heading: 'H'.repeat(120), body: 'ok' }], signers: [{ label: 'Customer'.repeat(5) }] })
    for (const d of drawn) {
      expect(d.x).toBeGreaterThanOrEqual(54 - 0.01)
      expect(d.x + d.width).toBeLessThanOrEqual(612 - 54 + 0.5)
    }
    for (const f of out.fields) expect(f.x + f.w).toBeLessThanOrEqual(1.0001)
  })
})

function fakeAdmin() {
  const uploads: string[] = []
  const removes: string[] = []
  const inserts: Array<Record<string, unknown>> = []
  const admin = {
    storage: { from: () => ({ upload: async (p: string) => { uploads.push(p); return { error: null } }, remove: async (p: string[]) => { removes.push(...p); return { error: null } } }) },
    from: (t: string) => ({ insert: (row: Record<string, unknown>) => { inserts.push({ table: t, ...row }); return { select: () => ({ single: async () => ({ data: { id: 'tpl-1' }, error: null }) }) } } }),
  }
  return { admin: admin as never, uploads, removes, inserts }
}
const me = { id: 'u-me', role: 'manager' }
const textInput = () => ({ kind: 'text' as const, doc: { title: 'Release', sections: [{ heading: 'Permission', body: 'Customer: [Customer name] gives permission.' }], signers: [{ label: 'Customer' }] } })

beforeEach(() => {
  mockBarred = false
  mockManager = true
  mockCustomDocs = true
  mockBrandOk = true
  mockProfileId = 'lawn'
  mockAddress = '12 Elm St, Springfield'
  mockAdopt.mockClear()
})

describe('createSavedForm: the ONE writer checks permission first', () => {
  it('saves a company-owned form under the company folder', async () => {
    const f = fakeAdmin()
    const r = await createSavedForm(f.admin, { orgId: ORG, me }, textInput())
    expect(r).toEqual({ ok: true, id: 'tpl-1', name: 'Release' })
    expect(f.uploads[0]).toMatch(new RegExp(`^org/${ORG}/signing/uploads/`))
    expect(f.inserts).toHaveLength(1)
    expect(f.inserts[0]).toMatchObject({ table: 'signature_templates', org_id: ORG, created_by: 'u-me', name: 'Release', page_count: 1 })
  })
  it.each([
    ['field role (barred from sales documents)', () => { mockBarred = true }],
    ['not a saved-form manager', () => { mockManager = false }],
    ['company switch off', () => { mockCustomDocs = false }],
  ])('refuses %s, writing nothing', async (_n, setup) => {
    setup()
    const f = fakeAdmin()
    const r = await createSavedForm(f.admin, { orgId: ORG, me }, textInput())
    expect(r).toMatchObject({ ok: false, status: 403 })
    expect(f.uploads).toHaveLength(0)
    expect(f.inserts).toHaveLength(0)
  })
  it('refuses (no neutral letterhead) when the company brand cannot be read', async () => {
    mockBrandOk = false
    const f = fakeAdmin()
    expect(await createSavedForm(f.admin, { orgId: ORG, me }, textInput())).toMatchObject({ ok: false, status: 503 })
    expect(f.uploads).toHaveLength(0)
  })
})

describe('draft_saved_form: prepares only, saves through createSavedForm on approval', () => {
  const ctxWith = (f: ReturnType<typeof fakeAdmin>, over: Partial<ToolContext> = {}): ToolContext => ({ admin: f.admin, profile: { id: 'u-me', org_id: ORG, role: 'manager' } as never, userId: 'u-me', orgId: ORG, clientName: 'Claude', ...over })
  const prepare = (ctx: ToolContext, a: Record<string, unknown>) => draftSavedFormTool.write.prepare(ctx, draftSavedFormTool.schema.parse(a))
  const apply = (ctx: ToolContext, a: Record<string, unknown>) => draftSavedFormTool.write.apply(ctx, draftSavedFormTool.schema.parse(a), 'chg-1')
  const fail = async (p: Promise<unknown>) => { try { await p; return null } catch (e) { return e as ToolError } }

  it('is a write tool that needs writes and approval', () => {
    expect(draftSavedFormTool.readOnly).toBe(false)
    expect(draftSavedFormTool.needsWrites).toBe(true)
    expect(draftSavedFormTool.description).toMatch(/Nothing is saved until the PERSON/)
    expect(draftSavedFormTool.description).toMatch(/Never sends/)
  })
  it('refuses on a connection without writes, before anything', async () => {
    const f = fakeAdmin()
    const e = await fail(draftSavedFormTool.run(ctxWith(f, { writesAllowed: false }), draftSavedFormTool.schema.parse({ title: 'X', starter: 'photo-release' }) as never))
    expect(e?.code).toBe('denied')
    expect(f.uploads.length + f.inserts.length).toBe(0)
  })
  it('prepare from a starter writes nothing and says nothing is sent', async () => {
    const f = fakeAdmin()
    const p = await prepare(ctxWith(f), { title: 'Photo release', starter: 'photo-release' })
    expect(p.lines[0]).toEqual({ label: 'Form name', value: 'Photo release' })
    expect(p.warnings?.join(' ')).toMatch(/Nothing is sent/)
    expect(p.lines.every((l) => /^(Form name|Who signs|Fields|Section \d+)$/.test(l.label))).toBe(true)
    expect(f.uploads.length + f.inserts.length).toBe(0)
  })
  it('apply saves through the same writer (one insert into signature_templates)', async () => {
    const f = fakeAdmin()
    const out = await apply(ctxWith(f), { title: 'My form', sections: [{ heading: 'Terms', body: 'Customer: [Customer name]\nAgreed on [Date].' }], signers: [{ label: 'Customer' }, { label: 'Company', company: true }] })
    expect(out.recordIds).toEqual(['tpl-1'])
    expect(f.inserts).toHaveLength(1)
    expect(f.inserts[0]).toMatchObject({ table: 'signature_templates', org_id: ORG, created_by: 'u-me' })
  })
  it('refuses a person who cannot create saved forms (field role, non-manager), at prepare and at approve', async () => {
    for (const setup of [() => { mockBarred = true }, () => { mockManager = false }]) {
      mockBarred = false
      mockManager = true
      setup()
      const f = fakeAdmin()
      expect((await fail(prepare(ctxWith(f), { title: 'X', starter: 'photo-release' })))?.code).toBe('denied')
      expect((await fail(apply(ctxWith(f), { title: 'X', starter: 'photo-release' })))?.code).toBe('denied')
      expect(f.inserts).toHaveLength(0)
    }
  })
  it('the notice: its legal wording cannot be changed by the AI, and it is refused without a company address', async () => {
    const f = fakeAdmin()
    const p = await prepare(ctxWith(f), { title: 'Notice', starter: 'cancellation-notice', sections: [{ heading: 'x', body: 'You may never cancel.' }] })
    expect(JSON.stringify(p.lines)).not.toContain('You may never cancel')
    expect(JSON.stringify(p.lines)).toContain('THREE BUSINESS DAYS')
    mockAddress = ''
    const e = await fail(prepare(ctxWith(fakeAdmin()), { title: 'Notice', starter: 'cancellation-notice' }))
    expect(e?.code).toBe('bad_input')
    expect(e?.message).toMatch(/address/)
  })
  it('an unknown starter is bad input', async () => {
    expect((await fail(prepare(ctxWith(fakeAdmin()), { title: 'X', starter: 'nope' })))?.code).toBe('bad_input')
  })
})

describe('one save path', () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')
  it('the Forms screen route and the AI tool both call createSavedForm; nothing else inserts saved forms', () => {
    const route = read('app/api/signing/templates/route.ts')
    expect(route).toMatch(/createSavedForm\(/)
    expect(route).not.toMatch(/\.insert\(/)
    expect(read('lib/ai-connector/tools/forms.ts')).toMatch(/createSavedForm\(/)
  })
  it('the attorney line sits under the starter list', () => {
    expect(read('components/signing/StarterForms.tsx')).toContain('Starter wording is a starting point. Have your attorney review contracts before use.')
  })
})
