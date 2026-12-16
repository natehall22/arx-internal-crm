/** @jest-environment node */
import fs from 'fs'
import path from 'path'

jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
const mockCatalog = jest.fn()
jest.mock('@/lib/one-off-invoice', () => ({ loadCustomerCatalog: (...a: unknown[]) => mockCatalog(...a) }))
const mockCreate = jest.fn()
const mockAddItem = jest.fn(async (..._a: unknown[]) => ({}))
const mockVoid = jest.fn(async (..._a: unknown[]) => ({}))
jest.mock('@/lib/invoices', () => ({
  createInvoiceForJob: (...a: unknown[]) => mockCreate(...a),
  addInvoiceItem: (...a: unknown[]) => mockAddItem(...a),
  voidInvoice: (...a: unknown[]) => mockVoid(...a),
}))

import { AGREEMENT_NEEDED, agreementKey, agreementLabel, agreementStatusFrom, coveredLabel } from '@/lib/development-agreements'
import { agreementStatusFor, checkAgreementSend, loadAgreementStatuses } from '@/lib/development-agreements-db'
import { PIPELINE_STAGES, getJobPipelineCurrentIndex, pipelineFor } from '@/lib/job-pipeline'
import { evaluateJobCollection } from '@/lib/job-collection'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { LOT_PO_MESSAGE, LOT_PO_UNKNOWN_MESSAGE, assertLotPo, lotPoRefusal, lotPoRefusalFor } from '@/lib/lot-jobs'
import { setDevelopmentPo } from '@/lib/lot-po'
import { checkLotQty, priceChangeRefusal, workToBillCents } from '@/lib/lot-work'
import { addLotWorkLine, invoiceLotWork, loadLotWork, loadWorkToBillByJob, removeLotWorkLine, updateLotWorkLine } from '@/lib/lot-work-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const U = 'user-1'
const NOW = '2026-11-30T12:00:00Z'
const FUTURE = '2027-02-01T00:00:00Z'
const ymd = (iso: string) => iso.slice(0, 10)
const req = (id: string, status: string, over = {}) => ({ id, status, expires_at: FUTURE, completed_at: null, created_at: '2026-11-20T00:00:00Z', org_id: O, ...over })

