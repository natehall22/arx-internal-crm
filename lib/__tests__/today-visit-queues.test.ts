/** @jest-environment node */
/** loadServiceVisitQueues keeps an empty 'todays-visits' (the tile reads 0); visibleVisitQueues drops it from card lists. */
const mockLoadVisits = jest.fn()
jest.mock('@/lib/service-plans-db', () => ({ loadVisits: (...a: unknown[]) => mockLoadVisits(...a) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

import { loadServiceVisitQueues, visibleVisitQueues } from '@/lib/today'

const visit = (status: string) => ({ id: 'v1', status, subId: 's1', subName: 'Crew A', userId: null, userName: null, planName: 'Mow', scheduledDate: '2026-12-17', skipReason: null, workOrderNumber: null })

describe('loadServiceVisitQueues', () => {
  beforeEach(() => mockLoadVisits.mockReset())
  it('empty day: todays-visits is still returned with count 0 (tile shows 0), but gets no card', async () => {
    mockLoadVisits.mockResolvedValue([])
    const qs = await loadServiceVisitQueues({} as never, 'o1', new Date('2026-12-17T15:00:00Z'))
    expect(qs.find((q) => q.id === 'todays-visits')?.count).toBe(0)
    expect(visibleVisitQueues(qs)).toEqual([])
  })
  it('a day with visits: unchanged, card shown', async () => {
    mockLoadVisits.mockResolvedValueOnce([visit('scheduled')]).mockResolvedValueOnce([])
    const qs = await loadServiceVisitQueues({} as never, 'o1', new Date('2026-12-17T15:00:00Z'))
    expect(visibleVisitQueues(qs).map((q) => [q.id, q.count])).toEqual([['todays-visits', 1]])
  })
  it('a failed load throws (callers turn that into no queue, so the tile reads —)', async () => {
    mockLoadVisits.mockRejectedValue(new Error('down'))
    await expect(loadServiceVisitQueues({} as never, 'o1')).rejects.toThrow('down')
  })
})
