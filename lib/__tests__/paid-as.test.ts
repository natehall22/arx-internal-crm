/** @jest-environment node */
/**
 * "Paid as": W-2, 1099 or owner draws (lib/paid-as.ts, lib/paid-as-db.ts, /api/admin/payroll/paid-as, migration 202612300200).
 *  - who may read and set it, for every role; every id this company's; nothing guessed;
 *  - a switch has a start day and older pay keeps its type;
 *  - it is a label: no pay calculation reads it; files and pay documents are byte for byte the same until somebody is set;
 *  - all of it works before the migration.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const { DELETE, GET, PATCH, POST } = route as unknown as Record<'DELETE' | 'GET' | 'PATCH' | 'POST', (r: never) => Promise<Response>>
type Db = ReturnType<typeof createFakeDb>
let mockDb: Db
let mockProfile: Row | null
let mockDenied = false
let mockClient: () => unknown = () => mockDb.client
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockClient() }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!mockProfile) throw new Error('Unauthorized'); return { authUser: { id: mockProfile.id }, profile: mockProfile } } }))
jest.mock('@/lib/financials-access', () => ({ ...jest.requireActual('@/lib/financials-access'), financialsSwitchedOff: async () => mockDenied }))
jest.mock('@/lib/org-features-server', () => ({ ...jest.requireActual('@/lib/org-features-server'), orgFeatureOffResponse: async () => null }))

import * as route from '@/app/api/admin/payroll/paid-as/route'
import { contractorLimitCents, paidAsOn, payTaxLine, payTotalWord, totalsByPaidAs } from '@/lib/paid-as'
import { LABEL_WAIT_MS, loadPaidAs, loadPaidAsOrNone, loadPersonPaidAs, loadW9, loadWeekPaidAs, removePaidAs, savePaidAs, saveW9 } from '@/lib/paid-as-db'
import { payPreviewBody } from '@/lib/payroll-pay-preview'
import { buildPaySheet, DEFAULT_PAY_SHEET } from '@/lib/payroll-pay-sheet'
import { payWeekCsv, type PayWeek, type PayWeekPerson } from '@/lib/payroll-pay-week'
import { buildProviderExport, readAdpSettings } from '@/lib/payroll-provider-export'
import { buildPayrollStatementEmailHtml } from '@/lib/payroll-statement-email'
import { withoutPaidAs, type PayrollStatementPayload } from '@/lib/payroll-statement'
import { buildPersonPaySheetPdf } from '@/lib/pdf/payroll-person-sheet'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(900)
const OTHER = id(901)
const [BOSS, REP, HAND, CREW, STRANGER, SUBLOGIN] = [1, 2, 3, 4, 5, 6].map(id)
const line = (user_id: string, paid_as: string, starts_on: string, more: Row = {}): Row => ({ id: `${user_id}${starts_on}${more.created_at ?? ''}`, org_id: ORG, user_id, paid_as, starts_on, created_by: BOSS, created_at: '2026-06-01T00:00:00Z', removed_at: null, ...more })
const world = (extra: Record<string, Row[]> = {}) =>
  createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }, { id: OTHER, timezone: 'America/New_York', settings: {} }],
      users: [
        { id: BOSS, org_id: ORG, full_name: 'Bea Boss', role: 'admin', active: true },
        { id: REP, org_id: ORG, full_name: 'Rex Rep', role: 'sales_rep', active: true },
        { id: HAND, org_id: ORG, full_name: 'Hal Hand', role: 'field_tech', active: true },
        { id: CREW, org_id: ORG, full_name: 'Cleo Crew', role: 'field_tech', active: true },
        { id: SUBLOGIN, org_id: ORG, full_name: 'Old Sub', role: 'sub', active: true },
        { id: STRANGER, org_id: OTHER, full_name: 'Sue Stranger', role: 'sales_rep', active: true },
      ],
      user_paid_as: [],
      user_w9: [],
      sub_contractors: [{ id: 's1', org_id: ORG, user_id: CREW, w9_on_file: true }],
      user_comp_plans: [],
      ...extra,
    },
    { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } } }
  )

/** The database before the migration: these tables answer as PostgREST does when they are not there. */
function without(db: Db, ...missing: string[]) {
  const gone = { data: null, error: { code: 'PGRST205', message: 'Could not find the table in the schema cache' } }
  const chain: unknown = new Proxy(() => chain, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok(gone) : () => chain) })
  return { from: (t: string) => (missing.includes(t) ? chain : (db.client as { from: (t: string) => unknown }).from(t)) }
}
const BEFORE = () => without(mockDb, 'user_paid_as', 'user_w9') as never