describe('agreement status per development', () => {
  const now = new Date(NOW)
  it('signed wins, a live pending one is "sent", everything else is "needed"', () => {
    expect(agreementStatusFrom([], ymd, now)).toEqual(AGREEMENT_NEEDED)
    expect(agreementStatusFrom([req('r1', 'pending')], ymd, now).state).toBe('sent')
    expect(agreementStatusFrom([req('r1', 'pending', { expires_at: '2026-11-01T00:00:00Z' })], ymd, now).state).toBe('needed')
    expect(agreementStatusFrom([req('r1', 'voided'), req('r2', 'declined')], ymd, now).state).toBe('needed')
    const s = agreementStatusFrom([req('r1', 'pending'), req('r2', 'completed', { completed_at: '2026-11-30T09:00:00Z' })], ymd, now)
    expect(s).toEqual({ state: 'signed', signedYmd: '2026-11-30', requestId: 'r2' })
  })
  it('says it in plain words', () => {
    expect(agreementLabel({ state: 'signed', signedYmd: '2026-11-30', requestId: 'r' })).toBe('Agreement signed Nov 30')
    expect(agreementLabel({ state: 'sent', signedYmd: null, requestId: 'r' })).toBe('Sent, waiting')
    expect(agreementLabel(AGREEMENT_NEEDED)).toBe('No signed agreement')
    expect(coveredLabel({ state: 'signed', signedYmd: '2026-11-30', requestId: 'r' })).toBe('Covered by development agreement (signed Nov 30)')
    expect(coveredLabel(AGREEMENT_NEEDED)).toBeNull()
  })
  it('reads the status of each builder + development from its signature request, this company only', async () => {
    const db = createFakeDb({
      development_agreements: [
        { id: 'a1', org_id: O, customer_id: 'c1', community_key: 'oak ridge', signature_request_id: 'r1' },
        { id: 'a2', org_id: O, customer_id: 'c1', community_key: 'pine hollow', signature_request_id: 'r2' },
        { id: 'a3', org_id: 'other', customer_id: 'c1', community_key: 'elm', signature_request_id: 'r3' },
      ],
      signature_requests: [req('r1', 'completed', { completed_at: '2026-11-30T09:00:00Z' }), req('r2', 'pending'), req('r3', 'completed', { org_id: 'other', completed_at: '2026-11-30T09:00:00Z' })],
      signature_request_signers: [{ org_id: O, request_id: 'r1', is_company: false, status: 'signed' }, { org_id: 'other', request_id: 'r3', is_company: false, status: 'signed' }],
    })
    const m = await loadAgreementStatuses(db.client as never, O)
    expect(m.get(agreementKey('c1', 'Oak Ridge'))?.state).toBe('signed')
    expect(m.get(agreementKey('c1', ' pine  hollow'))?.state).toBe('sent') // spacing and case do not matter
    expect(m.get('c1|pine hollow')?.state).toBe('sent')
    expect(m.has('c1|elm')).toBe(false)
    expect((await agreementStatusFor(db.client as never, O, 'c1', 'Elm')).state).toBe('needed')
  })
  it('counts as signed only when the builder signed: a company countersigner alone does not cover the development', async () => {
    const db = createFakeDb({
      development_agreements: [{ id: 'a1', org_id: O, customer_id: 'c1', community_key: 'oak ridge', signature_request_id: 'r1' }],
      signature_requests: [req('r1', 'completed', { completed_at: '2026-11-30T09:00:00Z' })],
      signature_request_signers: [{ org_id: O, request_id: 'r1', is_company: true, status: 'signed' }, { org_id: O, request_id: 'r1', is_company: false, status: 'pending' }],
    })
    expect((await agreementStatusFor(db.client as never, O, 'c1', 'Oak Ridge')).state).toBe('needed')
    db.tables.signature_request_signers[1].status = 'signed'
    expect((await agreementStatusFor(db.client as never, O, 'c1', 'Oak Ridge')).state).toBe('signed')
  })
  it('refuses a second agreement while one is signed or waiting, and a development the builder has no lots in', async () => {
    const db = createFakeDb({
      properties: [
        { id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak Ridge', active: true, created_at: '1' },
        { id: 'p2', org_id: O, customer_id: 'c1', community: 'Pine Hollow', active: true, created_at: '2' },
        { id: 'p3', org_id: O, customer_id: 'c1', community: 'Elm', active: true, created_at: '3' },
      ],
      development_agreements: [
        { id: 'a1', org_id: O, customer_id: 'c1', community_key: 'oak ridge', signature_request_id: 'r1' },
        { id: 'a2', org_id: O, customer_id: 'c1', community_key: 'pine hollow', signature_request_id: 'r2' },
      ],
      signature_requests: [req('r1', 'completed', { completed_at: '2026-11-30T09:00:00Z' }), req('r2', 'pending')],
      signature_request_signers: [{ org_id: O, request_id: 'r1', is_company: false, status: 'signed' }],
    })
    const c = db.client as never
    expect(await checkAgreementSend(c, O, 'c1', 'oak ridge')).toMatchObject({ ok: false, status: 409 })
    expect(await checkAgreementSend(c, O, 'c1', 'Pine Hollow')).toMatchObject({ ok: false, status: 409 })
    expect(await checkAgreementSend(c, O, 'c1', 'Nowhere')).toMatchObject({ ok: false, status: 404 })
    expect(await checkAgreementSend(c, O, 'c2', 'Elm')).toMatchObject({ ok: false, status: 404 })
    expect(await checkAgreementSend(c, O, 'c1', 'elm')).toEqual({ ok: true, name: 'Elm' })
  })
})

describe('lot job progress and the PO rule', () => {
  it('roofing keeps its five steps exactly; another industry drops Deposit only when none applies', () => {
    const jobs = [{ status: 'sold' }, { status: 'sold', sale_amount: 1000, deposit: 0 }, { status: 'scheduled', scheduled_date: '2026-11-01', sale_amount: 1000, deposit: 500 }, { status: 'complete', completed_at: 'x' }]
    for (const j of jobs) expect(pipelineFor(j, { roofing: true })).toEqual({ stages: PIPELINE_STAGES, index: getJobPipelineCurrentIndex(j) })
    const other = pipelineFor({ status: 'scheduled', scheduled_date: '2026-11-01' }, { roofing: false })
    expect(other.stages).toEqual(['Sold', 'Scheduled', 'In Progress', 'Complete'])
    expect(other.index).toBe(1)
    expect(pipelineFor({ status: 'sold', sale_amount: 1000, deposit_required_percent: 0.5, deposit: 0 }, { roofing: false }).stages).toBe(PIPELINE_STAGES)
  })
  const lotJob = (over = {}) => ({ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: null, ...over })
  // The builder requires a PO to invoice (customers.lot_po_required): the behaviour below is the setting ON.
  const seed = (job = {}, community: string | null = 'Oak Ridge', poRequired: boolean | null = true) => ({ production_jobs: [lotJob(job)], properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community }], customers: [{ id: 'c1', org_id: O, lot_po_required: poRequired }] })
  it('PO setting OFF (the default, also a missing column): a lot job with no PO is never refused', async () => {
    expect(await lotPoRefusal(createFakeDb(seed({}, 'Oak Ridge', null)).client as never, 'j1', O)).toBeNull()
    expect(await lotPoRefusal(createFakeDb(seed({}, 'Oak Ridge', false)).client as never, 'j1', O)).toBeNull()
    await expect(assertLotPo(createFakeDb(seed({}, 'Oak Ridge', false)).client as never, 'j1')).resolves.toBeUndefined()
    expect(lotPoRefusalFor({ po: null, poRequired: false })).toBeNull()
    expect(lotPoRefusalFor({ po: null, poRequired: true })).toBe(LOT_PO_MESSAGE)
    // Before migration 202612160010 the column is missing: off, never "couldn't check".
    const db = createFakeDb(seed({}, 'Oak Ridge', true))
    const realFrom = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from.bind(db.client)
    ;(db.client as unknown as { from: unknown }).from = (t: string) => (t === 'customers' ? { select: () => { const b: Record<string, unknown> = {}; b.eq = () => b; b.in = () => b; b.then = (res: (v: unknown) => void) => res({ data: null, error: { code: '42703', message: 'column customers.lot_po_required does not exist' } }); return b } } : realFrom(t))
    expect(await lotPoRefusal(db.client as never, 'j1', O)).toBeNull()
  })
  it('PO setting ON: a lot job with no PO is refused with the plain sentence; with a PO, or not a lot, it is not', async () => {
    expect(await lotPoRefusal(createFakeDb(seed()).client as never, 'j1', O)).toBe(LOT_PO_MESSAGE)
    expect(LOT_PO_MESSAGE).toContain('PO #')
    expect(await lotPoRefusal(createFakeDb(seed({ customer_po: 'PO-77' })).client as never, 'j1', O)).toBeNull()
    expect(await lotPoRefusal(createFakeDb(seed({}, null)).client as never, 'j1', O)).toBeNull() // a normal house: unchanged
    expect(await lotPoRefusal(createFakeDb(seed()).client as never, 'j1', 'other-org')).toBeNull() // another company's job is not "a lot" to you
    expect(lotPoRefusalFor(null)).toBeNull()
  })
  it('every invoice door asks the same question (source guard)', () => {
    const inv = fs.readFileSync(path.join(process.cwd(), 'lib/invoices.ts'), 'utf8')
    for (const fn of ['createInvoiceForJob', 'createCustomAmountInvoice', 'createDepositInvoiceV2', 'createFinalInvoice', 'finalizeAndSendInvoice']) {
      const body = inv.slice(inv.indexOf(`export async function ${fn}(`))
      expect(body.slice(0, 1800)).toContain('assertLotPo(')
    }
    expect(fs.readFileSync(path.join(process.cwd(), 'lib/invoice-email.ts'), 'utf8')).toContain('lotPoRefusal(')
    expect(fs.readFileSync(path.join(process.cwd(), 'lib/hourly-billing-db.ts'), 'utf8')).toContain('lotPoRefusal(')
  })
})

