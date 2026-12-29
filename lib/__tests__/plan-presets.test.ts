/** @jest-environment node */
/**
 * The two plans and the Door-to-door add-on (lib/plan-presets.ts), and the promise behind the three new parts (payroll, job costs,
 * full reports): a company that already exists keeps everything it had.
 */
import { INDUSTRY_PROFILES, type IndustryProfileId } from '@/lib/industry-profiles'
import { featureHadBefore, ORG_FEATURE_KEYS, reportColumnHidden, reportDatasetHidden, resolveOrgEntitlements, resolveOrgFeatures, type OrgFeature, type OrgFeatures } from '@/lib/org-features'
import { currentPlan, DOOR_TO_DOOR_FEATURES, keptOff, ESSENTIALS_FEATURES, GROWTH_FEATURES, OUTSIDE_PLANS, OWNER_SWITCHED, planChanges, planFeatures, planWarnings, TRADE_FEATURES, type PlanChoice } from '@/lib/plan-presets'
import { seedEntitlements } from '@/lib/company-seed'
import { applyPlanPreset, setPlanEntitlement } from '@/lib/support/plans'

const NEW_PARTS: OrgFeature[] = ['payroll', 'jobCosts', 'fullReports']
const only = (on: readonly string[]) => Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, on.includes(k)])) as OrgFeatures
const apply = (e: OrgFeatures, c: PlanChoice, p: IndustryProfileId) => ({ ...e, ...planFeatures(c, p) }) as OrgFeatures

/** The saved rows of the real companies on 2026-12-28 (plan, own switches, profile), before the new parts existed. */
const PRECISION_PLAN = {
  aiTasks: true, texting: false, equipment: true, insurance: false, inventory: true, reminders: true, aiInsights: true, canvassing: true, incentives: true, quickbooks: true,
  aiConnector: true, areaMeasure: true, roofMeasure: false, stormAlerts: false, projectTools: true, servicePlans: true, timeTracking: true, hourlyBilling: true, quoteApproval: true,
  customerPortal: true, masterInvoices: true, onlinePayments: true, squaresPricing: false, customerMessages: true, materialOrdering: true, aiConnectorWrites: true,
}
const DEMO_PLAN = {
  texting: false, insurance: false, canvassing: false, incentives: false, quickbooks: true, aiConnector: true, areaMeasure: true, roofMeasure: false, stormAlerts: false, projectTools: true,
  servicePlans: true, timeTracking: true, hourlyBilling: true, quoteApproval: true, customerPortal: true, onlinePayments: true, squaresPricing: false, customerMessages: true, aiConnectorWrites: true,
}
const COMPANIES = [
  { name: 'the original company', plan: null, settings: { features: { texting: false, softWash: true, reminders: true, quickbooks: true, aiConnector: true, servicePlans: true, customerPortal: true, onlinePayments: true, aiConnectorWrites: true } } },
  {
    name: 'the founder company', plan: PRECISION_PLAN,
    settings: {
      profile: { id: 'lawn_landscape', version: 6 },
      features: { aiTasks: true, equipment: true, inventory: true, reminders: true, canvassing: true, incentives: true, quickbooks: true, aiConnector: true, areaMeasure: true, projectTools: true, servicePlans: true, timeTracking: true, hourlyBilling: true, quoteApproval: true, customerPortal: true, masterInvoices: true, onlinePayments: true, customerMessages: true, materialOrdering: true, aiConnectorWrites: true },
    },
  },
  {
    name: 'the demo company', plan: DEMO_PLAN,
    settings: { profile: { id: 'lawn_landscape', version: 6 }, features: { texting: true, quickbooks: false, aiConnector: true, areaMeasure: true, projectTools: false, servicePlans: true, timeTracking: true, hourlyBilling: true, quoteApproval: true, customerPortal: true, onlinePayments: true, customerMessages: true, aiConnectorWrites: false } },
  },
  { name: 'a company with nothing saved', plan: null, settings: {} },
] as const