beforeEach(() => {
  mockDb = world()
  mockProfile = { id: BOSS, org_id: ORG, role: 'admin' }
  mockDenied = false
  mockClient = () => mockDb.client
})
const req = (body: Row) => ({ json: async () => body }) as never
const get = (user: string) => GET({ nextUrl: new URL(`https://x.test/?user=${user}`) } as never)

describe('which type counts on a day', () => {
  const lines = [{ paidAs: 'w2' as const, startsOn: '2026-06-01' }, { paidAs: '1099' as const, startsOn: '2000-01-01' }]
  it('a switch in the middle of the year: pay from before keeps its old type', () => {
    expect(paidAsOn(lines, '2026-05-31')).toBe('1099')
    expect(paidAsOn(lines, '2026-06-01')).toBe('w2')
    expect(paidAsOn([...lines].reverse(), '2026-12-31')).toBe('w2') // order never matters
  })
  it('nobody said, or only from a later day: not set, never a guess', () => {
    expect(paidAsOn(undefined, '2026-06-01')).toBeNull()
    expect(paidAsOn([lines[0]], '2026-05-31')).toBeNull()
  })
  it('the limit is known only for the years the IRS has published', () => {
    expect([2025, 2026, 2027].map(contractorLimitCents)).toEqual([60000, 200000, 210000])
    expect(contractorLimitCents(2028)).toBeNull()
  })
  it('totals add up in cents', () => {
    expect(totalsByPaidAs([{ paidAs: '1099', amount: 0.1 }, { paidAs: '1099', amount: 0.2 }, { paidAs: null, amount: 5 }])).toEqual([{ paidAs: '1099', people: 2, amount: 0.3 }, { paidAs: null, people: 1, amount: 5 }])
  })
})

describe('who may see it and set it', () => {
  const roles = ['admin', 'owner', 'operations', 'sales_manager', 'regional_manager', 'setter_manager', 'regional_setter_manager', 'sales_rep', 'closer', 'setter', 'canvasser', 'inside_sales', 'field_tech', 'production_manager', 'sub', 'custom']
  it.each(roles)('%s', async (role) => {
    mockProfile = { id: BOSS, org_id: ORG, role }
    const may = ['admin', 'owner', 'operations'].includes(role)
    const answers = [await get(REP), await POST(req({ userIds: [REP], paidAs: '1099' })), await PATCH(req({ userId: REP, w9OnFile: true })), await DELETE(req({ userId: REP, startsOn: '2000-01-01' }))]
    expect(answers.map((r) => r.status)).toEqual(Array(4).fill(may ? 200 : 403))
    if (!may) expect(mockDb.writes).toEqual([])
  })
  it('an owner switched their money off: refused', async () => {
    mockDenied = true
    expect((await get(REP)).status).toBe(403)
    expect((await POST(req({ userIds: [REP], paidAs: 'w2' }))).status).toBe(403)
  })
  it('signed out: 401', async () => {
    mockProfile = null
    expect((await get(REP)).status).toBe(401)
  })
  it("another company's person, a crew's old login and nonsense are refused, and nothing is written", async () => {
    expect((await get(STRANGER)).status).toBe(404)
    for (const ids of [[STRANGER], [REP, STRANGER], [SUBLOGIN]]) expect((await POST(req({ userIds: ids, paidAs: '1099' }))).status).toBe(404)
    expect((await PATCH(req({ userId: STRANGER, w9OnFile: true }))).status).toBe(404)
    for (const bad of [{ userIds: [], paidAs: '1099' }, { userIds: ['x'], paidAs: '1099' }, { userIds: [REP], paidAs: 'k1' }, { userIds: [REP], paidAs: 'w2', startsOn: '2026-02-30' }, { userIds: [REP], paidAs: 'w2', startsOn: '1999-12-31' }, { userIds: [REP], paidAs: 'w2', startsOn: '2999-01-01' }]) expect((await POST(req(bad))).status).toBe(400)
    expect(mockDb.writes).toEqual([])
  })
  it("another company's lines are never read", async () => {
    mockDb = world({ user_paid_as: [line(REP, 'w2', '2000-01-01', { org_id: OTHER })] })
    expect((await loadPaidAs(mockDb.client as never, ORG)).byUser.size).toBe(0)
    expect(await removePaidAs(mockDb.client as never, ORG, BOSS, { userId: REP, startsOn: '2000-01-01' })).toEqual({ ok: true, changed: 0 })
  })
})

