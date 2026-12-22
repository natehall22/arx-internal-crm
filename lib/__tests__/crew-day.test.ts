/** @jest-environment node */
const merge = jest.fn(async (..._a: unknown[]) => ({ error: null }))
let owner = true
jest.mock('@/lib/org-settings', () => ({ mergeOrgSettings: (...a: unknown[]) => merge(...a) }))
jest.mock('@/lib/super-admin', () => ({ isSuperAdmin: () => owner }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u', org_id: 'o', role: 'admin' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))

import { PUT } from '@/app/api/admin/crew-day/route'
import { readCrewDayHours, readWeekStartDay } from '@/lib/crew-day'

const put = (hours: unknown) => PUT(new Request('http://x/api/admin/crew-day', { method: 'PUT', body: JSON.stringify({ hours }) }) as never)

it('reads 8 unless a usable value is stored', () => {
  expect([undefined, {}, { crewDayHours: 0 }, { crewDayHours: '10' }, { crewDayHours: 10 }, { crewDayHours: 7.5 }].map(readCrewDayHours)).toEqual([8, 8, 8, 8, 10, 7.5])
})

it('only an owner saves, only a real number of hours, as one key under scheduling', async () => {
  owner = false
  expect((await put(10)).status).toBe(403)
  owner = true
  for (const bad of [0, 25, 'ten', null]) expect((await put(bad)).status).toBe(400)
  expect(merge).not.toHaveBeenCalled()
  expect((await put(10)).status).toBe(200)
  expect(merge).toHaveBeenCalledWith({}, 'o', { crewDayHours: 10 }, { path: ['scheduling'] })
})

it('the schedule week starts Monday unless a weekday 0-6 is stored, and saves on its own key', async () => {
  expect([undefined, {}, { weekStartDay: 7 }, { weekStartDay: '0' }, { weekStartDay: 0 }, { weekStartDay: 4 }].map(readWeekStartDay)).toEqual([1, 1, 1, 1, 0, 4])
  merge.mockClear()
  const send = (b: unknown) => PUT(new Request('http://x/api/admin/crew-day', { method: 'PUT', body: JSON.stringify(b) }) as never)
  for (const bad of [{ weekStartDay: 7 }, { weekStartDay: 'Mon' }, {}]) expect((await send(bad)).status).toBe(400)
  expect(merge).not.toHaveBeenCalled()
  const res = await send({ weekStartDay: 0 })
  expect(await res.json()).toEqual({ ok: true, weekStartDay: 0 })
  expect(merge).toHaveBeenCalledWith({}, 'o', { weekStartDay: 0 }, { path: ['scheduling'] })
})
