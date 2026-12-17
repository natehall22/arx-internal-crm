/** The REAL listSigningRequests with waitingOnly: the filter runs in the query (before the page cap). */
import { listSigningRequests } from '@/lib/signing/requests/list'

function fakeAdmin() {
  const calls: Array<[string, ...unknown[]]> = []
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'or', 'in']) chain[m] = (...a: unknown[]) => { calls.push([m, ...a]); return chain }
  chain.then = (res: (v: unknown) => unknown) => res({ data: [], error: null })
  return { admin: { from: () => chain } as never, calls }
}

it('waitingOnly asks for pending, not-expired rows inside the query; without it there is no status filter', async () => {
  const now = Date.parse('2026-12-17T12:00:00Z')
  const a = fakeAdmin()
  await listSigningRequests(a.admin, { orgId: 'o1', userId: 'u1', seeAll: true, waitingOnly: true, now })
  expect(a.calls).toContainEqual(['eq', 'status', 'pending'])
  expect(a.calls).toContainEqual(['or', 'expires_at.is.null,expires_at.gte.2026-12-17T12:00:00.000Z'])
  expect(a.calls).toContainEqual(['eq', 'org_id', 'o1'])
  const b = fakeAdmin()
  await listSigningRequests(b.admin, { orgId: 'o1', userId: 'u1', seeAll: false })
  expect(b.calls.some((c) => c[0] === 'eq' && c[1] === 'status')).toBe(false)
  expect(b.calls).toContainEqual(['eq', 'created_by', 'u1'])
})