describe('setting it', () => {
  const db = () => mockDb.client as never
  it('many at once, from the start; a double tap adds nothing', async () => {
    expect(await savePaidAs(db(), ORG, BOSS, { userIds: [REP, HAND, REP], paidAs: '1099' })).toEqual({ ok: true, changed: 2 })
    expect(await savePaidAs(db(), ORG, BOSS, { userIds: [REP, HAND], paidAs: '1099' })).toEqual({ ok: true, changed: 0 })
    expect(mockDb.tables.user_paid_as).toHaveLength(2)
    expect(mockDb.tables.user_paid_as[0]).toMatchObject({ org_id: ORG, user_id: REP, paid_as: '1099', starts_on: '2000-01-01', created_by: BOSS })
  })
  it('"who isn’t set" never overwrites an answer somebody gave in the meantime, even one from a later day', async () => {
    mockDb = world({ user_paid_as: [line(REP, 'w2', '2026-07-01')] })
    const r = await POST(req({ userIds: [REP, HAND], paidAs: '1099', onlyNotSet: true }))
    expect(await r.json()).toEqual({ ok: true, changed: 1 })
    expect((await loadPaidAs(db(), ORG)).byUser.get(REP)).toEqual([{ paidAs: 'w2', startsOn: '2026-07-01' }])
  })
  it('a correction on the same day wins, and taking the day off does not bring the mistake back', async () => {
    mockDb = world({ user_paid_as: [line(REP, 'w2', '2000-01-01', { created_at: '2026-06-01T00:00:00Z' }), line(REP, '1099', '2000-01-01', { created_at: '2026-06-02T00:00:00Z' })] })
    expect((await loadPaidAs(db(), ORG)).byUser.get(REP)).toEqual([{ paidAs: '1099', startsOn: '2000-01-01' }])
    expect(await removePaidAs(db(), ORG, BOSS, { userId: REP, startsOn: '2000-01-01' })).toEqual({ ok: true, changed: 2 })
    expect((await loadPaidAs(db(), ORG)).byUser.has(REP)).toBe(false)
    expect(mockDb.tables.user_paid_as.every((r) => r.removed_by === BOSS)).toBe(true) // kept on record
  })
  it('one W-9 answer: a person who is also a crew keeps the crew’s', async () => {
    expect((await loadW9(db(), ORG)).get(CREW)).toEqual({ onFile: true, onCrew: true })
    expect(await saveW9(db(), ORG, BOSS, { userId: CREW, onFile: false })).toMatchObject({ ok: false, status: 409 })
    expect(await saveW9(db(), ORG, BOSS, { userId: REP, onFile: 'yes' })).toMatchObject({ ok: false, status: 400 })
    expect(await saveW9(db(), ORG, BOSS, { userId: REP, onFile: true })).toMatchObject({ ok: true })
    expect((await loadW9(db(), ORG, REP)).get(REP)).toEqual({ onFile: true, onCrew: false })
  })
  it('knows who is paid by the hour, for the one-line note', async () => {
    const plan = (user_id: string, comp_plan_id: string) => ({ org_id: ORG, user_id, comp_plan_id, effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null })
    mockDb = world({ comp_plans: [{ id: 'h', org_id: ORG, plan_type: 'hourly', hourly_rate: 20, is_active: true }, { id: 'c', org_id: ORG, plan_type: 'percentage', base_percentage: 7, is_active: true }], user_comp_plans: [plan(HAND, 'h'), plan(REP, 'c')] })
    expect((await loadPersonPaidAs(db(), ORG, HAND))?.hourly).toBe(true)
    expect((await loadPersonPaidAs(db(), ORG, REP))?.hourly).toBe(false)
  })
})

