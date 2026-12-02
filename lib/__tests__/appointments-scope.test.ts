jest.mock('@/lib/permissions', () => ({ resolveCanReassignAppointment: async () => false }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => ({ permissionNames: new Set<string>() }) }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: () => ({ limited: false }), filterByLeadScope: async (_a: unknown, _o: unknown, _s: unknown, rows: unknown[]) => rows }))

import { appointmentVisibility } from '@/lib/appointments-scope'

// A fake admin client that serves one custom role row.
const admin = (role: { name: string; display_name: string | null } | null) => ({
  from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: role }) }) }) }) }),
}) as never
const orFilter = (vis: { apply: (q: any) => unknown }) => {
  let got = ''
  vis.apply({ or: (f: string) => { got = f; return {} } })
  return got
}

describe('appointmentVisibility: one answer for the list and the ticker', () => {
  // requireAuthApi's profile has custom_role_id but NO joined custom_role; the list route's profile has the join. Both must agree.
  const bare = { org_id: 'o1', role: 'setter', custom_role_id: 'cr1' }
  const joined = { ...bare, custom_role: { name: 'Inside Sales', display_name: null } }

  it('a setter on an inside-sales custom role sees insurance calls whichever profile shape the caller has', async () => {
    const a = await appointmentVisibility(admin({ name: 'Inside Sales', display_name: null }), 'u1', bare)
    const b = await appointmentVisibility(admin(null), 'u1', joined)
    expect(orFilter(a)).toContain('appointment_type.eq.insurance_call')
    expect(orFilter(a)).toBe(orFilter(b))
  })
  it('an ordinary custom role, or a failed read, adds nothing', async () => {
    expect(orFilter(await appointmentVisibility(admin({ name: 'Field Helper', display_name: null }), 'u1', bare))).not.toContain('insurance_call')
    expect(orFilter(await appointmentVisibility(admin(null), 'u1', bare))).not.toContain('insurance_call')
  })
})
