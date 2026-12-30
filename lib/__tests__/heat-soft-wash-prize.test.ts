/** @jest-environment node */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))

import { readFileSync } from 'fs'
import { join } from 'path'

import { formatReward } from '@/lib/incentive-metrics'
import { fetchSignedContractsInPeriod, summarizeSignedContracts } from '@/lib/morning-update-metrics'
import { DATASETS } from '@/lib/reporting/catalog'
import { fetchPeriodMetricRows, loadCountsSoftWash, saleOpportunityIds, summarizePeriodRows } from '@/lib/reporting/period-metrics'
import { cancelledSaleIds } from '@/lib/sisu-contests-db'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { cleanHeatInput, heatCarriesMoney, heatMetricsFor, heatRewardTypesFor, heatWindow, HEAT_EXTRAS_NOT_READY } from '@/lib/sisu-heat-input'
import { awardHeatPrize, heatPrizeKey } from '@/lib/sisu-heat-prize'
import { computeHeatValues, recordHeatProgress } from '@/lib/sisu-heats'
import { actOnRedemption } from '@/lib/sisu-store-db'
import { createFakeDb, missingRpc } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
const ZONE = 'America/New_York'
const REP = 'rep-1'
const OTHER = 'rep-2'
const SETTER = 'setter-1'
const opts = { setterLane: false, contactDispositionIdSet: new Set<string>() }

/** rpt_sales rows as the view (migration 202612210100) returns them: agreements + soft wash approvals. */
const agreement = (id: string, opp: string, at: string, closer = REP, setter: string | null = SETTER, amount = 10000) => ({ org_id: ORG, contract_id: id, agreement_type: 'installation', opportunity_id: opp, closer_user_id: closer, setter_user_id: setter, signed_at: at, amount, is_soft_wash: false })
const softWash = (id: string, opp: string, at: string, closer = REP, amount = 300) => ({ org_id: ORG, contract_id: id, agreement_type: 'soft_wash', opportunity_id: opp, closer_user_id: closer, setter_user_id: null, signed_at: at, amount, is_soft_wash: true })

