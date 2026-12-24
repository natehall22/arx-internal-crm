/** @jest-environment node */
/** GET /api/needs-you/fix (row): "gone from the list" means fixed only when every read answered. */
import { NextRequest } from 'next/server'

const state = { rows: [] as Array<{ key: string; action?: { href: string } }>, partial: false }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'owner' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/needs-doing', () => ({ resolveTodayViewer: async () => ({ kind: 'owner' }) }))
jest.mock('@/lib/needs-fix-server', () => ({ loadJobFixState: async () => null }))
jest.mock('@/lib/today-needs-server', () => ({ loadTodayNeeds: async () => ({ needs: { rows: state.rows, upcoming: [], partial: state.partial } }) }))

import { GET } from '@/app/api/needs-you/fix/route'

const ask = () => GET(new NextRequest('https://x.test/api/needs-you/fix?row=waiting%3An1&at=waiting%3An1'))

describe('a failed read never says fixed', () => {
  it('missing row, everything read: nothing still open', async () => {
    Object.assign(state, { rows: [], partial: false })
    const res = await ask()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ open: [], checked: ['waiting:n1'] })
  })
  it('missing row, a read failed: could not check', async () => {
    Object.assign(state, { rows: [], partial: true })
    expect((await ask()).status).toBe(503)
  })
})
