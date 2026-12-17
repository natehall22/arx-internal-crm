/** /signing is no longer in the menu; the page itself keeps the old menu entry's who (and never a field role). */
import SigningPage from '@/app/signing/page'

class Redirected extends Error {}
jest.mock('next/navigation', () => ({ redirect: (to: string) => { throw Object.assign(new Redirected(to), { to }) } }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/auth', () => ({ requireAuth: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'sales_rep', custom_role_id: null } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/count-motion-server', () => ({ motionStartFor: () => ({}) }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn() }))
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: jest.fn(),
  effectiveHasPermission: (r: { fullAccess: boolean; permissionNames: Set<string> }, p: string) => r.fullAccess || r.permissionNames.has(p),
}))
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'

const as = (barred: boolean, names: string[]) => {
  ;(resolveSalesDocAccessBarred as jest.Mock).mockResolvedValue(barred)
  ;(resolveEffectivePermissionNames as jest.Mock).mockResolvedValue({ fullAccess: false, permissionNames: new Set(names) })
}
const to = async () => SigningPage({ searchParams: {} }).then(() => null, (e) => (e as { to?: string }).to ?? 'error')

describe('/signing page gate', () => {
  it('a field role (barred from sales documents) goes to Today even with a contracts permission', async () => {
    as(true, ['contracts:view', 'contracts:send'])
    expect(await to()).toBe('/today')
  })
  it('someone with no contracts permission goes to Today', async () => {
    as(false, ['customers:view'])
    expect(await to()).toBe('/today')
  })
  it('teams:manage alone does not open it (Settings -> Forms is only offered with contracts:send too)', async () => {
    as(false, ['teams:manage'])
    expect(await to()).toBe('/today')
  })
  it.each([['contracts:view'], ['contracts:send']])('%s opens it', async (p) => {
    as(false, [p])
    expect(await to()).toBeNull()
  })
})