/** The rule as it was before this change: a key is in the plan only when it is exactly true (NULL = all but the platform-only one). */
const oldEntitled = (plan: Record<string, unknown> | null, k: OrgFeature) => (plan === null ? k !== 'aiInsights' : plan[k] === true)

describe('companies that already exist keep everything', () => {
  it.each(COMPANIES)('$name: the new parts are on, and every other part is exactly as before', ({ plan, settings }) => {
    const after = resolveOrgFeatures(settings, plan)
    for (const k of NEW_PARTS) expect([k, after[k]]).toEqual([k, true])
    const e = resolveOrgEntitlements(plan)
    for (const k of ORG_FEATURE_KEYS.filter((x) => !NEW_PARTS.includes(x))) expect([k, e[k]]).toEqual([k, oldEntitled(plan as Record<string, unknown> | null, k)])
    for (const [ds, col] of [['payroll_lines', ''], ['job_costs', ''], ['jobs', 'cost_total']] as const) {
      expect(reportDatasetHidden(ds, after)).toBe(false)
      if (col) expect(reportColumnHidden(ds, col, after)).toBe(false)
    }
  })

  it('only the three new parts have the "had it before" rule', () => {
    expect(ORG_FEATURE_KEYS.filter(featureHadBefore)).toEqual(NEW_PARTS)
  })

  it('an explicit no takes a new part away; an empty plan (half made, or unreadable) includes nothing', () => {
    for (const k of NEW_PARTS) {
      expect(resolveOrgFeatures({}, { ...PRECISION_PLAN, [k]: false })[k]).toBe(false)
      expect(resolveOrgFeatures({}, { ...PRECISION_PLAN, [k]: 'yes' })[k]).toBe(false)
      expect(resolveOrgFeatures({}, {})[k]).toBe(false)
    }
  })

  it('one switch saved on a founder plan does not take the new parts away', () => {
    expect(NEW_PARTS.every((k) => resolveOrgEntitlements({ ...PRECISION_PLAN, texting: true })[k])).toBe(true)
  })
})