const person = (userId: string, name: string, total: number): PayWeekPerson => ({ userId, name, roleLabel: 'Closer', total, raw: total, hoursMissing: false, lines: [{ kind: 'Commission', what: '26-0001 · 1 Elm St', math: '$1 × 7%', amount: total, jobId: 'j', jobNumber: '26-0001', customer: 'Ann', address: '1 Elm St' }] })
const week = (people: PayWeekPerson[], weekEnding = '2027-01-03'): PayWeek => ({ state: 'approved', period: { id: 'p', payDate: '2027-01-08', weekStart: '2026-12-28', weekEnding }, people, totals: { amount: people.reduce((s, p) => s + p.total, 0), people: people.length } }) as unknown as PayWeek

describe('Pay this week', () => {
  it('types, totals and who to ask', async () => {
    mockDb = world({ user_paid_as: [line(REP, '1099', '2000-01-01'), line(REP, 'w2', '2027-01-03')] })
    const w = await loadWeekPaidAs(mockDb.client as never, ORG, week([person(REP, 'Rex Rep', 100), person(HAND, 'Hal Hand', 50)]))
    // The switch day is inside the week, so the week is W-2.
    expect(w.types).toEqual({ [REP]: 'w2' })
    expect(w.totals).toEqual([{ paidAs: 'w2', people: 1, amount: 100 }, { paidAs: null, people: 1, amount: 50 }])
    // Hal is on the check. Bea (office, not on it), Cleo (not on it), a crew's old login and another company's rep are not asked about.
    expect(w.ask.map((p) => p.name)).toEqual(['Hal Hand'])
    const before = await loadWeekPaidAs(mockDb.client as never, ORG, week([person(REP, 'Rex Rep', 100)], '2027-01-02'))
    expect(before.types).toEqual({ [REP]: '1099' })
  })
  it('a rep with nothing on this check is asked about; someone who left is not', async () => {
    mockDb = world()
    mockDb.tables.users.push({ id: id(7), org_id: ORG, full_name: 'Gone Rep', role: 'sales_rep', active: false })
    expect((await loadWeekPaidAs(mockDb.client as never, ORG, week([]))).ask).toEqual([{ id: REP, name: 'Rex Rep', roleLabel: expect.any(String), salesRep: true }])
  })
})