describe('a door soft wash sale is a full sale (rpt_sales, the ONE definition)', () => {
  it('counts once per approval, beside a roof sale on the same deal, credited only to the seller', async () => {
    const db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      rpt_sales: [
        agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z'),
        agreement('c2', 'opp-1', '2026-12-16T15:05:00.000Z'), // split cash/finance: same deal, one sale
        softWash('a1', 'opp-1', '2026-12-16T16:00:00.000Z'), // soft wash on the SAME deal: its own sale
        softWash('a2', 'opp-2', '2026-12-17T16:00:00.000Z'),
        softWash('a3', 'opp-3', '2026-12-17T17:00:00.000Z', OTHER),
      ],
    })
    const rows = await fetchPeriodMetricRows(db.client, { orgId: ORG, startIso: '2026-12-15T05:00:00.000Z', endIso: '2026-12-22T05:00:00.000Z' })
    expect(rows.sales).toHaveLength(4)
    const rep = summarizePeriodRows(rows, new Set([REP]), opts)
    expect(rep.sales).toBe(3) // roof (once) + two soft washes
    expect(rep.softWashSales).toBe(2)
    // The setter of the roof deal gets the roof sale only: a soft wash has no setter credit.
    expect(summarizePeriodRows(rows, new Set([SETTER]), { ...opts, setterLane: true })).toMatchObject({ sales: 1, softWashSales: 0 })
    // Whole company: split adds up to the combined total.
    const all = summarizePeriodRows(rows, null, opts)
    expect(all.sales).toBe(4)
    expect(all.softWashSales + (all.sales - all.softWashSales)).toBe(all.sales)
    expect(all.softWashSales).toBe(3)
  })

  it('a company with no soft wash rows is unchanged (one sale per deal, softWashSales 0)', async () => {
    const db = createFakeDb({ orgs: [{ id: ORG, settings: {} }], rpt_sales: [agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z'), agreement('c2', 'opp-1', '2026-12-16T15:01:00.000Z')] })
    const rows = await fetchPeriodMetricRows(db.client, { orgId: ORG, startIso: '2026-12-15T05:00:00.000Z', endIso: '2026-12-22T05:00:00.000Z' })
    expect(summarizePeriodRows(rows, null, opts)).toMatchObject({ sales: 1, softWashSales: 0 })
  })

  it('the view excludes a cancelled / skipped / refunded wash and one that became an agreement; agreements keep their rows', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612210100_heat_metric_prize.sql'), 'utf8')
    expect(sql).toMatch(/COALESCE\(w\.status, ''\) NOT IN \('cancelled', 'skipped'\)/)
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM public\.work_orders w WHERE w\.service_plan_id = sp\.id AND w\.org_id = a\.org_id\) AND sp\.status <> 'ended'/)
    // Every completed installation / repair agreement stays sold; a missing customer time falls back (one live row).
    expect(sql).toMatch(/WHERE c\.status = 'completed' AND c\.agreement_type IN \('installation', 'repair'\)\n/)
    expect(sql).toMatch(/COALESCE\(c\.customer_signed_at, c\.rep_signed_at, c\.created_at\) AS signed_at/)
    expect(sql).toMatch(/p\.estimate_source_key LIKE 'softwash:%'/)
    // Refunded (the pay clawback's event): a refund on the plan's job-less invoice and no longer paid in full.
    expect(sql).toMatch(/ip\.applied_cents < 0/)
    expect(sql).toMatch(/jp\.funding_status IS DISTINCT FROM 'pending'/)
    expect(sql).toMatch(/\), 0\) < COALESCE\(ji\.total_cents, 0\)/)
    // Counted once: an approval that made a signed agreement is that agreement's sale; and it leaves the recurring estimate.
    expect(sql).toMatch(/WHERE c2\.id = a\.contract_id AND c2\.org_id = a\.org_id AND c2\.status = 'completed'/)
    expect(sql).toMatch(/COALESCE\(p\.estimate_source_key, ''\) NOT LIKE 'softwash:%'/)
  })

  it('running contests and heats keep the definition they started with (counts_soft_wash)', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612210100_heat_metric_prize.sql'), 'utf8')
    expect(sql).toMatch(/ALTER TABLE public\.spiff_programs ADD COLUMN IF NOT EXISTS counts_soft_wash boolean NOT NULL DEFAULT true/)
    expect(sql).toMatch(/ALTER TABLE public\.sisu_contests ADD COLUMN IF NOT EXISTS counts_soft_wash boolean NOT NULL DEFAULT true/)
    expect(sql).toMatch(/UPDATE public\.spiff_programs SET counts_soft_wash = false WHERE starts_at <= now\(\)/)
    expect(sql).toMatch(/UPDATE public\.sisu_contests SET counts_soft_wash = false WHERE starts_at <= now\(\)/)
  })
})

describe('a sales heat started before soft wash counted', () => {
  const salesHeat = (counts: boolean | undefined) => ({ id: 'hs', org_id: ORG, name: 'Sales', trigger_metric: 'closed_sales', threshold: 5, reward_type: 'recognition', reward_amount: null, reward_note: null, eligible_roles: [], status: 'active', ...(counts === undefined ? {} : { counts_soft_wash: counts }), ...heatWindow('2026-12-15', '2026-12-21', ZONE) })
  const person = { id: REP, full_name: REP, role: 'sales_rep', manager_user_id: null, show_in_reports: true, active: true, custom_role_id: null }
  const seed = (counts: boolean | undefined) => createFakeDb({
    orgs: [{ id: ORG, settings: {} }],
    spiff_programs: [salesHeat(counts)],
    rpt_sales: [agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z'), softWash('a1', 'opp-2', '2026-12-17T15:00:00.000Z')],
  })
  it('counts soft wash only when the heat says so; no flag (before the migration) = the old definition', async () => {
    expect((await computeHeatValues(seed(true).client, salesHeat(true) as never, [person] as never))?.get(REP)).toBe(2)
    expect((await computeHeatValues(seed(false).client, salesHeat(false) as never, [person] as never))?.get(REP)).toBe(1)
    expect((await computeHeatValues(seed(undefined).client, salesHeat(undefined) as never, [person] as never))?.get(REP)).toBe(1)
  })
})

describe('loadCountsSoftWash: a read that fails', () => {
  const failing = (error: { code?: string; message: string }) => {
    const q: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error }) : () => q) })
    return { from: () => q } as never
  }
  it('the column not being there yet = the old definition; anything else is an error, never "no"', async () => {
    for (const error of [{ code: '42703', message: 'column spiff_programs.counts_soft_wash does not exist' }, { code: 'PGRST204', message: "Could not find the 'counts_soft_wash' column" }]) expect(await loadCountsSoftWash(failing(error), ORG, 'spiff_programs', 'h')).toBe(false)
    for (const error of [{ message: 'timeout' }, { code: '42703', message: 'column org_id does not exist' }]) await expect(loadCountsSoftWash(failing(error), ORG, 'sisu_contests', 'c')).rejects.toThrow('not readable')
  })
})

