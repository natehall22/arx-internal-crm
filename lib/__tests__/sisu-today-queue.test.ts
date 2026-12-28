/**
 * Re-review L-a: the owner's Today list shows contest / heat cash lines waiting for owner approval (only an owner
 * approves them, and a pending one holds the old week lock).
 */
let mockOff = ''
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async (_o: string, f: string) => f !== mockOff }))
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { loadSisuOwnerQueue } from '@/lib/today'

test('pending Sisu cash lines show as one owner item; approved ones and other bonus types do not', async () => {
  const db = createFakeDb({
    sisu_contests: [],
    sisu_contest_entrants: [],
    spiff_achievements: [],
    sisu_prize_redemptions: [],
    users: [],
    payroll_bonus_lines: [
      { id: 'a', org_id: 'o', bonus_type: 'sisu_contest', status: 'pending_approval' },
      { id: 'b', org_id: 'o', bonus_type: 'sisu_heat', status: 'pending_approval' },
      { id: 'c', org_id: 'o', bonus_type: 'sisu_heat', status: 'approved' },
      { id: 'd', org_id: 'o', bonus_type: 'manual', status: 'pending_approval' },
      { id: 'e', org_id: 'other', bonus_type: 'sisu_heat', status: 'pending_approval' },
    ],
  })
  const q = await loadSisuOwnerQueue(db.client, 'o')
  expect(q.count).toBe(2)
  expect(q.items[0]).toMatchObject({ id: 'sisu-cash-lines', title: '2 contest / heat cash lines waiting for your approval', href: '/admin/bonuses' })
})

test('payroll off: no cash rows at all (nobody could approve them), the rest of the queue stays', async () => {
  const seed = () => createFakeDb({
    sisu_contests: [{ id: 'c1', org_id: 'o', name: 'Blitz', status: 'settled', cash_waiting_at: '2026-12-20T00:00:00Z' }],
    sisu_contest_entrants: [], spiff_achievements: [], users: [], payroll_bonus_lines: [{ id: 'a', org_id: 'o', bonus_type: 'sisu_contest', status: 'pending_approval' }],
    sisu_prize_redemptions: [{ id: 'r1', org_id: 'o', status: 'requested' }],
  })
  expect((await loadSisuOwnerQueue(seed().client, 'o')).items.map((i) => i.id).sort()).toEqual(['cash-c1', 'sisu-cash-lines', 'sisu-requests'])
  mockOff = 'payroll'
  const q = await loadSisuOwnerQueue(seed().client, 'o')
  mockOff = ''
  expect([q.count, q.items.map((i) => i.id)]).toEqual([1, ['sisu-requests']])
})
