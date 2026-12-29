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
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => false, recordHiddenFrom: async () => false }))

import { assignInstallTradeAsStaff } from '@/lib/install-schedule-assign'
import { storedDocumentBucket, signStoredDocument } from '@/lib/files/stored-document'
import { isTradePaperPath, pathInOrg } from '@/lib/files/storage-path-guard'
import { papersStop } from '@/lib/trade-papers-stop'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { clearFakeHeads, FAKE_HEADS } from '@/lib/test-helpers/storage-head-fake'
import { isNewWork, lastWorkDay, papersNote, papersRefuse, papersWarning, papersSummary, paperState, paperWords, type PaperFacts } from '@/lib/trade-papers'
import { clearPapersForDelete, finishPaperUpload, loadPapersView, papersRefusal, paperUrl, removePaper, papersReady, savePapers, setPapersBlock, sweepAbandonedPapers, startPaperUpload, withCrewPapers, type PapersActor } from '@/lib/trade-papers-db'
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
    expect(paperWords('2026-12-01', TODAY)).toBe('Expired Dec 1, 2026')
  })
  it('30 days counts calendar days across both clock changes', () => {
    expect([paperState('2027-03-31', '2027-03-01'), paperState('2027-04-01', '2027-03-01')]).toEqual(['soon', 'ok'])
    expect([paperState('2027-11-20', '2027-10-21'), paperState('2027-11-21', '2027-10-21')]).toEqual(['soon', 'ok'])
  })
  it('the pill says the worst thing first; our own crew has none; a blank license is not asked for', () => {
    expect(papersSummary(facts({ insurance_expiry: '2026-12-01', workers_comp_expiry: '2027-01-02' }), TODAY)).toEqual({ state: 'expired', text: 'Insurance expired' })
    expect(papersSummary(facts({ insurance_expiry: '2026-12-01', workers_comp_expiry: '2026-12-02' }), TODAY)?.text).toBe('2 papers expired')
    expect(papersSummary(facts({ workers_comp_expiry: '2026-12-29' }), TODAY)).toEqual({ state: 'soon', text: 'Workers’ comp expires tomorrow' })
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
    expect(w.db.tables.ai_audit_log).toEqual([expect.objectContaining({ tool: 'trade_papers.save', user_id: USER, org_id: ORG, detail: 'Insurance expires: blank → 2027-03-01; License number: blank → L 12' })])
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
    return { slot, finish: () => finishPaperUpload(w.admin, office, SUB, { paperId: slot.paperId }) }
  }
  it('a finished upload is recorded once however often finish is sent; a W-9 checks "on file"', async () => {
    const w = world(ON)
    const up = await put(w, 'w9', PDF, 'W-9.pdf')
    const shown = async () => { const v = await loadPapersView(w.admin, office); return v.ok && v.view.on ? v.view.rows.flatMap((x) => x.files).length : -1 }
    expect(await shown()).toBe(0) // waiting for the file: not on the list yet
    expect([await up.finish(), await up.finish()]).toEqual([{ ok: true }, { ok: true }])
    expect(w.db.tables.sub_contractor_papers).toEqual([expect.objectContaining({ id: up.slot.paperId, org_id: ORG, sub_contractor_id: SUB, kind: 'w9', filename: 'W-9.pdf', uploaded_by: USER, marked_w9: true })])
    expect(w.sub().w9_on_file).toBe(true)
    w.db.tables.sub_contractor_papers[0].removed_at = null
    expect(await shown()).toBe(1)
    expect(w.db.tables.ai_audit_log).toHaveLength(1)
  })
  it('a web page named .pdf is refused and removed from storage', async () => {
    const w = world(ON)
    const up = await put(w, 'insurance', HTML)
    expect(await up.finish()).toMatchObject({ ok: false, status: 400 })
    expect(w.removed).toEqual([up.slot.storagePath])
    expect(w.db.tables.sub_contractor_papers[0].arrived_at ?? null).toBeNull()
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
    expect(view.ok && view.view.on && view.view.rows.find((r) => r.id === SUB)?.files).toEqual([{ id: null, kind: 'w9', filename: 'W-9', created_at: undefined, by: 'Pat Office' }])
    for (const secret of ['storage_path', up.slot.paperId, 'cert.pdf']) expect(JSON.stringify(view)).not.toContain(secret)
    expect(await removePaper(w.admin, manager, SUB, up.slot.paperId)).toMatchObject({ status: 403 })
    expect(w.db.tables.ai_audit_log.filter((x) => x.tool === 'trade_papers.open_w9')).toEqual([expect.objectContaining({ user_id: USER })]) // the one that opened, not the refused one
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

describe('a W-9 mark set by hand is never cleared by removing a file', () => {
  const uploadW9 = async (w: ReturnType<typeof world>) => {
    const slot = await startPaperUpload(w.admin, office, SUB, { kind: 'w9', filename: 'w9.pdf' })
    if (!slot.ok) throw new Error(slot.error)
    w.files[slot.storagePath] = { size: 5 }
    FAKE_HEADS[slot.storagePath] = PDF
    await finishPaperUpload(w.admin, office, SUB, { paperId: slot.paperId })
    for (const p of w.db.tables.sub_contractor_papers) p.removed_at ??= null
    return slot.paperId
  }
  it('checked by hand, then a file added and removed: still on file', async () => {
    const w = world({ ...ON, sub: { w9_on_file: true } })
    await removePaper(w.admin, office, SUB, await uploadW9(w))
    expect(w.sub().w9_on_file).toBe(true)
  })
  it('turned on by an upload, then unchecked and checked by hand: the hand owns it', async () => {
    const w = world(ON)
    const paper = await uploadW9(w)
    await savePapers(w.admin, office, SUB, { w9_on_file: false })
    await savePapers(w.admin, office, SUB, { w9_on_file: true })
    await removePaper(w.admin, office, SUB, paper)
    expect(w.sub().w9_on_file).toBe(true)
  })
  it('removing says in the history when it cleared the mark', async () => {
    const w = world(ON)
    await removePaper(w.admin, office, SUB, await uploadW9(w))
    expect(w.db.tables.ai_audit_log.at(-1)).toMatchObject({ tool: 'trade_papers.remove_file', detail: 'W-9 taken off the list; W-9 on file: yes → no' })
  })
})

describe('uploads that never finished', () => {
  it('are cleared a day later, file first; a finished one and a fresh one stay', async () => {
    const w = world(ON)
    const old = '2026-12-26T00:00:00Z'
    w.db.tables.sub_contractor_papers.push(
      { id: 'a', org_id: ORG, storage_path: 'a', arrived_at: null, created_at: old },
      { id: 'b', org_id: ORG, storage_path: 'b', arrived_at: old, created_at: old },
      { id: 'c', org_id: ORG, storage_path: 'c', arrived_at: null, created_at: '2026-12-28T11:00:00Z' })
    expect(await sweepAbandonedPapers(w.admin, new Date('2026-12-28T12:00:00Z'))).toBe(1)
    expect(w.removed).toEqual(['a'])
    expect(w.db.tables.sub_contractor_papers.map((r) => r.id)).toEqual(['b', 'c'])
  })
})

describe('deleting a crew', () => {
  it('real papers hold it; an upload that never arrived is cleared, file first', async () => {
    const w = world(ON)
    expect(await clearPapersForDelete(w.admin, ORG, SUB)).toBe('clear')
    w.db.tables.sub_contractor_papers.push({ id: 'a', org_id: ORG, sub_contractor_id: SUB, storage_path: 'a', arrived_at: null })
    expect(await clearPapersForDelete(w.admin, ORG, SUB)).toBe('clear')
    expect([w.removed, w.db.tables.sub_contractor_papers]).toEqual([['a'], []])
    w.db.tables.sub_contractor_papers.push({ id: 'b', org_id: ORG, sub_contractor_id: SUB, storage_path: 'b', arrived_at: '2026-01-01', removed_at: '2026-01-02' })
    expect(await clearPapersForDelete(w.admin, ORG, SUB)).toBe('papers') // taken off the list is still kept
    expect(await clearPapersForDelete(world({ failOn: { table: 'sub_contractor_papers', error: { code: '42P01', message: 'x' } } }).admin, ORG, SUB)).toBe('clear')
    expect(await clearPapersForDelete(world({ failOn: { table: 'sub_contractor_papers', error: { code: '57014', message: 'x' } } }).admin, ORG, SUB)).toBe('unread')
  })
})

describe('a W-9 opens through its own door only', () => {
  const w9 = `${ORG}/trade-partners/${SUB}/papers/x_w9.pdf`
  it('the shared guard and signer refuse the folder, whatever its case; paperUrl’s own check takes only this crew’s', async () => {
    const w = world(ON)
    for (const p of [w9, w9.replace('trade-partners', 'Trade-Partners')]) {
      expect(pathInOrg(p, ORG)).toBe(false)
      expect(storedDocumentBucket(ORG, p)).toBeNull()
      expect(await signStoredDocument(w.admin, ORG, p, 60)).toBeNull()
    }
    expect(await signStoredDocument(w.admin, ORG, `${ORG}/jobs/j/photos/x.jpg`, 60)).not.toBeNull()
    expect([isTradePaperPath(w9, ORG, SUB), isTradePaperPath(w9, ORG, OURS), isTradePaperPath(w9, OTHER, SUB)]).toEqual([true, false, false])
  })
})

describe('no insurance date', () => {
  it('says so once the company has a date on any crew, never on day one, and never refuses', async () => {
    const dayOne = world({ settings: { tradePapers: { blockExpired: true } } })
    dayOne.db.tables.sub_contractors.find((r) => r.id === OURS)!.insurance_expiry = '2027-01-01' // our own crew does not count
    expect(papersNote('Peak', (await withCrewPapers(dayOne.admin, ORG, [{ id: SUB }]))[0].papers, TODAY)).toBeNull()
    const later = world({ settings: { tradePapers: { blockExpired: true } } })
    later.db.tables.sub_contractors.push({ id: id(50), org_id: ORG, company_name: 'Elm', tracks_time: false, insurance_expiry: null, workers_comp_expiry: null, license_expiry: '2030-01-01' })
    const papers = (await withCrewPapers(later.admin, ORG, [{ id: SUB }]))[0].papers
    expect(papersWarning('Peak', papers, TODAY)).toEqual({ text: 'No insurance date on file for Peak', refused: false })
    expect(await papersRefusal(later.admin, ORG, SUB, async () => TODAY)).toBeNull()
  })
  it('both at once: the ended paper refuses, the missing one is said too', () => {
    const p = { insurance_expiry: null, workers_comp_expiry: '2026-12-01', license_expiry: null, askMissing: true, block: true }
    expect(papersRefuse(p, TODAY)).toBe(true)
    expect(papersWarning('Peak', p, TODAY)?.text).toBe('Peak’s workers’ comp is only good to Dec 1, 2026. No insurance date on file for Peak. Your company’s setting stops this booking')
  })
})

it('papersReady: off = false, no table yet = false, any other failed read throws', async () => {
  expect(await papersReady(world(OFF).admin, ORG)).toBe(false)
  expect(await papersReady(world(ON).admin, ORG)).toBe(true)
  expect(await papersReady(world({ failOn: { table: 'sub_contractor_papers', error: { code: '42P01', message: 'x' } } }).admin, ORG)).toBe(false)
  await expect(papersReady(world({ failOn: { table: 'sub_contractor_papers', error: { code: '57014', message: 'timeout' } } }).admin, ORG)).rejects.toBeTruthy()
})

describe('what counts as new work', () => {
  const was = { crew: 'a', day: '2027-01-04', days: 1 }
  it('another crew, another day or a longer job; the same or shorter is not', () => {
    expect([{ crew: 'b', day: '2027-01-04', days: 1 }, { crew: 'a', day: '2027-01-05', days: 1 }, { crew: 'a', day: '2027-01-03', days: 1 }, { crew: 'a', day: '2027-01-04', days: 2 }].map((n) => isNewWork(was, n))).toEqual([true, true, true, true])
    expect([{ crew: 'a', day: '2027-01-04', days: 1 }, { crew: 'a', day: '2027-01-04', days: 0.5 }].map((n) => isNewWork(was, n))).toEqual([false, false])
  })
})

describe('Undo with the block on', () => {
  const now = new Date('2026-12-28T15:00:00Z')
  const expired = { insurance_expiry: '2027-01-04' }
  const PEAK = 'Peak Framing'
  function moved(changes: Array<Record<string, unknown>>, at = '2026-12-28T14:58:00Z') {
    const w = world({ settings: { tradePapers: { blockExpired: true } }, sub: expired })
    w.db.tables.sub_contractors.push({ id: id(51), org_id: ORG, company_name: 'Elm', tracks_time: false, insurance_expiry: '2030-01-01' })
    w.db.tables.production_job_changes = [{ id: 'c1', org_id: ORG, job_id: 'j', source: 'schedule', changed_at: at, changes }]
    return w
  }
  const on = (crew: string | null, day: string | null, days = 1) => mockWriter.mockResolvedValue({ trade: { id: 'wo1', trade: 'roofing', assigned_sub_id: crew, scheduled_date: day, install_days: days }, job: { id: 'j' } })
  const f = (field: string, label: string, old: unknown, next: unknown) => ({ field, label: `Roofing ${label}`, old, new: next })
  const back = (w: ReturnType<typeof world>, day = '2027-01-06', installDays = 1) => papersStop(w.admin, ORG, { workOrderId: 'wo1', subId: SUB, scheduledDate: day, installDays }, now)

  it('a moved day, a changed crew, a removed crew and a shortened job can each be put back', async () => {
    on(SUB, '2027-01-08')
    expect(await back(moved([f('trade_date', 'date', '2027-01-06', '2027-01-08')]))).toBeNull()
    on(id(51), '2027-01-06')
    expect(await back(moved([f('trade_crew', 'crew', PEAK, 'Elm')]))).toBeNull()
    on(null, null)
    expect(await back(moved([f('trade_crew', 'crew', PEAK, null), f('trade_date', 'date', '2027-01-06', null), f('trade_days', 'length (days)', 1, null)]))).toBeNull()
    on(SUB, '2027-01-06', 1)
    expect(await back(moved([f('trade_days', 'length (days)', 2, 1)]), '2027-01-06', 2)).toBeNull()
  })
  it('not an Undo: another day than before, an old change, or a crew that was never on it', async () => {
    on(SUB, '2027-01-08')
    expect(await back(moved([f('trade_date', 'date', '2027-01-06', '2027-01-08')]), '2027-01-07')).toMatchObject({ status: 409 })
    expect(await back(moved([f('trade_date', 'date', '2027-01-06', '2027-01-08')], '2026-12-28T10:00:00Z'))).toMatchObject({ status: 409 })
    on(id(51), '2027-01-08')
    expect(await back(moved([f('trade_date', 'date', '2027-01-06', '2027-01-08')]))).toMatchObject({ status: 409 }) // right day, but Elm was on it then
  })
  it('a longer job past the end date is refused; the same length is not', async () => {
    on(SUB, '2027-01-04', 1)
    const w = world({ settings: { tradePapers: { blockExpired: true } }, sub: expired })
    expect(await back(w, '2027-01-04', 2)).toMatchObject({ status: 409 })
    expect(await back(w, '2027-01-04', 1)).toBeNull()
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
