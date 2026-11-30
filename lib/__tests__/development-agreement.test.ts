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

import { AGREEMENT_NEEDED, agreementKey, agreementLabel, agreementStatusFrom, coveredLabel, lotPipelineIndex } from '@/lib/development-agreements'
import { agreementStatusFor, checkAgreementSend, loadAgreementStatuses } from '@/lib/development-agreements-db'
import { PIPELINE_STAGES, getJobPipelineCurrentIndex, pipelineFor } from '@/lib/job-pipeline'
import { lotStageIndex } from '@/lib/lot-job-info'
import { LOT_PO_MESSAGE, lotPoRefusal, lotPoRefusalFor } from '@/lib/lot-jobs'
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
    expect(agreementLabel(AGREEMENT_NEEDED)).toBe('Agreement needed')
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
    })
    const m = await loadAgreementStatuses(db.client as never, O)
    expect(m.get(agreementKey('c1', 'Oak Ridge'))?.state).toBe('signed')
    expect(m.get(agreementKey('c1', ' pine  hollow'))?.state).toBe('sent') // spacing and case do not matter
    expect(m.get('c1|pine hollow')?.state).toBe('sent')
    expect(m.has('c1|elm')).toBe(false)
    expect((await agreementStatusFor(db.client as never, O, 'c1', 'Elm')).state).toBe('needed')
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
  it('a lot goes Scheduled → Done → Invoiced → Paid (a draft invoice is not billed yet)', () => {
    expect(lotPipelineIndex({ scheduled: true, done: false, invoiced: false, paid: false })).toBe(0)
    expect(lotStageIndex({ status: 'complete', scheduled_date: '2026-11-01', completed_at: null }, [])).toBe(1)
    expect(lotStageIndex({ status: 'complete', scheduled_date: null, completed_at: null }, [{ status: 'draft' }])).toBe(1)
    expect(lotStageIndex({ status: 'complete', scheduled_date: null, completed_at: null }, [{ status: 'sent' }, { status: 'void' }])).toBe(2)
    expect(lotStageIndex({ status: 'collected', scheduled_date: null, completed_at: null }, [{ status: 'paid' }, { status: 'paid' }])).toBe(3)
    expect(lotStageIndex({ status: 'collected', scheduled_date: null, completed_at: null }, [{ status: 'paid' }, { status: 'sent' }])).toBe(2)
  })
  it('roofing keeps its five steps exactly; another industry drops Deposit only when none applies', () => {
    const jobs = [{ status: 'sold' }, { status: 'sold', sale_amount: 1000, deposit: 0 }, { status: 'scheduled', scheduled_date: '2026-11-01', sale_amount: 1000, deposit: 500 }, { status: 'complete', completed_at: 'x' }]
    for (const j of jobs) expect(pipelineFor(j, { roofing: true })).toEqual({ stages: PIPELINE_STAGES, index: getJobPipelineCurrentIndex(j) })
    const other = pipelineFor({ status: 'scheduled', scheduled_date: '2026-11-01' }, { roofing: false })
    expect(other.stages).toEqual(['Sold', 'Scheduled', 'In Progress', 'Complete'])
    expect(other.index).toBe(1)
    expect(pipelineFor({ status: 'sold', sale_amount: 1000, deposit_required_percent: 0.5, deposit: 0 }, { roofing: false }).stages).toBe(PIPELINE_STAGES)
  })
  const lotJob = (over = {}) => ({ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: null, ...over })
  const seed = (job = {}, community: string | null = 'Oak Ridge') => ({ production_jobs: [lotJob(job)], properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community }] })
  it('a lot job with no PO is refused with the plain sentence; with a PO, or not a lot, it is not', async () => {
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
    users: [{ id: U, org_id: O, full_name: 'Dana Ops' }],
    lot_work_lines: [],
    ...extra,
  })
  beforeEach(() => {
    mockCatalog.mockReset().mockResolvedValue(catalog)
    mockCreate.mockReset().mockResolvedValue({ id: 'inv1' })
    mockAddItem.mockClear()
    mockVoid.mockClear()
  })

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
    expect(await updateLotWorkLine(c, O, 'j1', id, { priceCents: 600, reason: 'again' }, false)).toMatchObject({ ok: false, status: 403 })
    expect(await updateLotWorkLine(c, O, 'j1', id, { qty: 3 }, false)).toEqual({ ok: true })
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
    expect(await updateLotWorkLine(c, O, 'j1', 'l1', { qty: 2 }, true)).toMatchObject({ ok: false, status: 409 })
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
