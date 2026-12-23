/** @jest-environment node */
/**
 * The shell around the Directory for field roles (the real permission resolver and the real menu): no job board, schedule, billing,
 * payroll, pricebook or reports-on-money pages, whatever was granted to them.
 */
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { menuGroups, visibleNav } from '@/lib/nav-config'
import { navContextFor } from '@/lib/nav-context'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const FORBIDDEN = /^\/(ops|projects|billing|pricebook|builders|customers|inventory|opportunities)(\/|$)|^\/admin/

async function pages(role: string, extra: string[] = []) {
  const db = createFakeDb({ user_permissions: extra.map((name) => ({ user_id: 'u', permission: { name } })), permission_denials: [] })
  const r = await resolveEffectivePermissionNames(db.client as never, 'u', { role })
  const nav = visibleNav(navContextFor({ role, superAdmin: false, fullAccess: r.fullAccess, permissionNames: r.permissionNames, permsReady: true, payWeek: true, features: { canvassing: true, incentives: true, projectTools: true, quoteApproval: true, timeTracking: true, equipment: true, inventory: true } as never }))
  return menuGroups(nav).flatMap((g) => g.items.map((i) => i.href))
}

it.each(['setter', 'canvasser', 'call_center', 'inside_sales', 'field_tech'])('%s: no production or money pages, granted or not', async (role) => {
  for (const extra of [[], ['jobs:view', 'jobs:edit', 'ops:dashboard:view', 'money:record', 'admin:full']]) {
    const shown = await pages(role, extra)
    expect(shown).toContain('/team')
    expect(shown.filter((p) => FORBIDDEN.test(p))).toEqual([])
  }
})

it('the check is not empty: an owner does see them', async () => {
  expect((await pages('admin')).filter((p) => FORBIDDEN.test(p)).length).toBeGreaterThan(3)
})
