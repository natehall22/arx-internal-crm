/** @jest-environment node */
/**
 * The places a part of the plan shows besides its own pages: menu, Settings, reports, dashboard cards, Today, "Needs you", the AI
 * connector, the clock, setup. Everything on = the same as before; off = gone, never a broken card.
 */
import { MCP_TOOLS } from '@/lib/ai-connector/tools'
import { cardFeatureOff, cardsForViewer, cardsOfferedTo, dashboardCardByKey } from '@/lib/dashboard-cards'
import { healthForFeatures, type DataHealthReport } from '@/lib/data-health'
import { buildFinishSetupItems } from '@/lib/finish-setup'
import { visibleNav } from '@/lib/nav-config'
import { navContextFor } from '@/lib/nav-context'
import { ORG_FEATURE_KEYS, type OrgFeatures } from '@/lib/org-features'
import { planFeatures } from '@/lib/plan-presets'
import { DATASETS } from '@/lib/reporting/catalog'
import { BASIC_REPORT_KEYS, offeredDatasets, offeredTemplates, reportInPlan } from '@/lib/reporting/offered'
import { checkAccess, visibleColumns, type ReportContext } from '@/lib/reporting/run'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'
import { isSettingsItemVisible, SETTINGS_CARDS, SETTINGS_GROUPS, type SettingsFlags } from '@/lib/settings-registry'
import { FINISHING_ACTIONS } from '@/lib/time-tracking'

const ALL = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true])) as OrgFeatures
const essentials = (doorToDoor: boolean): OrgFeatures => ({ ...ALL, ...planFeatures({ plan: 'essentials', doorToDoor }, 'roofing') })
const GROWTH: OrgFeatures = { ...ALL, ...planFeatures({ plan: 'growth', doorToDoor: false }, 'roofing') }

describe('menu', () => {
  const hrefs = (features: OrgFeatures) => {
    const nav = visibleNav(navContextFor({ role: 'admin', superAdmin: true, fullAccess: true, permissionNames: new Set<string>(), permsReady: true, features, payWeek: true, jobProfit: true } as never))
    return JSON.stringify(nav)
  }
  const GROWTH_ONLY = ['/admin/payroll', '/admin/bonuses', '/admin/job-profit-tracker', '/admin/time', '/equipment', '/inventory']
  it('Growth shows them; Essentials shows none of them and keeps billing and reports; the door add-on decides the map and Sisu', () => {
    for (const h of GROWTH_ONLY) {
      expect([h, hrefs(GROWTH).includes(`"${h}"`)]).toEqual([h, true])
      expect([h, hrefs(essentials(true)).includes(`"${h}"`)]).toEqual([h, false])
    }
    for (const h of ['/billing', '/reports']) expect(hrefs(essentials(false))).toContain(`"${h}"`)
    expect(hrefs(essentials(false))).not.toMatch(/"\/canvass"|"\/sisu"/)
    expect(hrefs(essentials(true))).toMatch(/"\/sisu"/)
  })
})

describe('Settings', () => {
  const flags = (features: OrgFeatures) => ({ canCost: true, canPayroll: true, canSuperuser: true, canWorkAreas: true, canOwner: true, canSuperAdmin: true, canJobProfit: true, profileId: 'lawn_landscape', features }) as unknown as SettingsFlags
  const shown = (features: OrgFeatures) => [...SETTINGS_GROUPS.flatMap((g) => g.items), ...SETTINGS_CARDS].filter((i) => isSettingsItemVisible(i, flags(features))).map((i) => i.href)
  it('drops exactly the entries of the parts that are off', () => {
    const gone = shown(ALL).filter((h) => !shown({ ...ALL, payroll: false, jobCosts: false, fullReports: false }).includes(h))
    expect(gone.sort()).toEqual(['/admin/comp-plans', '/admin/goals', '/admin/job-profit-tracker', '/admin/payroll', '/admin/s/jobs#crew-incentives', '/admin/suppliers'].sort())
    expect(shown({ ...ALL, incentives: false })).toContain('/admin/sisu/incentives') // Setter ramp stays with payroll
    expect(shown({ ...ALL, incentives: false, payroll: false })).not.toContain('/admin/sisu/incentives')
  })
})

