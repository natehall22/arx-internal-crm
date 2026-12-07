/**
 * The one-section comp plans screen model (lib/comp-plan-cards.ts), on the original company's real setup as of
 * 2026-12-07 (names shortened). It only DESCRIBES plans; pay is locked separately in comp-plan-pay-lock.test.ts.
 */
import {
  buildPlanCards,
  describeOwnPay,
  inactiveDefaultWarnings,
  partsProblems,
  partsToPlanBody,
  planToParts,
  teamLanes,
  EMPTY_PARTS,
  keepStoredIfSame,
  shortDate,
  bonusRowsFromPlan,
  bonusRowsToBody,
  canUndo,
  paidHourlyRate,
  type CardPlan,
  type PayParts,
} from '@/lib/comp-plan-cards'
import { compPlanBodyChanged } from '@/lib/comp-plan-version'

const TODAY = '2026-12-07'

const base = { flat_amount: null, hourly_rate: null, unit_rate: null, unit_type: null, tiers: null, volume_bonuses: null, hybrid_components: null, applicable_roles: [] as string[] }
const plan = (id: string, name: string, over: Partial<CardPlan>): CardPlan => ({ ...base, id, name, is_active: true, plan_purpose: 'primary', plan_type: 'percentage', base_percentage: null, ...over })

const PLANS: CardPlan[] = [
  plan('closer', 'Closer', { base_percentage: '7.00', applicable_roles: ['sales_rep'] }),
  plan('salesmgr', 'Sales Manager', { base_percentage: '7.00', applicable_roles: ['sales_rep', 'admin'] }),
  plan('closermgr', 'Closer Manager', { plan_purpose: 'management_overlay', base_percentage: '1.00' }),
  plan('sfm', 'Senior Field Marketer', { base_percentage: '6.00', applicable_roles: ['canvasser'] }),
  plan('call', 'Call center rep', {
    plan_type: 'hybrid',
    applicable_roles: ['call_center'],
    hybrid_components: [
      { rate: 5, type: 'hourly', description: 'Hourly' },
      { rate: 10, type: 'per_unit', unit_type: 'sit', description: '' },
      { rate: 5, type: 'per_unit', unit_type: 'sale', description: '' },
    ],
  }),
  plan('fm2', 'FM 2.0', { is_active: false, base_percentage: '3.00', applicable_roles: ['canvasser'] }),
  plan('setmgr', 'Setter Manager', { base_percentage: '6.00', applicable_roles: ['setter_manager'] }),
  plan('setmgr2', 'Setter Manager 2.0', { is_active: false, plan_purpose: 'management_overlay', base_percentage: '1.00' }),
  plan('settingmgr', 'Setting Manager', { is_active: false, plan_type: 'hybrid', applicable_roles: ['setter_manager'], hybrid_components: [{ rate: 6, type: 'percentage', description: 'Commission' }] }),
  plan('setter', 'Setter', {
    is_active: false,
    base_percentage: '5.00',
    applicable_roles: ['canvasser'],
    volume_bonuses: [{ bonus_type: 'flat', max_volume: 300, min_volume: 20, bonus_value: 500, tier_metric: 'sits' }],
  }),
]
const USERS = [
  { id: 'nathan', full_name: 'Nathan Hall', role: 'admin' },
  { id: 'cam', full_name: 'Cam Hill', role: 'sales_rep' },
  { id: 'tim', full_name: 'Tim Joyce', role: 'sales_rep' },
  { id: 'travis', full_name: 'Travis Nelson', role: 'sales_rep' },
  { id: 'jason', full_name: 'Jason W', role: 'canvasser' },
  { id: 'evan', full_name: 'Evan Waltz', role: 'canvasser' },
  { id: 'test', full_name: 'n8rhall', role: 'setter', is_test_account: true },
]
const PRIMARY = [
  { id: 'a1', user_id: 'nathan', comp_plan_id: 'salesmgr', effective_from: '2026-04-08', effective_to: '2026-08-19' },
  { id: 'a2', user_id: 'nathan', comp_plan_id: 'salesmgr', effective_from: '2026-08-20', effective_to: null },
  { id: 'a3', user_id: 'cam', comp_plan_id: 'closer', effective_from: '2026-10-23', effective_to: null },
  { id: 'a4', user_id: 'evan', comp_plan_id: 'sfm', effective_from: '2026-12-07', effective_to: null },
]
const OVERLAYS = [{ id: 'o1', user_id: 'nathan', comp_plan_id: 'closermgr', lane: 'closer' as const, effective_from: '2026-10-23', effective_to: null }]
const VERSIONS = [{ comp_plan_id: 'closermgr', lane: 'closer' as const, override_percent: '1.00', effective_from: '2026-10-23' }]
const DEFAULTS = [
  { role: 'canvasser', comp_plan_id: 'fm2', effective_from: '2026-10-23' },
  { role: 'sales_rep', comp_plan_id: 'closer', effective_from: '2026-10-23' },
  { role: 'setter', comp_plan_id: 'setter', effective_from: '2026-10-23' },
]

