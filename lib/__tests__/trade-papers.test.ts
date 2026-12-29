/** @jest-environment node */
/**
 * Trade partner papers: the rules, the writers (permission, company, history, retry), the switch and the "not ready" fallback, and
 * the owner's block inside the one staff scheduling door.
 */
const TODAY = '2026-12-28'
jest.mock('@/lib/project-tools/org-today', () => ({ orgTodayYmd: async () => TODAY }))
jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)
const mockWriter = jest.fn(async (..._a: unknown[]) => null as unknown)
jest.mock('@/lib/job-trade-calendar', () => ({ loadTradeWithJob: (...a: unknown[]) => mockWriter(...a), syncTradeCalendar: jest.fn() }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canEditJobs: true, canMakeLotJobs: true }) }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), recordHiddenFrom: async () => false }))

import { assignInstallTradeAsStaff } from '@/lib/install-schedule-assign'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { clearFakeHeads, FAKE_HEADS } from '@/lib/test-helpers/storage-head-fake'
import { lastWorkDay, papersNote, papersSummary, paperState, paperWords, type PaperFacts } from '@/lib/trade-papers'
import { finishPaperUpload, loadPapersView, papersRefusal, paperUrl, removePaper, savePapers, setPapersBlock, startPaperUpload, withCrewPapers, type PapersActor } from '@/lib/trade-papers-db'
import { linkVendorToTradePartner } from '@/lib/vendor-link-db'
import { createWorkOrder } from '@/lib/work-orders-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ORG, OTHER, SUB, OURS, THEIRS, VENDOR, USER] = [1, 2, 3, 4, 5, 6, 7].map(id)
const office: PapersActor = { id: USER, org_id: ORG, role: 'operations', active: true }
const facts = (over: Partial<PaperFacts> = {}): PaperFacts => ({ insurance_expiry: '2027-08-01', workers_comp_expiry: '2027-08-01', license_number: null, license_expiry: null, w9_on_file: true, ...over })

type Err = { code: string; message: string }
function world(opts: { settings?: Record<string, unknown>; failOn?: { table: string; error: Err }; sub?: Record<string, unknown> } = {}) {
  const row = (over: Record<string, unknown>) => ({ org_id: ORG, active: true, tracks_time: false, license_number: null, license_expiry: null, insurance_expiry: null, workers_comp_expiry: null, w9_on_file: false, ...over })
  const db = createFakeDb({
    orgs: [{ id: ORG, settings: opts.settings ?? {}, plan_entitlements: null, timezone: 'America/New_York' }],
    users: [{ id: USER, org_id: ORG, full_name: 'Pat Office' }],
    sub_contractors: [row({ id: SUB, company_name: 'Peak Framing', ...opts.sub }), row({ id: OURS, company_name: 'Our Crew', tracks_time: true, insurance_expiry: '2020-01-01' }), row({ id: THEIRS, org_id: OTHER, company_name: 'Other Co', insurance_expiry: '2020-01-01' })],
    sub_contractor_papers: [], ai_audit_log: [], supplier_audit_log: [], work_orders: [], work_order_status_history: [],
    vendors: [{ id: VENDOR, org_id: ORG, name: 'Peak Framing LLC', sub_contractor_id: null, deleted_at: null }],
  }, { idFactory: (() => { let n = 100; return () => id(n++) })() })
  const files: Record<string, { size: number }> = {}
  const removed: string[] = []
  const client = db.client as unknown as Record<string, unknown> & { from: (t: string) => unknown }
  const from = client.from.bind(client)
  if (opts.failOn) {
    const { table, error } = opts.failOn
    client.from = (t: string) => {
      if (t !== table) return from(t)
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'update', 'insert']) chain[m] = () => chain
      chain.maybeSingle = async () => ({ data: null, error })
      chain.then = (r: (v: unknown) => void) => r({ data: null, error })
      return chain
    }
  }
  client.storage = {
    from: () => ({
      createSignedUploadUrl: async (path: string) => ({ data: { token: 'tok', path }, error: null }),
      createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://files.test/${path}` }, error: null }),
      list: async (folder: string, o?: { search?: string }) => ({ data: Object.keys(files).filter((p) => p.startsWith(`${folder}/`)).map((p) => ({ name: p.slice(folder.length + 1), metadata: { size: files[p].size } })).filter((f) => !o?.search || f.name.startsWith(o.search)), error: null }),
      remove: async (paths: string[]) => (removed.push(...paths), { data: null, error: null }),
    }),
  }
  const sub = () => db.tables.sub_contractors.find((r) => r.id === SUB) as Record<string, unknown>
  return { db, admin: client as never, files, removed, sub }
}
const PDF = new TextEncoder().encode('%PDF-1.7 hello')
const HTML = new TextEncoder().encode('<html><script>')
const ON = { settings: {} } // no profile stored = the original roofing company: on
const OFF = { settings: { profile: { id: 'lawn_landscape', version: 14 } } }
const NOT_READY: Err = { code: '42703', message: 'column sub_contractors.workers_comp_expiry does not exist' }

