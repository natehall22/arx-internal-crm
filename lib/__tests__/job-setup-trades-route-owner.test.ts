/** @jest-environment node */
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ profile: { id: 'u1', org_id: 'o1', role: 'admin' } })) }))
jest.mock('@/lib/super-admin', () => ({ isSuperAdmin: jest.fn(() => false) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn(() => ({})) }))
const save = jest.fn()
jest.mock('@/lib/org-trades-admin', () => ({ saveOrgTradeChange: (...a: unknown[]) => save(...a) }))

import { POST } from '@/app/api/admin/job-setup/trades/route'

it('a non-owner POST gets 403 and nothing is written', async () => {
  const res = await POST(new Request('http://x/api/admin/job-setup/trades', { method: 'POST', body: JSON.stringify({ action: 'add', label: 'Pool care' }) }))
  expect(res.status).toBe(403)
  expect(save).not.toHaveBeenCalled()
})
