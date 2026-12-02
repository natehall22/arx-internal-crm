/** @jest-environment node */
// The pre-push hook is tested in ci-required-checks.test.ts (one home for the hook).
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { lockMoneyPermissions } from '@/lib/money-permission-guard'

describe('only an owner changes money permissions', () => {
  const money = new Set(['m1', 'm2'])
  it('an owner list is used as sent', () => {
    expect(lockMoneyPermissions(['a', 'm1'], ['m2'], money, true)).toEqual(['a', 'm1'])
  })
  it('anyone else cannot add or remove them: requested money ids are dropped and existing ones kept', () => {
    expect(lockMoneyPermissions(['a', 'm1'], ['m2'], money, false).sort()).toEqual(['a', 'm2'])
    expect(lockMoneyPermissions([], ['m1', 'm2'], money, false).sort()).toEqual(['m1', 'm2'])
    expect(lockMoneyPermissions(['a'], [], money, false)).toEqual(['a'])
  })
})

describe('job billing check', () => {
  const fake = (rows: { denied?: string[]; names?: string[]; full?: boolean; label?: string }) =>
    ({
      from: (t: string) => {
        const api: any = { select: () => api, eq: () => api, in: () => api, maybeSingle: async () => ({ data: t === 'custom_roles' ? { name: rows.label ?? 'x', display_name: null } : null }), single: async () => ({ data: null }), then: undefined }
        if (t === 'permission_denials') return { select: () => ({ eq: async () => ({ data: (rows.denied ?? []).map((permission_name) => ({ permission_name })), error: null }) }) }
        if (t === 'user_permissions') return { select: () => ({ eq: async () => ({ data: (rows.names ?? []).map((name) => ({ permission: { name } })) }) }) }
        if (t === 'role_permissions') return { select: () => ({ eq: async () => ({ data: (rows.names ?? []).map((name) => ({ permission: { name } })) }) }) }
        return api
      },
    }) as never
  it('admin passes; an owner OFF switch beats full access AND the finance_admin label', async () => {
    expect(await callerCanAccessJobBilling(fake({}), { id: 'u', role: 'admin' })).toBe(true)
    expect(await callerCanAccessJobBilling(fake({ denied: ['money:record'] }), { id: 'u', role: 'admin' })).toBe(false)
    expect(await callerCanAccessJobBilling(fake({ denied: ['money:record'], label: 'finance_admin' }), { id: 'u', role: 'custom', custom_role_id: 'cr' })).toBe(false)
  })
  it('operations passes by default; a closer does not', async () => {
    expect(await callerCanAccessJobBilling(fake({}), { id: 'u', role: 'operations' })).toBe(true)
    expect(await callerCanAccessJobBilling(fake({}), { id: 'u', role: 'sales_rep' })).toBe(false)
    expect(await callerCanAccessJobBilling(fake({}), { id: 'u', role: 'regional_manager' })).toBe(false)
  })
})