describe('reports', () => {
  const ctx = (features?: OrgFeatures): ReportContext => ({ orgId: 'o', userId: 'u', scope: 'all', finance: true, canExport: true, scopedUserIds: null, features, builders: true })
  it('everything on (and a caller that names no features) offers every report, as before', () => {
    const offered = offeredTemplates(ctx(ALL)).map((t) => t.key)
    expect(offered).toEqual(offeredTemplates(ctx()).map((t) => t.key))
    expect(offered).toEqual(REPORT_TEMPLATES.filter((t) => !DATASETS[t.spec.dataset].viewPending).map((t) => t.key))
    expect(visibleColumns(ctx(ALL), DATASETS.jobs)).toEqual(visibleColumns(ctx(), DATASETS.jobs))
  })
  it('Essentials offers only basic reports: no profit, cost, pay or time, and doors only with the add-on', () => {
    const plain = offeredTemplates(ctx(essentials(false))).map((t) => t.key)
    expect(plain.length).toBeGreaterThan(8)
    expect(plain.every((k) => BASIC_REPORT_KEYS.includes(k))).toBe(true)
    expect(plain.join(' ')).not.toMatch(/profit|cost|payroll|doors/)
    expect(offeredTemplates(ctx(essentials(true))).map((t) => t.key)).toContain('doors-by-rep')
    for (const d of ['job_costs', 'payroll_lines', 'time', 'division_pnl', 'recurring_sales', 'referral_partners']) expect(offeredDatasets(ctx(essentials(true))).map((x) => x.key)).not.toContain(d)
    expect(reportInPlan(ctx(essentials(false)), { dataset: 'visits' })).toBe(false)
    expect(BASIC_REPORT_KEYS.every((k) => REPORT_TEMPLATES.some((t) => t.key === k))).toBe(true)
  })
  it('the Jobs report keeps its rows without the cost columns, and a hand-made request for them is refused', () => {
    const off = ctx({ ...ALL, jobCosts: false })
    expect(visibleColumns(off, DATASETS.jobs).map((c) => c.key)).toEqual(expect.arrayContaining(['job_number', 'sale_amount', 'balance_due']))
    expect(visibleColumns(off, DATASETS.jobs).map((c) => c.key).join(' ')).not.toMatch(/cost|profit/)
    const spec = (over: object) => ({ dataset: 'jobs', mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: 'all' }, filters: [], ...over }) as never
    expect(() => checkAccess(off, DATASETS.jobs, spec({ metric: { kind: 'sum', column: 'profit_before_commission' } }))).toThrow('job costs')
    expect(() => checkAccess(off, DATASETS.jobs, spec({ alsoRatio: ['margin'] }))).toThrow('job costs')
    expect(() => checkAccess(off, DATASETS.jobs, spec({ filters: [{ column: 'cost_state', op: 'eq', value: 'x' }] }))).toThrow('job costs')
    expect(() => checkAccess(off, DATASETS.jobs, spec({}))).not.toThrow()
  })
})

describe('dashboard and Today cards', () => {
  const owner = { audiences: new Set(['owner']), financials: true, books: true } as never
  it('a card of a part that is off is not offered and not drawn; everything on changes nothing', () => {
    const keys = cardsOfferedTo(null, 'cards').map((c) => ({ key: c.key, goal: null }))
    expect(cardsForViewer(keys, owner, ALL)).toEqual(cardsForViewer(keys, owner, null))
    const drawn = cardsForViewer(keys, owner, { ...ALL, jobCosts: false, fullReports: false }).map((c) => c.card.key)
    for (const k of ['profit-month', 'monthly-goal', 'projects-cost-vs-estimate']) expect(drawn).not.toContain(k)
    expect(cardsOfferedTo({ ...ALL, payroll: false, fullReports: false }, 'classic').map((c) => c.key)).toEqual(['classic-quick-stats', 'classic-team-scoreboard', 'classic-account-overview'])
    expect(cardFeatureOff(dashboardCardByKey('projects-cost-vs-estimate')!, { ...ALL, projectTools: false })).toBe(true)
  })
  it('setup does not ask for a goal the company cannot set', () => {
    const facts = { hasLogo: false, pricebookItems: 0, crews: 0, planTemplates: 0, hasPhone: false, hasEmail: false, servicePlansOn: false, customers: 0, goals: 0, users: 1, quotes: 0 }
    expect(buildFinishSetupItems(facts).some((i) => i.id === 'goal')).toBe(true)
    expect(buildFinishSetupItems({ ...facts, goalsOn: false }).some((i) => i.id === 'goal')).toBe(false)
  })
})

describe('"Needs you"', () => {
  const p = (code: string, blocksPay = false) => ({ code, area: 'ops', message: '', fixLabel: '', fixHref: '', blocksPay })
  const report = {
    generatedAt: '', count: 4, appointments: [], payPlans: [{ people: [] }], endedPlans: [{ name: 'A' }],
    jobs: [{ kind: 'job', jobId: 'a', problems: [p('completed_no_costs')] }, { kind: 'job', jobId: 'b', problems: [p('missing_commission_base', true), p('no_signed_contract', true)] }],
  } as unknown as DataHealthReport
  it('all on = the very same report', () => expect(healthForFeatures(report, ALL)).toBe(report))
  it('no job costs: nobody is told to enter costs; no payroll: nothing about pay, and no "holds pay"', () => {
    expect(healthForFeatures(report, { payroll: true, jobCosts: false }).jobs.map((j) => j.jobId)).toEqual(['b'])
    const r = healthForFeatures(report, { payroll: false, jobCosts: false })
    expect(r.jobs).toHaveLength(1)
    expect(r.jobs[0].problems).toEqual([expect.objectContaining({ code: 'no_signed_contract', blocksPay: false })])
    expect([r.payPlans, r.endedPlans, r.count]).toEqual([[], [], 1])
  })
})

it('AI connector: the cost and purchase-order tools belong to job costs (hidden and refused by the one check in mcp.ts)', () => {
  expect(MCP_TOOLS.filter((t) => t.needsFeature === 'jobCosts').map((t) => t.name).sort()).toEqual(['add_cost_line', 'draft_purchase_order'])
})

it('with the clock turned off, only taps that finish something running are taken', () => {
  expect([...FINISHING_ACTIONS].sort()).toEqual(['break_end', 'clock_out', 'day_end', 'equipment_stop', 'finish_answer'])
})