describe('the plans', () => {
  it('every feature is in exactly one place: a plan, the add-on, the trade tools, or outside the plans', () => {
    const all = [...ESSENTIALS_FEATURES, ...GROWTH_FEATURES, ...DOOR_TO_DOOR_FEATURES, ...Object.keys(TRADE_FEATURES), ...OUTSIDE_PLANS]
    expect([...all].sort()).toEqual([...ORG_FEATURE_KEYS].sort())
  })

  const table: Array<[string, PlanChoice, Partial<Record<OrgFeature, boolean>>]> = [
    ['Essentials', { plan: 'essentials', doorToDoor: false }, { payroll: false, jobCosts: false, fullReports: false, timeTracking: false, inventory: false, equipment: false, hourlyBilling: false, canvassing: false, incentives: false, stormAlerts: false, softWash: false, servicePlans: true, quickbooks: true, aiConnector: true, customerPortal: true }],
    ['Growth', { plan: 'growth', doorToDoor: false }, { payroll: true, jobCosts: true, fullReports: true, timeTracking: true, inventory: true, equipment: true, hourlyBilling: true, tradePapers: true, tradeBills: true, projectTools: true, fundingPlan: true, canvassing: false, incentives: false, servicePlans: true }],
    ['Essentials + door', { plan: 'essentials', doorToDoor: true }, { payroll: false, jobCosts: false, fullReports: false, canvassing: true, canvassRoofAge: true, canvassSolar: true, canvassWeather: true, stormAlerts: true, incentives: true, softWash: true }],
    ['Growth + door', { plan: 'growth', doorToDoor: true }, { payroll: true, jobCosts: true, canvassing: true, incentives: true }],
  ]
  it.each(table)('%s', (_n, choice, expected) => {
    for (const p of Object.keys(INDUSTRY_PROFILES) as IndustryProfileId[]) {
      const f = planFeatures(choice, p)
      expect(f).toMatchObject(expected)
      for (const k of OUTSIDE_PLANS) expect(k in f).toBe(false)
    }
  })

  it('Growth allows Project tools, the funding plan and trade bills for every business type; only a home builder starts with them on', () => {
    const growth: PlanChoice = { plan: 'growth', doorToDoor: false }
    for (const p of Object.keys(INDUSTRY_PROFILES) as IndustryProfileId[]) {
      const plan = apply(only([]), growth, p)
      const start = resolveOrgFeatures({ profile: { id: p }, features: {} }, plan)
      for (const k of OWNER_SWITCHED) expect([p, k, plan[k], start[k]]).toEqual([p, k, true, p === 'home_builder'])
      // The owner turns each on in Settings. Trade bills does not need Project tools; the funding plan does.
      expect(resolveOrgFeatures({ profile: { id: p }, features: { projectTools: false, tradeBills: true, fundingPlan: true } }, plan)).toMatchObject({ projectTools: false, tradeBills: true, fundingPlan: false })
      expect(resolveOrgFeatures({ profile: { id: p }, features: { tradeBills: true } }, { ...plan, jobCosts: false }).tradeBills).toBe(false)
      const down = apply(plan, { plan: 'essentials', doorToDoor: false }, p)
      for (const k of OWNER_SWITCHED) expect([p, k, down[k]]).toEqual([p, k, false])
    }
  })

  it.each(COMPANIES)('$name: Growth, applied once or again, switches none of the three on or off', ({ plan, settings }) => {
    const profile = ((settings as { profile?: { id: IndustryProfileId } }).profile?.id ?? 'roofing') as IndustryProfileId
    const was = resolveOrgFeatures(settings, plan)
    const once = apply(resolveOrgEntitlements(plan), { plan: 'growth', doorToDoor: was.canvassing }, profile)
    const twice = apply(once, { plan: 'growth', doorToDoor: was.canvassing }, profile)
    for (const k of OWNER_SWITCHED) expect([k, resolveOrgFeatures(settings, once)[k], resolveOrgFeatures(settings, twice)[k]]).toEqual([k, was[k], was[k]])
  })

  it('measuring tools follow the trade, and one a company already has is never taken away', () => {
    expect(planFeatures({ plan: 'essentials', doorToDoor: false }, 'roofing')).toMatchObject({ roofMeasure: true, squaresPricing: true, gutterMeasure: true })
    const lawn = planFeatures({ plan: 'essentials', doorToDoor: false }, 'lawn_landscape')
    expect(lawn.areaMeasure).toBe(true)
    expect('roofMeasure' in lawn).toBe(false)
    expect(planChanges(only(['roofMeasure']), { plan: 'essentials', doorToDoor: false }, 'lawn_landscape').remove).toEqual([])
  })

  it('moving down and up again: the preview names it, the plan is recognised, and nothing outside the plans moves', () => {
    const start = resolveOrgEntitlements(PRECISION_PLAN)
    const down = planChanges(start, { plan: 'essentials', doorToDoor: false }, 'lawn_landscape')
    expect(down.remove).toEqual(expect.arrayContaining(['payroll', 'jobCosts', 'fullReports', 'timeTracking', 'canvassing', 'incentives']))
    expect(planWarnings(down.remove).join(' ')).toMatch(/clock out[\s\S]*pay week/)
    const low = apply(start, { plan: 'essentials', doorToDoor: false }, 'lawn_landscape')
    expect(currentPlan(low, 'lawn_landscape')).toEqual({ plan: 'essentials', doorToDoor: false })
    for (const k of OUTSIDE_PLANS) expect(low[k]).toBe(start[k])
    const up = apply(low, { plan: 'growth', doorToDoor: true }, 'lawn_landscape')
    expect(currentPlan(up, 'lawn_landscape')).toEqual({ plan: 'growth', doorToDoor: true })
    expect(currentPlan({ ...up, inventory: false }, 'lawn_landscape')).toBeNull()
  })

  it('a NEW company still starts with what its business type turns on, the three new parts written down', () => {
    for (const p of Object.keys(INDUSTRY_PROFILES) as IndustryProfileId[]) {
      const e = seedEntitlements({ profile: p, demo: false, entitlements: null }, { newCompany: true })
      expect(e).toMatchObject({ payroll: true, jobCosts: true, fullReports: true, quoteApproval: true, quickbooks: true })
    }
  })
})

