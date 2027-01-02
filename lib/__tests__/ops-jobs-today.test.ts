/** @jest-environment node */
/** GET /api/ops/jobs?today=1: only ids of jobs the person's board lists, and only with category colors on. */
const softOn = jest.fn()
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'org', role: 'closer' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/read-watch', () => ({ capReads: () => (c: unknown) => c }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: true }) }))
// The board loader is where a closer's list is cut to their own (`filterJobsForPerson`).
jest.mock('@/lib/ops-board-load', () => ({ BOARD_READS_AT_ONCE: 4, loadOpsBoardJobs: async () => ({ jobs: [{ id: 'mine' }] }) }))
jest.mock('@/lib/company-look-server', () => ({ loadRequestSoftColors: () => softOn() }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/today-crews', () => ({ ...jest.requireActual('@/lib/today-crews'), loadTodaysJobIds: async () => ['mine', 'someone-elses'] }))

const get = async () => {
  const { GET } = await import('@/app/api/ops/jobs/route')
  return (await GET(new Request('http://x/api/ops/jobs?today=1'))).json()
}

it('a closer gets only their own ids', async () => {
  softOn.mockResolvedValue(true)
  expect((await get()).today_job_ids).toEqual(['mine'])
})

it('switch off: no today list at all', async () => {
  softOn.mockResolvedValue(false)
  expect(await get()).not.toHaveProperty('today_job_ids')
})
