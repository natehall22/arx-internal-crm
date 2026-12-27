/**
 * @jest-environment node
 */
/** The Customer File's waiting-quote row: a date only when a send was recorded, and days on the company's calendar. */
let mockRows: Record<string, unknown[]> = {}
jest.mock('@/lib/cron-orgs', () => ({ ...jest.requireActual('@/lib/cron-orgs'), loadOrgTimeZone: async () => 'America/New_York' }))

import { loadRecordNeeds } from '@/lib/needs-doing'

const admin = {
  from: (table: string) => {
    const chain: unknown = new Proxy({}, {
      get: (_t, key: string) => {
        if (key === 'then') return (res: (v: unknown) => unknown) => Promise.resolve({ data: mockRows[table] ?? [], error: null }).then(res)
        return () => chain
      },
    })
    return chain
  },
} as never

const detail = async (quote: object, now: string, links: unknown[] = []) => {
  mockRows = { proposals: [{ id: 'p1', proposal_number: 'P-1', sent_at: null, pdf_generated_at: null, created_at: '2026-11-03T15:00:00Z', opportunity_id: null, ...quote }], quote_links: links }
  const { items } = await loadRecordNeeds(admin, 'o', { id: 'u', fieldRole: false, money: false, reminders: false, quote: { word: 'Quote', byApproval: true } }, { customerId: 'c', dealId: 'd', jobId: null }, new Date(now))
  return items.find((i) => i.kind === 'proposal')!.detail
}

it('no recorded send: how long it has waited, and no date', async () => {
  expect(await detail({}, '2026-12-26T15:00:00Z')).toBe('Waiting 53 days')
  expect(await detail({ created_at: '2026-12-26T14:00:00Z' }, '2026-12-26T15:00:00Z')).toBe('Waiting since today')
})
it('9pm Eastern is still that day, for the date and for the count', async () => {
  expect(await detail({ sent_at: '2026-12-21T02:00:00Z' }, '2026-12-26T15:00:00Z')).toBe('Sent Dec 20, 6 days ago')
  expect(await detail({ sent_at: '2026-12-21T02:00:00Z' }, '2026-12-21T04:00:00Z')).toBe('Sent today')
})
it('across both clock changes', async () => {
  expect(await detail({ sent_at: '2026-11-01T03:30:00Z' }, '2026-11-02T04:30:00Z')).toBe('Sent Oct 31, 1 day ago')
  expect(await detail({ sent_at: '2027-03-14T04:30:00Z' }, '2027-03-15T03:30:00Z')).toBe('Sent Mar 13, 1 day ago')
})
it('sent again later: first sent', async () => {
  expect(await detail({ sent_at: '2026-12-20T15:00:00Z' }, '2026-12-26T15:00:00Z', [{ proposal_id: 'p1', sent_at: '2026-12-23T15:00:00Z' }])).toBe('First sent Dec 20, 6 days ago')
})