describe('saving a plan', () => {
  function fakeAdmin(plan: Record<string, boolean> | null, failAt = Infinity, company: { profile: string; features: Record<string, boolean>; settingsFail?: boolean; logFail?: boolean } = { profile: 'lawn_landscape', features: {} }) {
    const state = { plan, calls: [] as Array<[string, boolean]>, features: { ...company.features }, log: [] as Array<Record<string, unknown>> }
    const q = { insert: async (rows: Array<Record<string, unknown>>) => { if (company.logFail) return { error: { message: 'timeout' } }; state.log.push(...rows); return { error: null } }, select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: 'o1', plan: state.plan, profile: { id: company.profile }, features: state.features }, error: null }) }
    const admin = {
      from: () => q,
      rpc: async (fn: string, a: { p_feature: string; p_entitled: boolean; p_base: Record<string, boolean> } & Record<string, unknown>) => {
        if (fn !== 'set_plan_entitlement') {
          if (company.settingsFail) return { data: null, error: { code: '57014', message: 'timeout' } }
          Object.assign(state.features, Object.values(a).find((v) => v && typeof v === 'object' && !Array.isArray(v)))
          return { data: null, error: null }
        }
        if (state.calls.length >= failAt) return { data: null, error: { code: '57014', message: 'timeout' } }
        state.calls.push([a.p_feature, a.p_entitled])
        state.plan = { ...(state.plan ?? a.p_base), [a.p_feature]: a.p_entitled }
        return { data: state.plan, error: null }
      },
    }
    return { state, admin: admin as never }
  }
  const essentials = { plan: 'essentials', doorToDoor: false } as const
  const preview = (plan: unknown) => planChanges(resolveOrgEntitlements(plan), essentials, 'lawn_landscape')

  it('writes one logged change per part, adds first, and ends on the plan', async () => {
    const { state, admin } = fakeAdmin({ ...PRECISION_PLAN, reminders: false })
    const r = await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', ...essentials, preview: preview(state.plan) })
    expect(r.ok).toBe(true)
    expect(state.calls[0]).toEqual(['reminders', true])
    expect(state.calls.filter(([, on]) => !on).map(([k]) => k)).toEqual(expect.arrayContaining(NEW_PARTS))
    expect(currentPlan(resolveOrgEntitlements(state.plan), 'lawn_landscape')).toEqual(essentials)
  })

  it('a part the saved plan never named is written down as on before it is taken away, so the log says "was on"', async () => {
    const { state, admin } = fakeAdmin(PRECISION_PLAN)
    expect((await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', ...essentials, preview: preview(PRECISION_PLAN) })).ok).toBe(true)
    for (const k of NEW_PARTS) expect(state.calls.filter(([f]) => f === k)).toEqual([[k, true], [k, false]])
    expect(state.calls.filter(([f]) => f === 'timeTracking')).toEqual([['timeTracking', false]]) // named already: one row
    // The single switch does the same; a plan that names it, or no saved plan at all, needs only the one row.
    for (const [plan, rows] of [[PRECISION_PLAN, 2], [{ ...PRECISION_PLAN, payroll: true }, 1], [null, 1]] as const) {
      const one = fakeAdmin(plan as Record<string, boolean> | null)
      expect((await setPlanEntitlement(one.admin, { orgId: 'o1', staffUserId: 's1', feature: 'payroll', entitled: false })).ok).toBe(true)
      expect(one.state.calls).toHaveLength(rows)
      expect(one.state.plan?.payroll).toBe(false)
    }
  })

  it('putting a lawn company on Growth allows trade bills and switches nothing on', async () => {
    const { state, admin } = fakeAdmin({ quoteApproval: true })
    const growth = { plan: 'growth', doorToDoor: false } as const
    const r = await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', ...growth, preview: planChanges(resolveOrgEntitlements(state.plan), growth, 'lawn_landscape') })
    expect(r.ok).toBe(true)
    expect(state.calls).toContainEqual(['tradeBills', true])
    expect(resolveOrgFeatures({ profile: { id: 'lawn_landscape' }, features: {} }, state.plan).tradeBills).toBe(false)
  })

  describe('Growth never switches Project tools, the funding plan or trade bills on for a company that has them off', () => {
    const growth = { plan: 'growth', doorToDoor: false } as const
    const on = (c: { state: { plan: unknown; features: unknown } }, profile: string) => { const f = resolveOrgFeatures({ profile: { id: profile }, features: c.state.features }, c.state.plan); return OWNER_SWITCHED.map((k) => f[k]) }
    const shown = (c: ReturnType<typeof fakeAdmin>, profile: IndustryProfileId, choice: PlanChoice = growth) => { const now = resolveOrgEntitlements(c.state.plan); return { ...planChanges(now, choice, profile), keptOff: keptOff({ profile, features: c.state.features }, now, choice) } }
    const save = (c: ReturnType<typeof fakeAdmin>, profile: IndustryProfileId, choice: PlanChoice = growth) => applyPlanPreset(c.admin, { orgId: 'o1', staffUserId: 's1', ...choice, preview: shown(c, profile, choice) })
    it('a builder whose plan did not have them, and an old switch the plan was holding back: still off, and the owner can turn them on', async () => {
      for (const [profile, features] of [['home_builder', {}], ['roofing', { projectTools: true, tradeBills: true }]] as const) {
        const c = fakeAdmin({ quoteApproval: true }, Infinity, { profile, features })
        expect(on(c, profile)).toEqual([false, false, false])
        expect((await save(c, profile)).ok).toBe(true)
        expect(on(c, profile)).toEqual([false, false, false])
        expect((await save(c, profile)).ok).toBe(true) // again: nothing moves
        expect(on(c, profile)).toEqual([false, false, false])
        c.state.features = { ...c.state.features, projectTools: true, fundingPlan: true, tradeBills: true }
        expect(on(c, profile)).toEqual([true, true, true])
        expect((await save(c, profile)).ok).toBe(true)
        expect(on(c, profile)).toEqual([true, true, true])
      }
    })
    it('a builder that has them on keeps them on; nothing is written to its switches', async () => {
      const c = fakeAdmin({ quoteApproval: true, projectTools: true, fundingPlan: true, tradeBills: true }, Infinity, { profile: 'home_builder', features: {} })
      expect((await save(c, 'home_builder')).ok).toBe(true)
      expect([on(c, 'home_builder'), c.state.features]).toEqual([[true, true, true], {}])
    })
    it.each([['settingsFail'], ['logFail']])('the switch or its log line cannot be written (%s): the plan is not saved either', async (fails) => {
      const c = fakeAdmin({ quoteApproval: true }, Infinity, { profile: 'home_builder', features: {}, [fails]: true })
      expect(await save(c, 'home_builder')).toMatchObject({ ok: false, status: 500 })
      expect([c.state.calls, c.state.features]).toEqual([[], {}])
    })
    it('what is set to off is shown first and logged as a switch, not as a plan change; not shown = refused, nothing written', async () => {
      const c = fakeAdmin({ quoteApproval: true }, Infinity, { profile: 'home_builder', features: {} })
      const { keptOff: _off, ...withoutIt } = shown(c, 'home_builder')
      expect(await applyPlanPreset(c.admin, { orgId: 'o1', staffUserId: 's1', ...growth, preview: withoutIt })).toMatchObject({ ok: false, status: 409, switches: {} })
      expect([c.state.calls, c.state.log, c.state.features]).toEqual([[], [], {}])
      expect(await save(c, 'home_builder')).toMatchObject({ ok: true, switches: { projectTools: false, fundingPlan: false, tradeBills: false } })
      expect(c.state.log.map((l) => [l.feature, l.was_entitled, l.entitled, l.source, l.staff_user_id])).toEqual(OWNER_SWITCHED.map((k) => [k, false, false, 'kept_off', 's1']))
      expect((await save(c, 'home_builder')).ok).toBe(true)
      expect(c.state.log).toHaveLength(3) // again: nothing to keep off
    })
    it('a builder with Project tools switched off: the Funding plan does not come on by itself when the owner turns Project tools on later', async () => {
      const c = fakeAdmin({ quoteApproval: true, projectTools: true }, Infinity, { profile: 'home_builder', features: { projectTools: false } })
      expect((await save(c, 'home_builder')).ok).toBe(true)
      expect(c.state.features).toMatchObject({ projectTools: false, fundingPlan: false, tradeBills: false })
      c.state.features.projectTools = true
      expect(on(c, 'home_builder')).toEqual([false, true, false])
      c.state.features.fundingPlan = true
      expect(on(c, 'home_builder')).toEqual([false, true, true])
    })
    it('a Funding plan the company already had keeps following Project tools: saving Growth again writes nothing', async () => {
      const c = fakeAdmin(Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true])) as Record<string, boolean>, Infinity, { profile: 'home_builder', features: { projectTools: false } })
      expect((await save(c, 'home_builder', { plan: 'growth', doorToDoor: true })).ok).toBe(true)
      expect([c.state.features, c.state.log]).toEqual([{ projectTools: false }, []])
    })
    it('down to Essentials and back: off until the owner turns them on, and the warning on the way down said so', async () => {
      const c = fakeAdmin({ quoteApproval: true, projectTools: true, fundingPlan: true, tradeBills: true }, Infinity, { profile: 'home_builder', features: {} })
      const said = planWarnings(OWNER_SWITCHED, resolveOrgFeatures({ profile: { id: 'home_builder' }, features: {} }, c.state.plan))
      expect(said).toHaveLength(3)
      for (const w of said) expect(w).toContain('turn it on again in Settings')
      expect(planWarnings(['projectTools', 'payroll'], only(['payroll']))).toHaveLength(1)
      expect((await save(c, 'home_builder', { plan: 'essentials', doorToDoor: false })).ok).toBe(true)
      expect((await save(c, 'home_builder')).ok).toBe(true)
      expect(on(c, 'home_builder')).toEqual([false, false, false])
    })
  })

  it('refuses when the plan is no longer the one previewed, and a bad request', async () => {
    const { state, admin } = fakeAdmin(PRECISION_PLAN)
    const stale = preview({ ...PRECISION_PLAN, inventory: false })
    expect(await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', ...essentials, preview: stale })).toMatchObject({ ok: false, status: 409 })
    expect(await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', ...essentials, preview: undefined })).toMatchObject({ ok: false, status: 409 })
    expect(await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', plan: 'gold', doorToDoor: false, preview: stale })).toMatchObject({ ok: false, status: 400 })
    expect(state.calls).toEqual([])
  })

  it('a save that stops half way says so, returns what the plan is now, and saving again finishes it', async () => {
    const broken = fakeAdmin(PRECISION_PLAN, 3)
    const r = await applyPlanPreset(broken.admin, { orgId: 'o1', staffUserId: 's1', ...essentials, preview: preview(PRECISION_PLAN) })
    expect(r).toMatchObject({ ok: false, status: 500 })
    expect(r.entitlements).toEqual(resolveOrgEntitlements(broken.state.plan))
    const again = fakeAdmin(broken.state.plan)
    expect((await applyPlanPreset(again.admin, { orgId: 'o1', staffUserId: 's1', ...essentials, preview: preview(broken.state.plan) })).ok).toBe(true)
    expect(currentPlan(resolveOrgEntitlements(again.state.plan), 'lawn_landscape')).toEqual(essentials)
  })

  it('a company with no plan saved gets one written even when nothing changes', async () => {
    const { state, admin } = fakeAdmin(null)
    const all = { plan: 'growth', doorToDoor: true } as const
    const r = await applyPlanPreset(admin, { orgId: 'o1', staffUserId: 's1', ...all, preview: planChanges(resolveOrgEntitlements(null), all, 'lawn_landscape') })
    expect(r.ok).toBe(true)
    expect(state.plan).toMatchObject({ payroll: true, canvassing: true, aiInsights: false })
  })
})