describe('KR-97 flag: a soft wash sale is traced by its approval', () => {
  it('a soft wash (deal or no deal) still in rpt_sales is not flagged; one that left is, even when the deal keeps a roof sale', async () => {
    const db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      rpt_sales: [agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z'), { ...softWash('a-nodeal', 'x', '2026-12-16T16:00:00.000Z'), opportunity_id: null }],
      projects: [],
      production_jobs: [],
    })
    // 'a-gone' was a soft wash on opp-1 (opp-1 still has its roof sale) that was refunded and left the view.
    const out = await cancelledSaleIds(db.client, ORG, ['opp-1', 'a-nodeal', 'a-gone'])
    expect(out && Array.from(out).sort()).toEqual(['a-gone'])
  })
  it('a soft wash sale is kept by its approval id (deal or not)', async () => {
    const db = createFakeDb({ orgs: [{ id: ORG, settings: {} }], rpt_sales: [agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z'), softWash('a1', 'opp-1', '2026-12-16T16:00:00.000Z'), { ...softWash('a2', 'x', '2026-12-16T17:00:00.000Z'), opportunity_id: null }] })
    const rows = await fetchPeriodMetricRows(db.client, { orgId: ORG, startIso: '2026-12-15T05:00:00.000Z', endIso: '2026-12-22T05:00:00.000Z' })
    expect(saleOpportunityIds(rows, new Set([REP])).sort()).toEqual(['a1', 'a2', 'opp-1'])
  })
})

describe('every sales-count reader goes through rpt_sales (KR-112)', () => {
  it('morning update / founder week: a soft wash is a sale of its own, its price in the revenue', async () => {
    const db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      rpt_sales: [
        agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z'),
        agreement('c2', 'opp-1', '2026-12-16T15:05:00.000Z', REP, SETTER, 5000),
        softWash('a1', 'opp-1', '2026-12-16T16:00:00.000Z'),
        softWash('a9', 'opp-9', '2026-12-30T16:00:00.000Z'), // outside the window
      ],
    })
    const rows = await fetchSignedContractsInPeriod(db.client, ORG, '2026-12-15T05:00:00.000Z', '2026-12-22T05:00:00.000Z')
    expect(summarizeSignedContracts(rows)).toEqual({ salesCount: 2, revenue: 15300 })
  })

  it('no sales metric reads order_form_contracts on its own any more (goals, coaching, morning update)', () => {
    const source = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
    for (const f of ['lib/goals-scorecard.ts', 'lib/coaching-data.ts', 'lib/morning-update-metrics.ts']) {
      expect([f, source(f)]).toEqual([f, expect.not.stringMatching(/from\('order_form_contracts'\)/)])
      expect([f, source(f)]).toEqual([f, expect.stringMatching(/from\('rpt_sales'\)/)])
    }
    // Coaching's two routes count through that one reader, and neither they nor the person's month read a contract on their own.
    for (const f of ['app/api/coaching/trend/route.ts', 'app/api/coaching/forecast/route.ts', 'lib/coaching-forecast.ts']) expect([f, source(f)]).toEqual([f, expect.not.stringMatching(/order_form_contracts/)])
    for (const f of ['app/api/coaching/trend/route.ts', 'lib/coaching-forecast.ts']) expect([f, source(f)]).toEqual([f, expect.stringMatching(/loadCoachingData\(/)])
  })

  it('close rate\'s "sold" (rpt_opportunities.is_sold) reads rpt_sales', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612210100_heat_metric_prize.sql'), 'utf8')
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM public\.rpt_sales s WHERE s\.opportunity_id = o\.id AND s\.org_id = o\.org_id\) AS is_sold/)
  })
})