describe('files and pay documents', () => {
  const w = week([person(REP, 'Rex Rep', 100), person(HAND, 'Hal Hand', 50)])
  const people = new Map([[REP, { userId: REP, firstName: 'Rex', lastName: 'Rep', email: null, employeeId: '7' }], [HAND, { userId: HAND, firstName: 'Hal', lastName: 'Hand', email: null, employeeId: '8' }]])
  const adp = readAdpSettings({ payrollExport: { coCode: 'AB1' } })
  it('nobody set: the CSV, Gusto and ADP files are what they always were', () => {
    expect(payWeekCsv(w, {})).toBe(payWeekCsv(w))
    expect(payWeekCsv(w).split('\n')[0]).toBe('Name,Role,Commission,Hourly,Per-unit,Bonus,Fixes,Total to pay')
    expect(buildProviderExport({ provider: 'gusto', week: w, people, paidAs: {} }).csv).not.toMatch(/Paid as/)
  })
  it('once set: a last column, and every other cell unchanged; the ADP file never changes', () => {
    const set = { [REP]: '1099' as const }
    for (const [plain, typed] of [[payWeekCsv(w), payWeekCsv(w, set)], [buildProviderExport({ provider: 'gusto', week: w, people }).csv, buildProviderExport({ provider: 'gusto', week: w, people, paidAs: set }).csv]]) {
      const cut = typed.trim().split('\n').map((l) => l.slice(0, l.lastIndexOf(',')))
      expect(cut).toEqual(plain.trim().split('\n'))
      expect(typed.split('\n')[0]).toMatch(/,Paid as$/)
      expect(typed.split('\n')[1]).toMatch(/,1099$/)
      expect(typed.split('\n')[2]).toMatch(/,$/)
    }
    expect(buildProviderExport({ provider: 'adp', week: w, people, adp, paidAs: set }).csv).toBe(buildProviderExport({ provider: 'adp', week: w, people, adp }).csv)
  })
  const sheet = (paidAs?: 'w2' | '1099' | 'owner') => buildPaySheet(w, w.people[0], { labels: {}, showMath: false }, { paidAs })
  const pdf = (s: ReturnType<typeof sheet>) => buildPersonPaySheetPdf(s, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2027-01-08' }).toString('latin1').replace(/\/ID \[[^\]]*\]/, '')
  it('pay sheet: the tax line is true, the amounts never move, and an owner or nobody set reads as before', () => {
    expect(sheet()).toEqual(buildPaySheet(w, w.people[0], { labels: {}, showMath: false }))
    expect(pdf(sheet('owner'))).toBe(pdf(sheet()))
    expect(pdf(sheet())).toContain('TOTAL TO PAY')
    expect(pdf(sheet('1099'))).toContain('No taxes were taken out. You are responsible for your own taxes.')
    expect(pdf(sheet('w2'))).toContain('This is your pay before taxes.')
    expect(pdf(sheet('w2'))).toContain('TOTAL BEFORE TAXES')
    expect(pdf(sheet('w2'))).not.toContain('TOTAL TO PAY')
    for (const t of ['w2', '1099', 'owner'] as const) expect({ ...sheet(t), taxLine: undefined, totalWord: undefined }).toEqual({ ...sheet(), taxLine: undefined, totalWord: undefined })
  })
  it('an employee never reads "net": the CRM takes no tax out', () => {
    expect(payTotalWord('w2', 'Net payout')).toBe('Total before taxes')
    expect(payTotalWord('1099', 'Net payout')).toBe('Net payout')
    expect(payTaxLine('owner')).toBeNull()
    const st = (paidAs?: 'w2' | '1099') => ({ period: { id: 'p', label: 'W', payDate: '2027-01-08', status: 'locked', cutoffAt: '', startAt: '', endAt: '' }, rep: { id: REP, name: 'Rex' }, deals: [], hourly: null, periodUnits: null, totals: { grossCommission: 0, hourlyEarnings: 0, periodUnitEarnings: 0, bonusEarnings: 0, adjustments: 0, chargebacksApplied: 0, netPayout: 0, hasDeficit: false }, chargebacks: [], bonuses: [], adjustments: [], ...(paidAs ? { paidAs } : {}) }) as PayrollStatementPayload
    const html = (paidAs?: 'w2' | '1099') => buildPayrollStatementEmailHtml({ recipientName: 'Rex', statement: st(paidAs), statementUrl: 'https://x.test', pdfAttached: true })
    expect(html()).toContain('Net payout')
    expect(html()).not.toMatch(/taxes/i)
    expect(html('w2')).not.toContain('Net payout')
    expect(html('w2')).toContain('This is your pay before taxes.')
    expect(html('1099')).toContain('You are responsible for your own taxes.')
  })
  it('the pay preview email says it too, and is unchanged without it', () => {
    const body = (taxLine?: string) => payPreviewBody({ person: w.people[0], weekStart: '2026-12-28', weekEnding: '2027-01-03', payDate: '2027-01-08', days: [], updated: false, sheetAttached: true, companyName: 'Acme', canReply: true, taxLine })
    expect(body('This is your pay before taxes.').replace('This is your pay before taxes.\n', '')).toBe(body())
  })
})

describe('before the database update', () => {
  it('nothing shows and nothing breaks', async () => {
    expect(await loadPaidAs(BEFORE(), ORG)).toEqual({ ready: false, byUser: new Map() })
    expect(await loadWeekPaidAs(BEFORE(), ORG, week([person(REP, 'Rex', 5)]))).toEqual({ ready: false, types: {}, totals: [], ask: [] })
    expect(await loadPersonPaidAs(BEFORE(), ORG, REP)).toMatchObject({ ready: false, now: null })
  })
  it('a save says so in plain words', async () => {
    mockClient = BEFORE
    const answers = [await POST(req({ userIds: [REP], paidAs: '1099' })), await DELETE(req({ userId: REP, startsOn: '2000-01-01' }))]
    for (const r of answers) {
      expect(r.status).toBe(409)
      expect((await r.json()).error).toMatch(/not switched on yet/)
    }
  })
  it('a read that fails for another reason never stops a pay document, and is never taken for "not there yet"', async () => {
    const broken = { from: () => { throw new Error('connection lost') } } as never
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await loadPaidAsOrNone(broken, ORG)).ready).toBe(false)
    await expect(loadPaidAs(broken, ORG)).rejects.toThrow('connection lost')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('it never holds up or misleads', () => {
  it('a label read that hangs: the pay week and a pay document go on without it', async () => {
    jest.useFakeTimers()
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const chain: unknown = new Proxy(() => chain, { get: (_t, k) => (k === 'then' ? () => new Promise(() => undefined) : () => chain) })
    const both = Promise.all([loadWeekPaidAs({ from: () => chain } as never, ORG, week([person(REP, 'Rex', 5)])), loadPaidAsOrNone({ from: () => chain } as never, ORG)])
    await jest.advanceTimersByTimeAsync(LABEL_WAIT_MS + 1)
    const [w, d] = await both
    expect([w.ready, d.ready]).toEqual([false, false])
    log.mockRestore()
    jest.useRealTimers()
  })
  it('an advance repayment on a W-2 check: the total is not called simply "before taxes"', () => {
    const p = { ...person(REP, 'Rex Rep', 80), lines: [...person(REP, 'Rex Rep', 100).lines, { kind: 'Adjustment' as const, what: 'Advance repaid', math: '', amount: -20, adjustmentKind: 'advance_recovery' }] }
    const s = buildPaySheet(week([p]), p, { labels: {}, showMath: false }, { paidAs: 'w2' })
    expect(s.taxLine).toBe('No taxes have been taken out yet. Your advance repayment already came out of this total.')
    expect(s.totalWord).toBe('Total, taxes not out yet')
    expect(s.total).toBe(80)
  })
  it('a manager’s team statement does not say how somebody is paid', () => {
    expect(withoutPaidAs({ rep: { id: REP, name: 'Rex' }, paidAs: 'w2' } as never)).toEqual({ rep: { id: REP, name: 'Rex' } })
  })
})

describe('a label only, and a private one', () => {
  const src = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
  it('no pay calculation, total or approval reads it', () => {
    for (const f of ['payroll-period-materialization', 'payroll-period-lock', 'payroll-approve', 'payroll-week-total', 'payroll-weekly-minimum', 'payroll-advances', 'payroll-hours', 'payroll-export', 'payroll-adjustments', 'payroll-recurring-commission', 'payroll-commission-change', 'commission-payroll', 'job-commission-base', 'my-pay'].map((f) => `lib/${f}.ts`)) {
      const text = src(f)
      expect([f, /paid-as|user_paid_as/.test(text)]).toEqual([f, false])
    }
    // The pay week module uses it in its CSV and nowhere else.
    expect(src('lib/payroll-pay-week.ts').split('/** One total per person, for the payroll processor.')[0].match(/paidAs|PAID_AS/g)).toEqual(['PAID_AS'])
  })
  it('the tables are closed to signed-in people, hold no tax id, and nothing is put on `users`', () => {
    const sql = src('supabase/migrations/202612300200_paid_as.sql')
    const code = sql.replace(/^\s*--.*$/gm, '')
    for (const t of ['user_paid_as', 'user_w9']) {
      expect(code).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`)
      expect(code).toContain(`REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated`)
    }
    expect(code).not.toMatch(/CREATE POLICY|ALTER TABLE public\.users|\bINSERT INTO\b|\bUPDATE public|ssn|\bein\b|tax_id/i)
  })
})
