/** @jest-environment jsdom */
import { render } from '@testing-library/react'
import ManagerOverrideCard from '@/components/admin/ManagerOverrideCard'
import { resolveOrgFeatures } from '@/lib/org-features'
import { hasFieldCrews } from '@/lib/role-presets'
import { getCompPlanPayabilityWarnings, hasBlockingCompPlanWarning } from '@/lib/comp-plan-payability'
import { assignablePlans, compPlanRoleOptionsFor, showBonusTiersSection } from '@/lib/comp-plan-roles'

const lawnFeatures = resolveOrgFeatures({ profile: { id: 'lawn_landscape', version: 7 } })
const props = {
  assignments: [], versions: [], managerAssignments: [], users: [], today: '2026-12-01',
  hasActiveOverlayPlan: false, onAssign: () => {}, onCreateOverlayPlan: () => {},
}

describe('lawn_landscape company: hourly crew + commission salesperson + manager override', () => {
  const ctx = { original: false, canvassing: lawnFeatures.canvassing, fieldCrews: hasFieldCrews(lawnFeatures) }

  it('has no door knocking but has crews', () => {
    expect(ctx.canvassing).toBe(false)
    expect(ctx.fieldCrews).toBe(true)
  })

  it('Applies to offers crew, sales and office roles by plain name', () => {
    const opts = compPlanRoleOptionsFor(ctx)
    const roles = opts.map((o) => o.role)
    expect(roles).toEqual(expect.arrayContaining(['field_tech', 'sales_rep', 'sales_manager', 'admin', 'owner']))
    expect(roles).not.toContain('setter')
    expect(opts.map((o) => o.label).join('|')).toMatch(/Salesperson/)
  })

  it('Hourly plan (crew): payable, no tiers section, and assignable to an admin with no roles ticked', () => {
    const hourly = { plan_type: 'hourly', hourly_rate: '22' }
    expect(hasBlockingCompPlanWarning(getCompPlanPayabilityWarnings(hourly))).toBe(false)
    expect(showBonusTiersSection({ planType: 'hourly', hasTiers: false, original: false })).toBe(false)
    const plans = [{ name: 'Landscaping Crew', is_active: true, plan_purpose: 'primary', applicable_roles: [] as string[] }]
    expect(assignablePlans(plans, 'admin').map((p) => p.plan.name)).toEqual(['Landscaping Crew'])
    expect(assignablePlans(plans, 'field_tech')[0].note).toBeNull()
  })

  it('Commission % plan (salesperson): payable, keeps bonus tiers, sorts first for sales_rep', () => {
    expect(hasBlockingCompPlanWarning(getCompPlanPayabilityWarnings({ plan_type: 'percentage', base_percentage: '5' }))).toBe(false)
    expect(showBonusTiersSection({ planType: 'percentage', hasTiers: false, original: false })).toBe(true)
    const plans = [
      { name: 'Crew', is_active: true, plan_purpose: 'primary', applicable_roles: [] as string[] },
      { name: 'Sales 5%', is_active: true, plan_purpose: 'primary', applicable_roles: ['sales_rep'] },
    ]
    expect(assignablePlans(plans, 'sales_rep').map((p) => p.plan.name)).toEqual(['Sales 5%', 'Crew'])
  })

  it('Manager override: only the sales lane, called Sales production', () => {
    const html = render(<ManagerOverrideCard {...props} setterLane={false} original={false} />).container.innerHTML
    expect(html).toContain('Sales production')
    expect(html).not.toMatch(/Setter production|Closer production/)
  })

  it('Manager override for the original company is unchanged (both lanes, Closer wording)', () => {
    const html = render(<ManagerOverrideCard {...props} />).container.innerHTML
    expect(html).toContain('Setter production')
    expect(html).toContain('Closer production')
  })
})