const cards = buildPlanCards({ plans: PLANS, primary: PRIMARY, overlays: OVERLAYS, overlayVersions: VERSIONS, users: USERS, defaults: DEFAULTS, today: TODAY })
const card = (id: string) => [...cards.active, ...cards.old].find((c) => c.id === id)!

describe('cards on the original company’s real plans', () => {
  it('one section of active plans; turned-off plans go to Old plans', () => {
    expect(cards.active.map((c) => c.name)).toEqual(['Call center rep', 'Closer', 'Closer Manager', 'Sales Manager', 'Senior Field Marketer', 'Setter Manager'])
    expect(cards.old.map((c) => c.name)).toEqual(['FM 2.0', 'Setter', 'Setter Manager 2.0', 'Setting Manager'])
  })

  it('Sales Manager: Own sales 7%, Nathan on it since Aug 20', () => {
    const c = card('salesmgr')
    expect(c.lines).toEqual([{ label: 'Own sales', value: '7% of each sale' }])
    expect(c.people).toEqual([{ userId: 'nathan', name: 'Nathan Hall', own: expect.objectContaining({ kind: 'assigned', assignmentId: 'a2', from: '2026-08-20', undoable: false }), team: [], missingTeam: [] }])
  })

  it('Closer Manager: team override only, 1%, Nathan holds it', () => {
    const c = card('closermgr')
    expect(c.teamOnly).toBe(true)
    expect(c.lines).toEqual([])
    expect(c.team).toEqual([{ lane: 'closer', ratePercent: 1, next: null, change: null }])
    expect(c.people.map((p) => [p.name, p.own, p.team.map((t) => t.assignmentId)])).toEqual([['Nathan Hall', null, ['o1']]])
  })

  it('Closer lists Cam (assigned) AND the people the role default puts on it (Tim, Travis)', () => {
    const c = card('closer')
    expect(c.people.map((p) => [p.name, p.own?.kind])).toEqual([['Cam Hill', 'assigned'], ['Tim Joyce', 'default'], ['Travis Nelson', 'default']])
    expect(c.defaultFor).toEqual(['sales_rep'])
  })

  it('FM 2.0 is turned off but still the canvasser default, paying Jason: flagged, data untouched', () => {
    expect(card('fm2').people.map((p) => p.name)).toEqual(['Jason W'])
    expect(inactiveDefaultWarnings(PLANS, DEFAULTS, TODAY)).toEqual([
      { role: 'canvasser', planId: 'fm2', planName: 'FM 2.0' },
      { role: 'setter', planId: 'setter', planName: 'Setter' },
    ])
    // A test account is never on a default.
    expect(card('setter').people).toEqual([])
  })

  it('a plan that started today shows as current; the hybrid reads in plain parts', () => {
    expect(card('sfm').people[0].own).toMatchObject({ kind: 'assigned', scheduled: false, from: TODAY })
    expect(describeOwnPay(PLANS.find((p) => p.id === 'call')!)).toEqual([
      { label: 'Hourly', value: '$5 an hour' },
      { label: 'Per unit', value: '$10 per sit' },
      { label: 'Per unit', value: '$5 per sale' },
    ])
    expect(describeOwnPay(PLANS.find((p) => p.id === 'setter')!)).toContainEqual({ label: 'Bonus', value: '$500 at 20 – 300 sits a month' })
  })

  it('a later team override change shows as "next"', () => {
    const lanes = teamLanes('closermgr', [...VERSIONS, { comp_plan_id: 'closermgr', lane: 'closer', override_percent: 1.5, effective_from: '2027-01-01' }], TODAY)
    expect(lanes).toEqual([{ lane: 'closer', ratePercent: 1, next: { ratePercent: 1.5, from: '2027-01-01' }, change: null }])
  })
})

describe('pay parts: opening and saving a plan unchanged never makes a new pay version', () => {
  it.each(PLANS.map((p) => [p.name, p] as const))('%s round-trips byte-identical (pay columns and bonuses)', (_name, p) => {
    const team = teamLanes(p.id, VERSIONS, TODAY)
    const { parts, representable } = planToParts(p, team)
    expect(representable).toBe(true)
    const body = partsToPlanBody(parts, p)
    if (p.plan_purpose === 'management_overlay') {
      expect(body.plan_purpose).toBe('management_overlay')
      return
    }
    const bonuses = bonusRowsToBody(bonusRowsFromPlan(p).length ? bonusRowsFromPlan(p) : null, p.volume_bonuses)
    expect(compPlanBodyChanged(p as unknown as Record<string, unknown>, { ...p, ...body, volume_bonuses: bonuses })).toBe(false)
  })

  it('a hybrid with one part left stays a hybrid (L2)', () => {
    const p = PLANS.find((x) => x.id === 'settingmgr')!
    expect(partsToPlanBody(planToParts(p, []).parts, p).plan_type).toBe('hybrid')
  })
})

