import {
  COMP_PLAN_ROLE_OPTIONS,
  compPlanRoleLabelFor,
  compPlanRoleOptionsFor,
  showBonusTiersSection,
} from '@/lib/comp-plan-roles'
import { readFileSync } from 'fs'
import { join } from 'path'

describe('comp plan role options', () => {
  it('original company keeps the published ladder list exactly', () => {
    for (const f of [{ canvassing: true, fieldCrews: false }, { canvassing: false, fieldCrews: true }]) {
      expect(compPlanRoleOptionsFor({ original: true, ...f })).toBe(COMP_PLAN_ROLE_OPTIONS)
    }
    expect(compPlanRoleLabelFor('canvasser', true)).toBe('Field Marketer')
  })

  it('a lawn company gets Field Tech and plain names, no ladder words', () => {
    const opts = compPlanRoleOptionsFor({ original: false, canvassing: false, fieldCrews: true })
    const roles = opts.map((o) => o.role)
    expect(roles[0]).toBe('field_tech')
    expect(roles).toEqual(expect.arrayContaining(['owner', 'admin', 'sales_rep', 'sales_manager', 'operations']))
    expect(roles).not.toContain('setter')
    expect(roles).not.toContain('canvasser')
    expect(roles).not.toContain('call_center')
    const text = JSON.stringify(opts)
    expect(text).not.toMatch(/ladder|rung|Field Marketer|alt slug/i)
    expect(opts.every((o) => !o.note)).toBe(true)
  })

  it('no crews means no Field Tech; canvassing brings the door-knocking roles', () => {
    expect(compPlanRoleOptionsFor({ original: false, canvassing: false, fieldCrews: false }).map((o) => o.role)).not.toContain('field_tech')
    const roles = compPlanRoleOptionsFor({ original: false, canvassing: true, fieldCrews: false }).map((o) => o.role)
    expect(roles).toEqual(expect.arrayContaining(['setter', 'canvasser']))
    expect(compPlanRoleLabelFor('canvasser', false)).toBe('Canvasser')
  })
})

describe('bonus tiers visibility', () => {
  it('hidden on hourly plans unless tiers are already saved', () => {
    expect(showBonusTiersSection({ planType: 'hourly', hasTiers: false })).toBe(false)
    expect(showBonusTiersSection({ planType: 'hourly', hasTiers: true })).toBe(true)
  })
  it('commission plans keep them for every company', () => {
    expect(showBonusTiersSection({ planType: 'percentage', hasTiers: false })).toBe(true)
  })
})

describe('comp plans screen copy is gated', () => {
  const src = readFileSync(join(process.cwd(), 'app/admin/comp-plans/CompPlansClient.tsx'), 'utf8')
  it('ARX-only sentences sit behind the original flag', () => {
    expect(src).toMatch(/\{original && \(\s*<div className="rounded-lg border border-gray-200 bg-gray-50 p-3">/)
    expect(src).toMatch(/\{original \?\s*\(\s*<p[^>]*>\s*Labels are the published ladder rungs/)
    expect(src).toMatch(/\{original\s*\?\s*'This is the place to document how someone moves between ladder rungs/)
  })
})

import { assignablePlans } from '@/lib/comp-plan-roles'

describe('assign dropdown', () => {
  const plan = (name: string, roles: string[], over: object = {}) => ({ name, applicable_roles: roles, is_active: true, plan_purpose: 'primary', ...over })
  it('lists every active primary plan; a plan with no roles is for anyone', () => {
    const out = assignablePlans([plan('Crew', []), plan('Closer', ['sales_rep']), plan('Off', [], { is_active: false }), plan('Mgr', [], { plan_purpose: 'management_overlay' })], 'admin')
    expect(out.map((o) => o.plan.name)).toEqual(['Crew', 'Closer'])
    expect(out.find((o) => o.plan.name === 'Closer')?.note).toEqual(['sales_rep'])
    expect(out.find((o) => o.plan.name === 'Crew')?.note).toBeNull()
  })
  it('plans tagged for the role sort first', () => {
    const out = assignablePlans([plan('A open', []), plan('B other', ['setter']), plan('C mine', ['field_tech'])], 'field_tech')
    expect(out.map((o) => o.plan.name)).toEqual(['C mine', 'A open', 'B other'])
  })
})