describe('lot work lines', () => {
  const catalog = [
    { id: 'i-yard', name: 'Sod install', unit: 'yard', unitPriceCents: 900, taxable: true, options: [] },
    { id: 'i-each', name: 'Silt fence', unit: 'each', unitPriceCents: 5000, taxable: false, options: [] },
    { id: 'i-size', name: 'Mow', unit: 'visit', unitPriceCents: 4000, taxable: false, options: [{ key: 'm', label: 'Medium', priceCents: 6000 }] },
  ]
  const base = (extra: Record<string, unknown[]> = {}) => ({
    production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-1' }, { id: 'j2', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: null }],
    properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak Ridge' }],
    customers: [{ id: 'c1', org_id: O, lot_po_required: true }], // this builder requires a PO to invoice
    users: [{ id: U, org_id: O, full_name: 'Dana Ops' }],
    lot_work_lines: [],
    ...extra,
  })
  beforeEach(() => {
    mockCatalog.mockReset().mockResolvedValue(catalog)
    mockCreate.mockReset().mockResolvedValue({ id: 'inv1' })
    mockAddItem.mockClear()
    mockVoid.mockClear()
    // "today" for a line with no date is the company's day; pin the clock so the test is date-proof
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }).setSystemTime(new Date('2026-11-30T17:00:00Z'))
  })
  afterEach(() => { jest.useRealTimers() })

  it('pure rules: fractions only for acre / yard / hour, two decimals, price change needs money access and a reason', () => {
    expect(checkLotQty(1.5, 'yard')).toEqual({ ok: true, qty: 1.5 })
    expect(checkLotQty(1.5, 'each')).toMatchObject({ ok: false })
    expect(checkLotQty(0, 'yard')).toMatchObject({ ok: false })
    expect(checkLotQty(1.234, 'acre')).toMatchObject({ ok: false })
    expect(priceChangeRefusal({ listCents: 900, priceCents: 900, mayChangePrice: false, reason: null })).toBeNull()
    expect(priceChangeRefusal({ listCents: 900, priceCents: 800, mayChangePrice: false, reason: 'x' })).toContain('billing access')
    expect(priceChangeRefusal({ listCents: 900, priceCents: 800, mayChangePrice: true, reason: ' ' })).toContain('why')
    expect(priceChangeRefusal({ listCents: 900, priceCents: 800, mayChangePrice: true, reason: 'builder agreed' })).toBeNull()
    expect(workToBillCents([{ qty: 2, unitPriceCents: 500, invoiceId: null }, { qty: 1, unitPriceCents: 999, invoiceId: 'i' }, { qty: 1, unitPriceCents: null, invoiceId: null }])).toBe(1000)
  })

  it('ops adds a line priced FROM THE LIST, with date and who added it', async () => {
    const db = createFakeDb(base())
    const r = await addLotWorkLine(db.client as never, O, U, 'j1', { itemId: 'i-yard', optionKey: null, qty: 12.5, lineDate: '2026-11-28', priceCents: null, reason: null }, false)
    expect(r.ok).toBe(true)
    const row = db.tables.lot_work_lines[0]
    expect(row).toMatchObject({ org_id: O, job_id: 'j1', description: 'Sod install', qty: 12.5, unit_price_cents: 900, list_price_cents: 900, line_date: '2026-11-28', added_by: U, taxable: true })
    const today = await addLotWorkLine(db.client as never, O, U, 'j1', { itemId: 'i-each', optionKey: null, qty: 2, lineDate: null, priceCents: null, reason: null }, false)
    expect(today.ok).toBe(true)
    expect(db.tables.lot_work_lines[1].line_date).toBe('2026-11-30')
    const view = await loadLotWork(db.client as never, O, 'j1', true)
    expect(view.ok && view.workToBillCents).toBe(11250 + 10000)
    expect(view.ok && view.lines[0].addedByName).toBe('Dana Ops')
  })
  it('an item with sizes needs one; an item not on this builder\'s list, a whole-unit item with a fraction, and a non-lot job are refused', async () => {
    const db = createFakeDb(base())
    const c = db.client as never
    expect(await addLotWorkLine(c, O, U, 'j1', { itemId: 'i-size', optionKey: null, qty: 1, lineDate: null, priceCents: null, reason: null }, false)).toMatchObject({ ok: false, status: 400 })
    const sized = await addLotWorkLine(c, O, U, 'j1', { itemId: 'i-size', optionKey: 'm', qty: 1, lineDate: null, priceCents: null, reason: null }, false)
    expect(sized.ok).toBe(true)
    expect(db.tables.lot_work_lines[0].unit_price_cents).toBe(6000)
    expect(await addLotWorkLine(c, O, U, 'j1', { itemId: 'not-listed', optionKey: null, qty: 1, lineDate: null, priceCents: null, reason: null }, false)).toMatchObject({ ok: false, status: 404 })
    expect(await addLotWorkLine(c, O, U, 'j1', { itemId: 'i-each', optionKey: null, qty: 1.5, lineDate: null, priceCents: null, reason: null }, false)).toMatchObject({ ok: false, status: 400 })
    expect(await addLotWorkLine(c, 'other-org', U, 'j1', { itemId: 'i-each', optionKey: null, qty: 1, lineDate: null, priceCents: null, reason: null }, false)).toMatchObject({ ok: false, status: 404 })
  })
  it('ops without money access cannot change a price; with it, a reason is required and kept', async () => {
    const db = createFakeDb(base())
    const c = db.client as never
    const denied = await addLotWorkLine(c, O, U, 'j1', { itemId: 'i-yard', optionKey: null, qty: 1, lineDate: null, priceCents: 700, reason: 'cheaper' }, false)
    expect(denied).toMatchObject({ ok: false, status: 403 })
    expect(db.tables.lot_work_lines).toHaveLength(0)
    expect(await addLotWorkLine(c, O, U, 'j1', { itemId: 'i-yard', optionKey: null, qty: 1, lineDate: null, priceCents: 700, reason: null }, true)).toMatchObject({ ok: false, status: 400 })
    const ok = await addLotWorkLine(c, O, U, 'j1', { itemId: 'i-yard', optionKey: null, qty: 1, lineDate: null, priceCents: 700, reason: 'Builder agreed' }, true)
    expect(ok.ok).toBe(true)
    expect(db.tables.lot_work_lines[0]).toMatchObject({ unit_price_cents: 700, list_price_cents: 900, price_reason: 'Builder agreed' })
    // a later edit of the price on an existing line follows the same rule
    const id = db.tables.lot_work_lines[0].id as string
    expect(await updateLotWorkLine(c, O, U, 'j1', id, { priceCents: 600, reason: 'again' }, false)).toMatchObject({ ok: false, status: 403 })
    expect(await updateLotWorkLine(c, O, U, 'j1', id, { qty: 3 }, false)).toEqual({ ok: true })
    expect(db.tables.lot_work_lines[0].qty).toBe(3)
  })
  it('money is hidden from people without money access', async () => {
    const db = createFakeDb(base())
    await addLotWorkLine(db.client as never, O, U, 'j1', { itemId: 'i-yard', optionKey: null, qty: 1, lineDate: null, priceCents: null, reason: null }, false)
    const view = await loadLotWork(db.client as never, O, 'j1', false)
    expect(view.ok && view.workToBillCents).toBeNull()
    expect(view.ok && view.lines[0]).toMatchObject({ unitPriceCents: null, totalCents: null, listPriceCents: null })
  })

  it('invoiced lines are locked: no edit, no remove', async () => {
    const db = createFakeDb(base({ lot_work_lines: [{ id: 'l1', org_id: O, job_id: 'j1', description: 'x', unit: 'each', qty: 1, unit_price_cents: 100, list_price_cents: 100, taxable: false, line_date: '2026-11-01', invoice_id: 'inv-old', removed_at: null }] }))
    const c = db.client as never
    expect(await updateLotWorkLine(c, O, U, 'j1', 'l1', { qty: 2 }, true)).toMatchObject({ ok: false, status: 409 })
    expect(await removeLotWorkLine(c, O, 'j1', 'l1')).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.lot_work_lines[0]).toMatchObject({ qty: 1, removed_at: null })
    const view = await loadLotWork(c, O, 'j1', true)
    expect(view.ok && view.lines[0].locked).toBe(true)
    expect(view.ok && view.workToBillCents).toBe(0)
  })

  const line = (id: string, over = {}) => ({ id, org_id: O, job_id: 'j1', description: `Work ${id}`, unit: 'yard', qty: 2, unit_price_cents: 1000, list_price_cents: 1000, taxable: id === 'l1', line_date: '2026-11-0' + id.slice(1), invoice_id: null, removed_at: null, created_at: id, ...over })
  it('invoicing a lot bills ONLY its un-invoiced, un-removed lines, and links them to the invoice', async () => {
    const db = createFakeDb(base({ lot_work_lines: [line('l1'), line('l2', { invoice_id: 'inv-old' }), line('l3'), line('l4', { removed_at: '2026-11-02' })] }))
    mockCreate.mockResolvedValue({ id: 'inv1' })
    const r = await invoiceLotWork(db.client as never, O, U, 'j1')
    expect(r.ok).toBe(true)
    expect(mockCreate).toHaveBeenCalledWith(expect.anything(), 'j1', U, false)
    expect(mockAddItem.mock.calls.map((c) => (c[2] as { description: string }).description)).toEqual(['Work l1', 'Work l3'])
    expect(mockAddItem.mock.calls[0][2]).toMatchObject({ qty: 2, unit_price_cents: 1000, taxable: true })
    const by = Object.fromEntries(db.tables.lot_work_lines.map((l) => [l.id, l.invoice_id]))
    expect(by).toEqual({ l1: 'inv1', l2: 'inv-old', l3: 'inv1', l4: null })
    // a second tap finds nothing left
    expect(await invoiceLotWork(db.client as never, O, U, 'j1')).toMatchObject({ ok: false, status: 409 })
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })
  it('a lot without the builder\'s PO # cannot be invoiced, and nothing is made', async () => {
    const db = createFakeDb(base({ lot_work_lines: [line('l1', { job_id: 'j2' })] }))
    const r = await invoiceLotWork(db.client as never, O, U, 'j2')
    expect(r).toEqual({ ok: false, status: 409, error: LOT_PO_MESSAGE })
    expect(mockCreate).not.toHaveBeenCalled()
    expect(db.tables.lot_work_lines[0].invoice_id).toBeNull()
  })
  it('two people billing at once: the loser voids its empty draft and nothing is billed twice', async () => {
    const db = createFakeDb(base({ lot_work_lines: [line('l1'), line('l3')] }))
    // the other person claims l3 between our read and our claim
    mockCreate.mockImplementation(async () => {
      db.tables.lot_work_lines.find((l) => l.id === 'l3')!.invoice_id = 'inv-other'
      return { id: 'inv1' }
    })
    const r = await invoiceLotWork(db.client as never, O, U, 'j1')
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(mockVoid).toHaveBeenCalledWith(expect.anything(), 'inv1', expect.any(String))
    expect(mockAddItem).not.toHaveBeenCalled()
  })
  it('un-invoiced work per job feeds the board', async () => {
    const db = createFakeDb(base({ lot_work_lines: [line('l1'), line('l2', { invoice_id: 'x' }), line('l3', { job_id: 'j2' })] }))
    const m = await loadWorkToBillByJob(db.client as never, O, ['j1', 'j2'])
    expect(m.get('j1')).toBe(2000)
    expect(m.get('j2')).toBe(2000)
  })
})