beforeEach(() => { clearFakeHeads(); mockWriter.mockReset(); mockWriter.mockResolvedValue(null); jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

describe('the rules', () => {
  it('a date is the last good day: good on it, ended the day after; 30 days out is "soon", 31 is fine; blank is not on file', () => {
    expect([paperState('2026-12-28', TODAY), paperState('2026-12-27', TODAY), paperState('2027-01-27', TODAY), paperState('2027-01-28', TODAY), paperState(null, TODAY)]).toEqual(['soon', 'expired', 'soon', 'ok', 'missing'])
    expect(paperWords('2026-12-01', TODAY)).toBe('Ended Dec 1, 2026')
  })
  it('30 days counts calendar days across both clock changes', () => {
    expect([paperState('2027-03-31', '2027-03-01'), paperState('2027-04-01', '2027-03-01')]).toEqual(['soon', 'ok'])
    expect([paperState('2027-11-20', '2027-10-21'), paperState('2027-11-21', '2027-10-21')]).toEqual(['soon', 'ok'])
  })
  it('the pill says the worst thing first; our own crew has none; a blank license is not asked for', () => {
    expect(papersSummary(facts({ insurance_expiry: '2026-12-01', workers_comp_expiry: '2027-01-02' }), TODAY)).toEqual({ state: 'expired', text: 'Insurance ended' })
    expect(papersSummary(facts({ insurance_expiry: '2026-12-01', workers_comp_expiry: '2026-12-02' }), TODAY)?.text).toBe('2 papers ended')
    expect(papersSummary(facts({ workers_comp_expiry: '2026-12-29' }), TODAY)).toEqual({ state: 'soon', text: 'Workers’ comp ends tomorrow' })
    expect(papersSummary(facts(), TODAY)).toEqual({ state: 'ok', text: 'All good' })
    expect(papersSummary(facts({ w9_on_file: false }), TODAY)).toEqual({ state: 'missing', text: 'No W-9' })
    expect(papersSummary(facts({ insurance_expiry: null, w9_on_file: false }), TODAY)?.text).toBe('2 not on file')
    expect(papersSummary(facts({ insurance_expiry: null, workers_comp_expiry: null, w9_on_file: false }), TODAY)?.text).toBe('None on file')
    expect(papersSummary(facts({ ours: true, insurance_expiry: '2020-01-01' }), TODAY)).toBeNull()
  })
  it('scheduling is judged on the crew’s last day; blank never warns; a failed read says so', () => {
    expect(lastWorkDay('2027-01-04', 1.5)).toBe('2027-01-05')
    const p = facts({ insurance_expiry: '2027-01-04' })
    expect(papersNote('Peak', p, lastWorkDay('2027-01-04', 1))).toBeNull()
    expect(papersNote('Peak', p, lastWorkDay('2027-01-04', 2))).toBe('Peak’s insurance is only good to Jan 4, 2027')
    expect(papersNote('Peak', facts({ insurance_expiry: null, workers_comp_expiry: null }), TODAY)).toBeNull()
    expect(papersNote('Peak', { ...p, ours: true }, '2030-01-01')).toBeNull()
    expect(papersNote('Peak', 'unread', TODAY)).toBe('Couldn’t check Peak’s papers')
  })
})

describe('off, not ready, and unreadable', () => {
  it('switched off (lawn): no papers anywhere and the schedule rows are the very same objects', async () => {
    const w = world(OFF)
    const subs = [{ id: SUB, company_name: 'Peak' }]
    expect(await loadPapersView(w.admin, office)).toEqual({ ok: true, view: { on: false } })
    expect(await withCrewPapers(w.admin, ORG, subs)).toBe(subs)
    expect(await savePapers(w.admin, office, SUB, { insurance_expiry: '2027-01-01' })).toMatchObject({ ok: false, status: 403 })
    expect(w.db.writes).toEqual([])
  })
  it('before the database update: hidden, scheduling untouched, even with the block saved on', async () => {
    const w = world({ settings: { tradePapers: { blockExpired: true } }, failOn: { table: 'sub_contractors', error: NOT_READY } })
    const subs = [{ id: SUB }]
    expect(await loadPapersView(w.admin, office)).toEqual({ ok: true, view: { on: false } })
    expect(await withCrewPapers(w.admin, ORG, subs)).toBe(subs)
  })
  it('any other read error is shown: 503 on the screen, "couldn’t check" on the schedule, and the block does not guess', async () => {
    const w = world({ settings: { tradePapers: { blockExpired: true } }, failOn: { table: 'sub_contractors', error: { code: '57014', message: 'timeout' } } })
    expect(await loadPapersView(w.admin, office)).toMatchObject({ ok: false, status: 503 })
    expect(await withCrewPapers(w.admin, ORG, [{ id: SUB }])).toEqual([{ id: SUB, papers: 'unread' }])
    expect(await papersRefusal(w.admin, ORG, SUB, async () => TODAY)).toMatchObject({ status: 503 })
  })
})

describe('saving', () => {
  it('writes only what changed, once, with a history row; a second identical save writes nothing', async () => {
    const w = world(ON)
    expect(await savePapers(w.admin, office, SUB, { insurance_expiry: '2027-03-01', license_number: '  L 12  ', w9_on_file: false })).toEqual({ ok: true, changed: true })
    expect(w.sub()).toMatchObject({ insurance_expiry: '2027-03-01', license_number: 'L 12', workers_comp_expiry: null })
    expect(w.db.tables.ai_audit_log).toEqual([expect.objectContaining({ tool: 'trade_papers.save', user_id: USER, org_id: ORG, detail: 'Insurance to: blank → 2027-03-01; License number: blank → L 12' })])
    const n = w.db.writes.length
    expect(await savePapers(w.admin, office, SUB, { insurance_expiry: '2027-03-01' })).toEqual({ ok: true, changed: false })
    expect(w.db.writes).toHaveLength(n)
  })
  it('refuses a made-up date, a field role, and another company’s crew', async () => {
    const w = world(ON)
    expect(await savePapers(w.admin, office, SUB, { insurance_expiry: '2027-02-30' })).toMatchObject({ status: 400 })
    expect(await savePapers(w.admin, { ...office, role: 'canvasser' }, SUB, { insurance_expiry: '2027-02-01' })).toMatchObject({ status: 403 })
    expect(await loadPapersView(w.admin, { ...office, role: 'closer' })).toMatchObject({ status: 403 })
    expect(await savePapers(w.admin, office, THEIRS, { insurance_expiry: '2027-02-01' })).toMatchObject({ status: 404 })
    expect(w.db.writes).toEqual([])
  })
})

describe('files', () => {
  async function put(w: ReturnType<typeof world>, kind: string, bytes: Uint8Array, name = 'cert.pdf') {
    const slot = await startPaperUpload(w.admin, office, SUB, { kind, filename: name, size: 10 })
    if (!slot.ok) throw new Error(slot.error)
    expect(slot.storagePath.startsWith(`${ORG}/trade-partners/${SUB}/papers/`)).toBe(true)
    w.files[slot.storagePath] = { size: 10 }
    FAKE_HEADS[slot.storagePath] = bytes
    return { slot, finish: () => finishPaperUpload(w.admin, office, SUB, { kind, paperId: slot.paperId }) }
  }
  it('a finished upload is recorded once however often finish is sent; a W-9 checks "on file"', async () => {
    const w = world(ON)
    const up = await put(w, 'w9', PDF, 'W-9.pdf')
    expect(w.db.tables.sub_contractor_papers).toHaveLength(0) // nothing is recorded before the file is there
    expect([await up.finish(), await up.finish()]).toEqual([{ ok: true }, { ok: true }])
    expect(w.db.tables.sub_contractor_papers).toEqual([expect.objectContaining({ id: up.slot.paperId, org_id: ORG, sub_contractor_id: SUB, kind: 'w9', filename: 'W-9.pdf', uploaded_by: USER })])
    expect(w.sub().w9_on_file).toBe(true)
  })
  it('a web page named .pdf is refused and removed from storage', async () => {
    const w = world(ON)
    const up = await put(w, 'insurance', HTML)
    expect(await up.finish()).toMatchObject({ ok: false, status: 400 })
    expect(w.removed).toEqual([up.slot.storagePath])
    expect(w.db.tables.sub_contractor_papers).toHaveLength(0)
  })
  it('a W-9 opens for owners, admins and operations only; others see it is there', async () => {
    const w = world(ON)
    const up = await put(w, 'w9', PDF)
    await up.finish()
    w.db.tables.sub_contractor_papers[0].removed_at = null
    const manager = { ...office, role: 'sales_manager' }
    expect(await paperUrl(w.admin, manager, SUB, up.slot.paperId)).toMatchObject({ status: 403 })
    expect(await paperUrl(w.admin, office, SUB, up.slot.paperId)).toEqual({ ok: true, url: `https://files.test/${up.slot.storagePath}` })
    const view = await loadPapersView(w.admin, manager)
    expect(view.ok && view.view.on && view.view.rows.find((r) => r.id === SUB)?.files).toEqual([expect.objectContaining({ kind: 'w9', canOpen: false, by: 'Pat Office' })])
    expect(JSON.stringify(view)).not.toContain('storage_path')
  })
  it('taking the last W-9 off clears the check, keeps the row, and a second tap does nothing', async () => {
    const w = world(ON)
    const up = await put(w, 'w9', PDF)
    await up.finish()
    w.db.tables.sub_contractor_papers[0].removed_at = null
    expect(await removePaper(w.admin, office, SUB, up.slot.paperId)).toEqual({ ok: true })
    expect(w.sub().w9_on_file).toBe(false)
    expect(w.db.tables.sub_contractor_papers[0]).toMatchObject({ removed_by: USER })
    const n = w.db.writes.length
    await removePaper(w.admin, office, SUB, up.slot.paperId)
    expect(w.db.writes.slice(n).flatMap((x) => x.rows)).toEqual([])
    expect(await up.finish()).toEqual({ ok: true }) // a late retry does not bring it back
    expect(w.sub().w9_on_file).toBe(false)
  })
})

describe('the owner’s block', () => {
  const actor = { userId: USER, profile: { ...office } }
  const trade = { id: 'wo1', assigned_sub_id: null as string | null, scheduled_date: null as string | null, install_days: 1 }
  const assign = (w: ReturnType<typeof world>, over: Record<string, unknown> = {}) => assignInstallTradeAsStaff(w.admin, actor, { workOrderId: 'wo1', subId: SUB, scheduledDate: '2027-01-05', ...over })
  const expired = { sub: { insurance_expiry: '2027-01-04' } }

  it('only an owner sets it', async () => {
    const w = world(ON)
    expect(await setPapersBlock(w.admin, office, true)).toMatchObject({ status: 403 })
    expect(await setPapersBlock(w.admin, { ...office, role: 'owner' }, 'yes')).toMatchObject({ status: 400 })
  })
  it('off (the default): the booking reaches the writer', async () => {
    const w = world({ ...ON, ...expired })
    expect((await assign(w)).status).toBe(404) // the stubbed writer's own answer: it was reached
    expect(mockWriter).toHaveBeenCalledTimes(1)
  })
  it('on: refused with the reason, and nothing is written', async () => {
    const w = world({ settings: { tradePapers: { blockExpired: true } }, ...expired })
    mockWriter.mockResolvedValue({ trade, job: { id: 'j' } })
    const r = await assign(w)
    expect(r).toMatchObject({ status: 409, body: { code: 'papers_out_of_date' } })
    expect(String(r.body.error)).toContain('Peak Framing’s insurance is only good to Jan 4, 2027')
    expect(w.db.writes).toEqual([])
  })
  it('on: a day inside the dates, no crew, and work already there on the same day are never refused', async () => {
    const w = world({ settings: { tradePapers: { blockExpired: true } }, ...expired })
    expect(await papersRefusal(w.admin, ORG, SUB, async () => '2027-01-04')).toBeNull()
    expect(await papersRefusal(w.admin, ORG, OURS, async () => '2027-01-04')).toBeNull()
    expect(await papersRefusal(w.admin, ORG, THEIRS, async () => '2027-01-04')).toBeNull()
    mockWriter.mockResolvedValueOnce({ trade: { ...trade, assigned_sub_id: SUB, scheduled_date: '2027-01-05' }, job: {} }).mockResolvedValue(null)
    expect((await assign(w)).status).toBe(404)
  })
  it('on: a work order for that crew is refused too; with the block off it is made', async () => {
    const input = { title: 'Fix trim', work_order_type: 'repair', assignee_type: 'sub', assigned_sub_id: SUB, scheduled_date: '2027-01-05' }
    const w = world({ settings: { tradePapers: { blockExpired: true } }, ...expired })
    expect(await createWorkOrder(w.admin, { userId: USER, orgId: ORG }, input)).toMatchObject({ ok: false, status: 409 })
    expect(w.db.tables.work_orders).toHaveLength(0)
    const free = world({ ...ON, ...expired })
    expect(await createWorkOrder(free.admin, { userId: USER, orgId: ORG }, input)).toMatchObject({ ok: true })
  })
})

describe('vendor ↔ trade partner link', () => {
  it('links, logs the names, and refuses another company’s crew', async () => {
    const w = world(ON)
    expect(await linkVendorToTradePartner(w.admin, ORG, USER, VENDOR, THEIRS)).toMatchObject({ status: 404 })
    expect(await linkVendorToTradePartner(w.admin, ORG, USER, VENDOR, SUB)).toEqual({ ok: true })
    expect(w.db.tables.vendors[0].sub_contractor_id).toBe(SUB)
    expect(w.db.tables.supplier_audit_log).toEqual([expect.objectContaining({ vendor_id: VENDOR, changed_by: USER, changes: [{ field: 'sub_contractor_id', label: 'Same as crew', old: null, new: 'Peak Framing' }] })])
    await linkVendorToTradePartner(w.admin, ORG, USER, VENDOR, SUB)
    expect(w.db.tables.supplier_audit_log).toHaveLength(1)
  })
})