describe('hourly on a hybrid: the plan-level rate is what payroll pays (L1)', () => {
  const crew = plan('crew', 'Crew', { plan_type: 'hybrid', hourly_rate: '20.00', hybrid_components: [{ rate: 18, type: 'hourly' }, { rate: 3, type: 'percentage' }] })
  it('the form shows the rate payroll pays', () => {
    expect(paidHourlyRate(crew)).toBe(20)
    expect(planToParts(crew, []).parts.hourly.rate).toBe('20')
    expect(describeOwnPay(crew)[0]).toEqual({ label: 'Hourly', value: '$20 an hour' })
  })
  it('unchanged = both stored fields kept; changed = both carry the new rate', () => {
    const { parts } = planToParts(crew, [])
    expect(compPlanBodyChanged(crew as unknown as Record<string, unknown>, { ...crew, ...partsToPlanBody(parts, crew) })).toBe(false)
    const changed = partsToPlanBody({ ...parts, hourly: { ...parts.hourly, rate: '22' } }, crew)
    expect(changed.hourly_rate).toBe(22)
    expect((changed.hybrid_components as Array<{ type: string; rate: number }>).find((c) => c.type === 'hourly')?.rate).toBe(22)
  })
  it('a stored hybrid with no plan-level rate keeps reading its part', () => {
    const call = PLANS.find((x) => x.id === 'call')!
    const { parts } = planToParts(call, [])
    const changed = partsToPlanBody({ ...parts, hourly: { ...parts.hourly, rate: '6' } }, call)
    expect(changed.hourly_rate).toBeNull()
    expect((changed.hybrid_components as Array<{ type: string; rate: number }>).find((c) => c.type === 'hourly')?.rate).toBe(6)
  })
})

describe('same-day undo and the missing team override', () => {
  it('a change that starts today and was made today can be undone; one made earlier cannot', () => {
    expect(canUndo({ effective_from: TODAY, created_on: TODAY }, TODAY)).toBe(true)
    expect(canUndo({ effective_from: TODAY, created_on: '2026-12-05' }, TODAY)).toBe(false)
    expect(canUndo({ effective_from: '2026-12-09', created_on: '2026-12-01' }, TODAY)).toBe(true)
    expect(canUndo({ effective_from: '2026-12-01', created_on: '2026-12-01' }, TODAY)).toBe(false)
  })

  const P2 = [...PLANS]
  const prim = [...PRIMARY, { id: 'a9', user_id: 'cam', comp_plan_id: 'salesmgr', effective_from: TODAY, effective_to: null, created_on: TODAY }]
  const vers = [...VERSIONS, { id: 'v9', comp_plan_id: 'salesmgr', lane: 'closer' as const, override_percent: 1, effective_from: TODAY, created_on: TODAY }]
  const build = (managersToday: Set<string>, lanesInUse: Array<'closer' | 'setter'> = ['closer']) =>
    buildPlanCards({ plans: P2, primary: prim, overlays: OVERLAYS, overlayVersions: vers, users: USERS, defaults: DEFAULTS, today: TODAY, managersToday, lanesInUse })
  const c = build(new Set(['cam', 'nathan']))
  const sm = c.active.find((x) => x.id === 'salesmgr')!

  it('today\u2019s rate change shows as undoable on the lane', () => {
    expect(sm.team).toEqual([{ lane: 'closer', ratePercent: 1, next: null, change: { versionId: 'v9', ratePercent: 1, from: TODAY } }])
  })
  it('someone put on the plan today is undoable; an assigned person with reports and no team override shows it missing', () => {
    const cam = sm.people.find((p) => p.userId === 'cam')!
    expect(cam.own).toMatchObject({ kind: 'assigned', undoable: true })
    expect(cam.missingTeam).toEqual(['closer'])
    expect(sm.people.find((p) => p.userId === 'nathan')!.missingTeam).toEqual(['closer'])
  })
  it('no "not added" without a direct report today, for role-default people, or for a lane the company does not use', () => {
    expect(build(new Set()).active.find((x) => x.id === 'salesmgr')!.people.every((p) => p.missingTeam.length === 0)).toBe(true)
    const withDefault = buildPlanCards({ plans: [plan('closer', 'Closer', { base_percentage: 7, applicable_roles: ['sales_rep'] })], primary: [], overlays: [], users: USERS, defaults: DEFAULTS, today: TODAY, managersToday: new Set(['tim', 'travis']), lanesInUse: ['closer'],
      overlayVersions: [{ id: 'vc', comp_plan_id: 'closer', lane: 'closer', override_percent: 1, effective_from: '2026-10-01' }] })
    expect(withDefault.active[0].people.every((p) => p.own?.kind === 'default' && p.missingTeam.length === 0)).toBe(true)
    const setterOnly = buildPlanCards({ plans: P2, primary: prim, overlays: OVERLAYS, users: USERS, defaults: DEFAULTS, today: TODAY, managersToday: new Set(['cam']), lanesInUse: ['closer'],
      overlayVersions: [{ id: 'vs', comp_plan_id: 'salesmgr', lane: 'setter', override_percent: 1, effective_from: '2026-10-01' }] })
    expect(setterOnly.active.find((x) => x.id === 'salesmgr')!.people.find((p) => p.userId === 'cam')!.missingTeam).toEqual([])
  })
})