describe('reports split soft wash from other sales (is_soft_wash)', () => {
  const ctx: ReportContext = { orgId: ORG, userId: 'owner', scope: 'all', finance: true, canExport: true, scopedUserIds: null }
  const rows = [agreement('c1', 'opp-1', '2026-12-16T15:00:00.000Z', REP, SETTER, 12000), softWash('a1', 'opp-1', '2026-12-16T16:00:00.000Z', REP, 300), softWash('a2', 'opp-2', '2026-12-17T16:00:00.000Z', OTHER, 450)]
  const sum = async (filters: Array<{ column: string; op: 'is_true' | 'is_false' }>) => {
    const db = createFakeDb({ rpt_sales: rows })
    const r = await runReport(db.client, ctx, { dataset: 'sales', mode: 'summary', groupBy: null, metric: { kind: 'sum', column: 'amount' }, date: { preset: 'all' }, filters })
    return r.summary?.value ?? 0
  }

  it('All = Soft wash + Everything but soft wash', async () => {
    const all = await sum([])
    const sw = await sum([{ column: 'is_soft_wash', op: 'is_true' }])
    const rest = await sum([{ column: 'is_soft_wash', op: 'is_false' }])
    expect(all).toBe(12750)
    expect(sw).toBe(750)
    expect(rest).toBe(12000)
    expect(sw + rest).toBe(all)
  })

  it('the sales dataset carries the field (filter, group, CSV) and waits for its migration', () => {
    const col = DATASETS.sales.columns.find((c) => c.key === 'is_soft_wash')
    expect(col).toMatchObject({ type: 'bool', pendingMigration: '202612210100_heat_metric_prize' })
  })
})

describe('heat metric "Soft wash sales"', () => {
  const heat = { id: 'h1', org_id: ORG, name: '8 soft washes', trigger_metric: 'soft_wash_sales' as const, threshold: 2, reward_type: 'prize' as const, reward_amount: null, reward_note: 'Company hat', eligible_roles: [], status: 'active' as const, ...heatWindow('2026-12-15', '2026-12-21', ZONE) }
  const person = (id: string) => ({ id, full_name: id, role: 'sales_rep', manager_user_id: null, show_in_reports: true, active: true, custom_role_id: null })

  it('counts only the credited rep, inside the company-zone days, roof sales not counted', async () => {
    const db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      rpt_sales: [
        softWash('before', 'o0', '2026-12-15T04:59:59.999Z'), // 11:59:59 pm Dec 14 in New York: outside
        softWash('first', 'o1', '2026-12-15T05:00:00.000Z'), // local midnight Dec 15: inside
        softWash('last', 'o2', '2026-12-22T04:59:59.999Z'), // 11:59:59 pm Dec 21: inside
        softWash('after', 'o3', '2026-12-22T05:00:00.000Z'), // Dec 22: outside
        softWash('theirs', 'o4', '2026-12-18T15:00:00.000Z', OTHER),
        agreement('roof', 'o5', '2026-12-18T15:00:00.000Z'),
      ],
    })
    const values = await computeHeatValues(db.client, heat as never, [person(REP), person(OTHER)] as never)
    expect(values?.get(REP)).toBe(2)
    expect(values?.get(OTHER)).toBe(1)
  })

  it('is offered only to a soft wash company, and only once the migration is in', () => {
    expect(heatMetricsFor({ softWash: true, extrasReady: true })).toContain('soft_wash_sales')
    expect(heatMetricsFor({ softWash: false, extrasReady: true })).not.toContain('soft_wash_sales')
    expect(heatMetricsFor({ softWash: true, extrasReady: false })).not.toContain('soft_wash_sales')
    const base = { name: 'Washes', trigger_metric: 'soft_wash_sales', threshold: 8, reward_type: 'recognition', starts_at: '2026-12-15', ends_at: '2026-12-21' }
    const make = (options: { softWash: boolean; extrasReady: boolean }) => cleanHeatInput(base, { mode: 'create', canSetMoney: false, timeZone: ZONE, options })
    expect(make({ softWash: false, extrasReady: true })).toMatchObject({ ok: false, status: 400 })
    expect(make({ softWash: true, extrasReady: false })).toEqual({ ok: false, status: 400, error: HEAT_EXTRAS_NOT_READY })
    expect(make({ softWash: true, extrasReady: true }).ok).toBe(true)
    // An existing soft wash heat keeps its metric on edit even if the switch went off since.
    const edit = cleanHeatInput({ trigger_metric: 'soft_wash_sales', name: 'Washes' }, { mode: 'patch', canSetMoney: false, timeZone: ZONE, options: { softWash: false, extrasReady: true }, existing: { trigger_metric: 'soft_wash_sales', reward_type: 'recognition', reward_amount: null, starts_at: heat.starts_at, ends_at: heat.ends_at } })
    expect(edit.ok).toBe(true)
  })
})