describe('review round: invoice built from the claim, price audit, one paid rule, PO fails closed', () => {
  const base = (extra: Record<string, unknown[]> = {}) => ({
    production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-1' }],
    properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak Ridge' }],
    customers: [{ id: 'c1', org_id: O, lot_po_required: true }], // this builder requires a PO to invoice
    users: [{ id: U, org_id: O, full_name: 'Dana Ops' }],
    lot_work_lines: [],
    ...extra,
  })
  beforeEach(() => { mockCreate.mockReset().mockResolvedValue({ id: 'inv1' }); mockAddItem.mockClear(); mockVoid.mockClear() })
  const line = (id: string, over = {}) => ({ id, org_id: O, job_id: 'j1', description: `Work ${id}`, unit: 'yard', qty: 2, unit_price_cents: 1000, list_price_cents: 1000, taxable: false, line_date: '2026-11-01', invoice_id: null, removed_at: null, created_at: id, ...over })

  it('the invoice items come from the rows the claim returned, not the earlier read', async () => {
    const db = createFakeDb(base({ lot_work_lines: [line('l1')] }))
    // between our read and our claim the line is edited (qty 2 -> 5): the invoice must bill what we really own now
    mockCreate.mockImplementation(async () => {
      db.tables.lot_work_lines[0].qty = 5
      return { id: 'inv1' }
    })
    mockAddItem.mockClear()
    const r = await invoiceLotWork(db.client as never, O, U, 'j1')
    expect(r.ok).toBe(true)
    expect(mockAddItem.mock.calls[0][2]).toMatchObject({ qty: 5, lot_work_line_id: 'l1' })
  })

  it('a price change to the same price writes nothing; a real one is audited with its reason', async () => {
    const db = createFakeDb(base({ lot_work_lines: [line('l1')], production_job_changes: [] }))
    const c = db.client as never
    const before = JSON.stringify(db.tables.lot_work_lines)
    expect(await updateLotWorkLine(c, O, U, 'j1', 'l1', { priceCents: 1000, reason: 'same' }, true)).toEqual({ ok: true })
    expect(JSON.stringify(db.tables.lot_work_lines)).toBe(before)
    expect(db.tables.production_job_changes).toHaveLength(0)
    expect(await updateLotWorkLine(c, O, U, 'j1', 'l1', { priceCents: 800, reason: 'Builder agreed' }, true)).toEqual({ ok: true })
    expect(db.tables.lot_work_lines[0]).toMatchObject({ unit_price_cents: 800, price_reason: 'Builder agreed' })
    expect(db.tables.production_job_changes).toHaveLength(1)
    expect(JSON.stringify(db.tables.production_job_changes[0])).toContain('Builder agreed')
  })

  describe('one paid rule for a lot job', () => {
    const facts = async (lines: Array<Record<string, unknown>>, invoices: Array<Record<string, unknown>>, sale: number | null = null) => {
      const db = createFakeDb({
        production_jobs: [{ id: 'j1', org_id: O, billing_mode: 'fixed', property_id: 'p1', sale_amount: sale }],
        properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge' }],
        job_invoices: invoices.map((i) => ({ job_id: 'j1', tax_cents: 0, ...i })),
        lot_work_lines: lines,
      })
      const f = (await loadJobInvoiceFacts(db.client as never, ['j1'])).get('j1')
      return evaluateJobCollection({ saleAmount: sale, collectedCents: 0, ...collectionInvoiceFields(f) })
    }
    const paid = async (lines: Array<Record<string, unknown>>, invoices: Array<Record<string, unknown>>, collectedCents: number) => {
      const db = createFakeDb({
        production_jobs: [{ id: 'j1', org_id: O, billing_mode: 'fixed', property_id: 'p1', sale_amount: null }],
        properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge' }],
        job_invoices: invoices.map((i) => ({ job_id: 'j1', tax_cents: 0, ...i })),
        lot_work_lines: lines,
      })
      const f = (await loadJobInvoiceFacts(db.client as never, ['j1'])).get('j1')
      return evaluateJobCollection({ saleAmount: null, collectedCents, ...collectionInvoiceFields(f) })
    }
    it('un-invoiced lot work or a draft invoice = still being billed, never paid', async () => {
      expect((await facts([line('l1')], [])).paidInFull).toBe(false)
      const r = await paid([line('l1', { invoice_id: 'i1' }), line('l2')], [{ id: 'i1', status: 'sent', total_cents: 2000 }], 2000)
      expect(r).toMatchObject({ paidInFull: false, waitingOnBilling: true })
      const d = await paid([line('l1', { invoice_id: 'i1' })], [{ id: 'i1', status: 'sent', total_cents: 2000 }, { id: 'i2', status: 'draft', total_cents: 500 }], 2000)
      expect(d.paidInFull).toBe(false)
    })
    it('all work on issued invoices and the money in = paid; part paid is not', async () => {
      const lines = [line('l1', { invoice_id: 'i1' })]
      const inv = [{ id: 'i1', status: 'sent', total_cents: 2000 }]
      expect((await paid(lines, inv, 2000)).paidInFull).toBe(true)
      expect((await paid(lines, inv, 1000)).paidInFull).toBe(false)
    })
    it('a development job sold at a contract price with no lot work keeps the sale-amount rule (master-invoice flow)', async () => {
      const r = await facts([], [], 1500)
      expect(r.timeAndMaterials).toBe(false)
    })
    const priced = async (lines: Array<Record<string, unknown>>, invoices: Array<Record<string, unknown>>, collectedCents: number) => {
      const db = createFakeDb({
        production_jobs: [{ id: 'j1', org_id: O, billing_mode: 'fixed', property_id: 'p1', sale_amount: 9000 }],
        properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge' }],
        job_invoices: invoices.map((i) => ({ job_id: 'j1', tax_cents: 0, ...i })),
        lot_work_lines: lines,
      })
      const f = (await loadJobInvoiceFacts(db.client as never, ['j1'])).get('j1')
      return evaluateJobCollection({ saleAmount: 9000, collectedCents, ...collectionInvoiceFields(f) })
    }
    it('a PRICED job with a lot extra: the contract AND the extra must be paid; extra work not yet billed holds it open', async () => {
      const contractOnly = 900000
      const lines = [line('l1', { invoice_id: 'i1' })]
      const inv = [{ id: 'i1', status: 'sent', total_cents: 30000 }]
      // contract paid, extra invoiced but unpaid: NOT paid in full (this was released early before)
      expect((await priced(lines, inv, contractOnly)).paidInFull).toBe(false)
      expect((await priced(lines, inv, contractOnly)).requiredCents).toBe(930000)
      // the profit tracker / reports read the extras before tax from their OWN field (taxCents also carries them for what is owed)
      const dbF = createFakeDb({ production_jobs: [{ id: 'j1', org_id: O, billing_mode: 'fixed', property_id: 'p1', sale_amount: 9000 }], properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge' }], job_invoices: [{ id: 'i1', job_id: 'j1', status: 'sent', total_cents: 32000, tax_cents: 2000 }], lot_work_lines: lines })
      const facts = (await loadJobInvoiceFacts(dbF.client as never, ['j1'])).get('j1')
      expect(facts?.lotExtrasPreTaxCents).toBe(30000)
      expect(facts?.taxCents).toBe(32000)
      expect((await priced(lines, inv, 930000)).paidInFull).toBe(true)
      // the extra paid but the contract not: not paid
      expect((await priced(lines, inv, 30000)).paidInFull).toBe(false)
      // un-invoiced lot work or a draft lot invoice: still being billed even when everything so far is paid
      expect((await priced([line('l1', { invoice_id: 'i1' }), line('l2')], inv, 930000)).paidInFull).toBe(false)
      expect((await priced(lines, [{ id: 'i1', status: 'draft', total_cents: 30000 }], 900000)).waitingOnBilling).toBe(true)
    })
    it('a priced job with no lot work is the old rule, and a missing property_id column only drops the lot part', async () => {
      expect((await priced([], [], 900000)).paidInFull).toBe(true)
      const stub = (calls: string[]) => ({
        from: (t: string) => {
          const q: Record<string, unknown> = {}
          let cols = ''
          for (const m of ['eq', 'in', 'is']) q[m] = () => q
          q.select = (c: string) => { cols = c; return q }
          q.then = (res: (v: unknown) => void) => {
            calls.push(`${t}:${cols}`)
            if (t === 'production_jobs' && cols.includes('property_id')) return res({ data: null, error: { code: '42703', message: 'column production_jobs.property_id does not exist' } })
            if (t === 'production_jobs') return res({ data: [{ id: 'h1', billing_mode: 'time_materials', sale_amount: null }], error: null })
            return res({ data: [], error: null })
          }
          return q
        },
      })
      const calls: string[] = []
      const f = (await loadJobInvoiceFacts(stub(calls) as never, ['h1'])).get('h1')
      expect(f?.timeAndMaterials).toBe(true) // hourly marking survives
    })
  })

  describe('the PO rule fails closed', () => {
    const broken = (code = '500', message = 'boom') => ({
      from: () => {
        const q: Record<string, unknown> = {}
        for (const m of ['select', 'eq', 'in', 'is']) q[m] = () => q
        q.maybeSingle = async () => ({ data: null, error: { code, message } })
        return q
      },
    })
    it('a read error refuses with "couldn\'t check", it never lets a lot through', async () => {
      expect(await lotPoRefusal(broken() as never, 'j1', O)).toBe(LOT_PO_UNKNOWN_MESSAGE)
      await expect(assertLotPo(broken() as never, 'j1')).rejects.toThrow(LOT_PO_UNKNOWN_MESSAGE)
    })
    it('the builder\'s PO setting cannot be read (not a missing column): refuse with "couldn\'t check"; other readers still get the lot', async () => {
      const db = createFakeDb({ production_jobs: [{ id: 'l', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: null }], properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak' }] })
      const realFrom = (db.client as unknown as { from: (t: string) => Record<string, unknown> }).from.bind(db.client)
      ;(db.client as unknown as { from: unknown }).from = (t: string) => (t === 'customers' ? { select: () => { const b: Record<string, unknown> = {}; b.eq = () => b; b.in = () => b; b.then = (res: (v: unknown) => void) => res({ data: null, error: { code: '500', message: 'boom' } }); return b } } : realFrom(t))
      expect(await lotPoRefusal(db.client as never, 'l', O)).toBe(LOT_PO_UNKNOWN_MESSAGE)
      const { loadLotContext } = await import('@/lib/lot-jobs')
      expect(await loadLotContext(db.client as never, 'l', O)).toMatchObject({ propertyId: 'p1', poRequired: true })
    })
    it('a job that is simply not a lot is allowed, and a lot with a PO is allowed', async () => {
      const db = createFakeDb({ production_jobs: [{ id: 'n', org_id: O, customer_id: 'c1', property_id: null, customer_po: null }] })
      expect(await lotPoRefusal(db.client as never, 'n', O)).toBeNull()
      const lot = createFakeDb({ production_jobs: [{ id: 'l', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-1' }], properties: [{ id: 'p1', org_id: O, community: 'Oak' }] })
      expect(await lotPoRefusal(lot.client as never, 'l', O)).toBeNull()
    })
  })
})

describe('bulk PO for a development', () => {
  it('fills only lots with no PO, only this builder\'s jobs in this development', async () => {
    const db = createFakeDb({
      production_jobs: [
        { id: 'a', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: null, cancelled_at: null },
        { id: 'b', org_id: O, customer_id: 'c1', property_id: 'p2', customer_po: 'KEEP', cancelled_at: null },
        { id: 'c', org_id: O, customer_id: 'c1', property_id: 'p3', customer_po: null, cancelled_at: null },
        { id: 'd', org_id: O, customer_id: 'c2', property_id: 'p1', customer_po: null, cancelled_at: null },
        { id: 'e', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: null, cancelled_at: '2026-11-01' },
      ],
      properties: [{ id: 'p1', org_id: O, community: 'Oak Ridge' }, { id: 'p2', org_id: O, community: 'Oak Ridge' }, { id: 'p3', org_id: O, community: 'Pine Hollow' }],
      job_invoices: [],
      production_job_changes: [],
    })
    const r = await setDevelopmentPo(db.client as never, O, U, { customerId: 'c1', development: 'oak ridge', po: ' PO-9 ', jobIds: ['a', 'b', 'c', 'd', 'e'] })
    expect(r).toEqual({ ok: true, updated: 1, skipped: 4 })
    expect(Object.fromEntries(db.tables.production_jobs.map((j) => [j.id, j.customer_po]))).toEqual({ a: 'PO-9', b: 'KEEP', c: null, d: null, e: null })
    expect(await setDevelopmentPo(db.client as never, O, U, { customerId: 'c1', development: 'x', po: '', jobIds: ['a'] })).toMatchObject({ ok: false, status: 400 })
  })
})

describe('roofing is unchanged', () => {
  it('the job page keeps the raw type tag, the payment stripe and the five steps for the original company', () => {
    const client = fs.readFileSync(path.join(process.cwd(), 'app/ops/jobs/[id]/JobDetailClient.tsx'), 'utf8')
    expect(client).toContain("(isRoofingProfile && !lotJob) || normalizeJobPaymentMethod(paymentMethod)")
    expect(client).toContain('jobTypeLabel ?? job.job_type')
    const view = fs.readFileSync(path.join(process.cwd(), 'app/ops/jobs/[id]/JobView.tsx'), 'utf8')
    expect(view).toContain("orgProfile.id === 'roofing' ? undefined")
    expect(view).toContain('orgProfile.features.projectTools && propertyId')
  })
})