describe('pay parts: every shape the engine pays can be made', () => {
  const P = (over: Partial<PayParts>): PayParts => ({ ...JSON.parse(JSON.stringify(EMPTY_PARTS)), ...over })
  it('single parts map to the plain plan types', () => {
    expect(partsToPlanBody(P({ ownPercent: { on: true, rate: '7' } }))).toMatchObject({ plan_type: 'percentage', base_percentage: 7 })
    expect(partsToPlanBody(P({ perSale: { on: true, amount: '250' } }))).toMatchObject({ plan_type: 'flat_rate', flat_amount: 250 })
    expect(partsToPlanBody(P({ perUnit: { on: true, rows: [{ rate: '25', unitType: 'square' }] } }))).toMatchObject({ plan_type: 'unit_based', unit_rate: 25, unit_type: 'square' })
    expect(partsToPlanBody(P({ bySize: { on: true, tiers: [{ min: '0', max: '10000', rate: '5' }, { min: '10001', max: '', rate: '7' }] } }))).toMatchObject({
      plan_type: 'tiered',
      tiers: [{ min: 0, max: 10000, rate: 5 }, { min: 10001, max: null, rate: 7 }],
    })
  })
  it('own % + team override = a primary plan (team % is saved as a rate version, not a plan column)', () => {
    const body = partsToPlanBody(P({ ownPercent: { on: true, rate: '7' }, team: { on: true, rate: '1', lanes: ['closer'] } }))
    expect(body).toMatchObject({ plan_purpose: 'primary', plan_type: 'percentage', base_percentage: 7 })
  })
  it('$ per sale + per unit = hybrid', () => {
    const body = partsToPlanBody(P({ perSale: { on: true, amount: '100' }, perUnit: { on: true, rows: [{ rate: '10', unitType: 'sit' }] } }))
    expect(body.hybrid_components).toEqual([{ type: 'flat_per_job', rate: 100 }, { type: 'per_unit', rate: 10, unit_type: 'sit' }])
  })
  it('says plainly what is missing', () => {
    expect(partsProblems(P({}))).toContain('Pick at least one thing this plan pays.')
    expect(partsProblems(P({ bySize: { on: true, tiers: [{ min: '0', max: '', rate: '5' }] }, hourly: { on: true, rate: '20' } }))).toContain('"Bigger sales pay more" cannot be mixed with other pay yet. Use one or the other.')
    expect(partsProblems(P({ team: { on: true, rate: '30', lanes: ['closer'] } }))).toContain('Team override cannot be over 25% (check for a typo).')
  })
  it('a shape the parts cannot show exactly is left alone', () => {
    const odd = plan('odd', 'Odd', { plan_type: 'hybrid', hybrid_components: [{ type: 'percentage', rate: 3 }, { type: 'percentage', rate: 2 }] })
    expect(planToParts(odd, []).representable).toBe(false)
  })
})

describe('stored rows are kept when they say the same thing', () => {
  it('a tier list in the database’s own key order is not a change', () => {
    const tiered = plan('t', 'Tiered', { plan_type: 'tiered', tiers: [{ max: 10000, min: 0, rate: 5 } as never, { max: null, min: 10001, rate: 7 } as never] })
    const { parts } = planToParts(tiered, [])
    const body = partsToPlanBody(parts, tiered)
    expect(body.tiers).toBe(tiered.tiers)
    expect(compPlanBodyChanged(tiered as unknown as Record<string, unknown>, { ...tiered, ...body })).toBe(false)
  })
  it('a real change is still a change', () => {
    expect(keepStoredIfSame([{ a: 1 }], [{ a: 2 }])).toEqual([{ a: 1 }])
  })
})

describe('shortDate', () => {
  it('is a pure calendar date (no zone shift), year only when not this year', () => {
    expect(shortDate('2026-03-08', TODAY)).toBe('Mar 8')
    expect(shortDate('2026-11-01', TODAY)).toBe('Nov 1')
    expect(shortDate('2027-01-02', TODAY)).toBe('Jan 2, 2027')
  })
})