describe('reward "Prize"', () => {
  const base = { name: '8 soft washes', trigger_metric: 'closed_sales', threshold: 8, starts_at: '2026-12-15', ends_at: '2026-12-21' }
  const ready = { softWash: true, extrasReady: true }

  it('is not money: anyone who makes heats may set it; it needs a name and no amount', () => {
    expect(heatCarriesMoney({ reward_type: 'prize', reward_amount: null })).toBe(false)
    expect(heatRewardTypesFor({ canSetMoney: false, extrasReady: true })).toEqual(['recognition', 'prize'])
    expect(heatRewardTypesFor({ canSetMoney: true, extrasReady: true })).toEqual(['cash', 'gift_card', 'recognition', 'prize'])
    expect(heatRewardTypesFor({ canSetMoney: true, extrasReady: false })).not.toContain('prize')
    expect(heatRewardTypesFor({ canSetMoney: true, extrasReady: true, payrollOff: true })).toEqual(['gift_card', 'recognition', 'prize'])
    const ok = cleanHeatInput({ ...base, reward_type: 'prize', reward_note: 'Company hat' }, { mode: 'create', canSetMoney: false, timeZone: ZONE, options: ready })
    expect(ok).toMatchObject({ ok: true, row: { reward_type: 'prize', reward_amount: null, reward_note: 'Company hat' } })
    expect(cleanHeatInput({ ...base, reward_type: 'prize' }, { mode: 'create', canSetMoney: false, timeZone: ZONE, options: ready })).toMatchObject({ ok: false, status: 400 })
    expect(cleanHeatInput({ ...base, reward_type: 'prize', reward_note: 'Hat', reward_amount: 50 }, { mode: 'create', canSetMoney: true, timeZone: ZONE, options: ready })).toMatchObject({ ok: false, status: 400 })
    expect(cleanHeatInput({ ...base, reward_type: 'prize', reward_note: 'Hat' }, { mode: 'create', canSetMoney: false, timeZone: ZONE, options: { softWash: false, extrasReady: false } })).toEqual({ ok: false, status: 400, error: HEAT_EXTRAS_NOT_READY })
    // Payroll off: new cash (or a new amount) is refused; a cash heat from before can still be renamed.
    const cashOff = { mode: 'patch' as const, canSetMoney: true, timeZone: ZONE, options: { ...ready, payrollOff: true } }
    const old = { trigger_metric: 'sales', reward_type: 'cash', reward_amount: 50, reward_note: null, starts_at: '2026-12-01T05:00:00Z', ends_at: '2026-12-31T04:59:59Z' } as never
    expect(cleanHeatInput({ ...base, reward_type: 'cash', reward_amount: 50 }, { ...cashOff, mode: 'create' })).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/payroll/) })
    expect(cleanHeatInput({ name: 'New name' }, { ...cashOff, existing: old })).toMatchObject({ ok: true })
    expect(cleanHeatInput({ reward_amount: 80 }, { ...cashOff, existing: old })).toMatchObject({ ok: false, status: 400 })
    // Money rules unchanged: a non-owner still cannot put cash on a heat.
    expect(cleanHeatInput({ ...base, reward_type: 'cash', reward_amount: 50 }, { mode: 'create', canSetMoney: false, timeZone: ZONE, options: ready })).toMatchObject({ ok: false, status: 403 })
    expect(formatReward({ reward_type: 'prize', reward_amount: null, reward_note: 'Company hat' })).toBe('Prize · Company hat')
  })

  const prizeHeat = { id: 'h1', org_id: ORG, name: '8 soft washes', trigger_metric: 'soft_wash_sales' as const, threshold: 2, reward_type: 'prize' as const, reward_amount: null, reward_note: 'Company hat', eligible_roles: [], status: 'active' as const, starts_at: '2026-12-15T05:00:00.000Z', ends_at: '2026-12-22T04:59:59.999Z' }
  const unique = { sisu_prize_redemptions: [['org_id', 'source_key']], spiff_achievements: [['spiff_program_id', 'user_id']] }

  it('winning puts ONE prize store request in (twice → still one), costs no points, and is never a payroll line', async () => {
    const db = createFakeDb({ spiff_achievements: [], sisu_prize_redemptions: [], notifications: [] }, { unique })
    const now = '2026-12-18T15:00:00.000Z'
    await recordHeatProgress(db.client, prizeHeat as never, new Map([[REP, 2]]), { nowIso: now })
    await recordHeatProgress(db.client, prizeHeat as never, new Map([[REP, 3]]), { nowIso: now })
    expect(await awardHeatPrize(db.client, prizeHeat, REP)).toBe('exists') // the settle's re-ensure: still one
    const reqs = db.tables.sisu_prize_redemptions
    expect(reqs).toHaveLength(1)
    expect(reqs[0]).toMatchObject({ org_id: ORG, user_id: REP, item_name: 'Company hat', points: 0, status: 'requested', source_key: heatPrizeKey('h1', REP) })
    expect(db.tables.spiff_achievements[0]).toMatchObject({ qualified: true, payout_amount: null })
    expect(db.writes.some((w) => w.table === 'payroll_bonus_lines')).toBe(false)
  })

  it('a non-prize heat makes no prize request', async () => {
    const db = createFakeDb({ sisu_prize_redemptions: [] }, { unique })
    expect(await awardHeatPrize(db.client, { ...prizeHeat, reward_type: 'recognition' }, REP)).toBe('skipped')
    expect(db.tables.sisu_prize_redemptions).toHaveLength(0)
  })

  it('the owner hands it out through the store; no points come off', async () => {
    const owner = { id: 'owner', org_id: ORG, role: 'owner', is_super_admin: true }
    const db = createFakeDb({
      sisu_prize_redemptions: [{ id: 'r1', org_id: ORG, user_id: REP, item_name: 'Company hat', points: 0, status: 'approved', requested_at: '2026-12-18T15:00:00.000Z', decided_at: null, handed_out_at: null, source_key: heatPrizeKey('h1', REP) }],
      sisu_points_ledger: [],
      sisu_audit_log: [],
    }, { rpc: missingRpc('sisu_deliver_prize') })
    const r = await actOnRedemption(db.client, ORG, owner as never, 'r1', 'hand_out')
    expect(r).toEqual({ ok: true, status: 'handed_out' })
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    // A rep still cannot hand out.
    const db2 = createFakeDb({ sisu_prize_redemptions: [{ id: 'r1', org_id: ORG, user_id: REP, item_name: 'Hat', points: 0, status: 'approved', requested_at: 'x', decided_at: null, handed_out_at: null }] })
    expect(await actOnRedemption(db2.client, ORG, { id: REP, org_id: ORG, role: 'sales_rep' } as never, 'r1', 'hand_out')).toMatchObject({ ok: false, status: 403 })
  })
})
