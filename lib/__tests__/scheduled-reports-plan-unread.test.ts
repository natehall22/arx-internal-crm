/** @jest-environment node */
/** Emailed reports: "the plan could not be read" (503) is try later, so today's claim is given back; a real "not allowed" keeps it. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let mockStatus = 503
const mockMail = jest.fn()
jest.mock('@/lib/setter-email', () => ({ getMailTransport: () => ({ sendMail: mockMail }) }))
jest.mock('@/lib/reporting/report-spec', () => ({ parseSpec: () => ({ ok: true, spec: {} }) }))
jest.mock('@/lib/reporting/run', () => {
  class ReportAccessError extends Error { constructor(m: string, public status = 403) { super(m) } }
  return { ReportAccessError, buildReportContext: async () => ({ canExport: true }), withBuilders: async (_a: unknown, c: unknown) => c, runReport: async () => { throw new ReportAccessError('no', mockStatus) }, resultToCsv: () => '', cutNote: () => null }
})
import { sendScheduledReports } from '@/lib/reporting/scheduled'

it.each([[503, { sent: 0, failed: 1 }, null], [403, { sent: 1, failed: 0 }, '2026-12-28T12:00:00.000Z']])('refused with %s', async (status, result, claim) => {
  mockStatus = status
  const quiet = (['error', 'warn'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined))
  const db = createFakeDb({
    orgs: [{ id: 'o', settings: {}, plan_entitlements: null }],
    users: [{ id: 'u', org_id: 'o', role: 'admin', active: true, email: 'p@x.co' }],
    saved_reports: [{ id: 'r', org_id: 'o', name: 'R', spec: {}, schedule: 'daily', schedule_recipients: ['p@x.co'], created_by: 'u', last_sent_at: null }],
  })
  expect(await sendScheduledReports(db.client, 'o', new Date('2026-12-28T12:00:00Z'))).toEqual(result)
  expect(db.tables.saved_reports[0].last_sent_at).toBe(claim)
  expect(mockMail).not.toHaveBeenCalled()
  quiet.forEach((q) => q.mockRestore())
})
