import {
  COMP_PLAN_ROLE_OPTIONS,
  compPlanRoleLabelFor,
  compPlanRoleOptionsFor,
  defaultApplicableRoles,
  isKnownCompPlanRole,
  readCompPlanRoleSetting,
} from '@/lib/comp-plan-roles'
import { readFileSync } from 'fs'
import { join } from 'path'

/** The original company's setting as migration 202612070040 writes it: exactly the list its screen showed before. */
function originalCompanySetting() {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612070040_comp_plans_one_section.sql'), 'utf8')
  const rows = Array.from(sql.matchAll(/jsonb_build_object\('role', '([a-z_]+)', 'label', '([^']+)'(?:, 'note', '([^']+)')?\)/g)).map((m) => ({
    role: m[1],
    label: m[2],
    ...(m[3] ? { note: m[3] } : {}),
  }))
  return readCompPlanRoleSetting({ compPlanRoles: { roles: rows, newPlanRoles: ['sales_rep'] } })
}

describe('comp plan role names are company data, not a code branch', () => {
  it('the original company sees exactly its old list once its setting is filled', () => {
    const setting = originalCompanySetting()
    for (const f of [{ canvassing: true, fieldCrews: false }, { canvassing: false, fieldCrews: true }]) {
      expect(compPlanRoleOptionsFor({ ...f, setting })).toEqual(COMP_PLAN_ROLE_OPTIONS)
    }
    expect(compPlanRoleLabelFor('canvasser', setting)).toBe('Field Marketer')
    expect(defaultApplicableRoles(setting)).toEqual(['sales_rep'])
  })

  it('a lawn company gets Field Tech and plain names, no ladder words', () => {
    const opts = compPlanRoleOptionsFor({ canvassing: false, fieldCrews: true })
    const roles = opts.map((o) => o.role)
    expect(roles[0]).toBe('field_tech')
    expect(roles).toEqual(expect.arrayContaining(['owner', 'admin', 'sales_rep', 'sales_manager', 'operations']))
    expect(roles).not.toContain('setter')
    expect(roles).not.toContain('canvasser')
    expect(roles).not.toContain('call_center')
    const text = JSON.stringify(opts)
    expect(text).not.toMatch(/ladder|rung|Field Marketer|alt slug/i)
    expect(opts.every((o) => !o.note)).toBe(true)
    expect(defaultApplicableRoles(null)).toEqual([])
  })

  it('no crews means no Field Tech; canvassing brings the door-knocking roles', () => {
    expect(compPlanRoleOptionsFor({ canvassing: false, fieldCrews: false }).map((o) => o.role)).not.toContain('field_tech')
    const roles = compPlanRoleOptionsFor({ canvassing: true, fieldCrews: false }).map((o) => o.role)
    expect(roles).toEqual(expect.arrayContaining(['setter', 'canvasser']))
    expect(compPlanRoleLabelFor('canvasser')).toBe('Canvasser')
  })

  it('a bad setting reads as none', () => {
    expect(readCompPlanRoleSetting(null)).toBeNull()
    expect(readCompPlanRoleSetting({ compPlanRoles: 'x' })).toBeNull()
    const s = readCompPlanRoleSetting({ compPlanRoles: { roles: [{ role: 'sales_rep' }, { role: 'admin', label: 'Boss' }], newPlanRoles: [3, 'admin'] } })
    expect(s?.roles).toEqual([{ role: 'admin', label: 'Boss', note: null }])
    expect(s?.newPlanRoles).toEqual(['admin'])
  })

  it('defaults accept any role a company can offer', () => {
    expect(isKnownCompPlanRole('field_tech')).toBe(true)
    expect(isKnownCompPlanRole('canvasser')).toBe(true)
    expect(isKnownCompPlanRole('made_up')).toBe(false)
  })

  it('the comp plans screen has no original-company branch left', () => {
    for (const f of ['app/admin/comp-plans/CompPlansClient.tsx', 'app/admin/comp-plans/page.tsx', 'lib/comp-plan-roles.ts', 'components/admin/comp-plans/PlanEditor.tsx', 'components/admin/comp-plans/PeopleSheets.tsx']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8')
      expect(src).not.toMatch(/\boriginal\b|usesOriginalCompanyAssets/)
    }
  })
})
