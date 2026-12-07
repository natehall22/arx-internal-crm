/** @jest-environment jsdom */
import { getCompPlanPayabilityWarnings, hasBlockingCompPlanWarning } from '@/lib/comp-plan-payability'
import { EMPTY_PARTS, partsProblems, partsToPlanBody, type PayParts } from '@/lib/comp-plan-cards'
import { compPlanRoleOptionsFor } from '@/lib/comp-plan-roles'
import { resolveOrgFeatures } from '@/lib/org-features'
import { hasFieldCrews } from '@/lib/role-presets'
import { laneWords } from '@/components/admin/comp-plans/PlanEditor'

const lawnFeatures = resolveOrgFeatures({ profile: { id: 'lawn_landscape', version: 7 } })
const parts = (over: Partial<PayParts>): PayParts => ({ ...JSON.parse(JSON.stringify(EMPTY_PARTS)), ...over })

describe('lawn_landscape company: hourly crew + commission salesperson + team override', () => {
  const ctx = { canvassing: lawnFeatures.canvassing, fieldCrews: hasFieldCrews(lawnFeatures) }

  it('has no door knocking but has crews', () => {
    expect(ctx.canvassing).toBe(false)
    expect(ctx.fieldCrews).toBe(true)
  })

  it('Who it is for offers crew, sales and office roles by plain name', () => {
    const opts = compPlanRoleOptionsFor(ctx)
    const roles = opts.map((o) => o.role)
    expect(roles).toEqual(expect.arrayContaining(['field_tech', 'sales_rep', 'sales_manager', 'admin', 'owner']))
    expect(roles).not.toContain('setter')
    expect(opts.map((o) => o.label).join('|')).toMatch(/Salesperson/)
  })

  it('Hourly crew plan: an hourly plan, payable', () => {
    const body = partsToPlanBody(parts({ hourly: { on: true, rate: '22' } }))
    expect(body).toMatchObject({ plan_purpose: 'primary', plan_type: 'hourly', hourly_rate: 22 })
    expect(hasBlockingCompPlanWarning(getCompPlanPayabilityWarnings({ plan_type: 'hourly', hourly_rate: '22' }))).toBe(false)
  })

  it('Hourly WITH commission on one plan: a hybrid the engine already pays (hours × rate, % per sale)', () => {
    const body = partsToPlanBody(parts({ hourly: { on: true, rate: '18' }, ownPercent: { on: true, rate: '3' } }))
    expect(body.plan_type).toBe('hybrid')
    expect(body.hybrid_components).toEqual([{ type: 'hourly', rate: 18 }, { type: 'percentage', rate: 3 }])
    expect(body.hourly_rate).toBe(18)
  })

  it('Team override without door knocking reads as the team’s sales', () => {
    expect(laneWords('closer', false)).toBe('their team’s sales')
    expect(partsProblems(parts({ team: { on: true, rate: '1', lanes: ['closer'] } }))).toEqual([])
    expect(partsToPlanBody(parts({ team: { on: true, rate: '1', lanes: ['closer'] } }))).toMatchObject({ plan_purpose: 'management_overlay', base_percentage: 1 })
  })
})
