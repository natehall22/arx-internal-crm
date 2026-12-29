/** @jest-environment node */
/** The job tab of the customer file: what TabBody hands the job about the header's next step. */
import type { ReactElement } from 'react'

const loadFile = jest.fn()
jest.mock('@/lib/customer-file/load', () => ({ loadFile: (...a: unknown[]) => loadFile(...a) }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => false }))
jest.mock('@/app/ops/jobs/[id]/JobView', () => ({ __esModule: true, default: function JobView() { return null } }))
jest.mock('@/lib/auth', () => ({ requireAuth: jest.fn() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn() }))

import TabBody from '@/components/customer-file/TabBody'

const NEXT = { label: 'Mark collected', tab: 'job', act: 'collect' }
const file = (over: Record<string, unknown>) => ({ tabs: ['job'], viewer: { orgId: 'o1' }, job: { id: 'j1' }, next: null, canViewJobBilling: false, ...over })
const slots = { quickSlot: 'quick', overviewSlot: null, overviewEndSlot: null, notesSlot: null, money: null }
type Props = { headerNext?: Promise<unknown>; quickSlot?: unknown }
const render = async (jobView: typeof slots | undefined = slots) => ((await TabBody({ customerId: 'c1', dealId: 'd1', tab: 'job', jobView })) as ReactElement<Props>).props

beforeEach(() => loadFile.mockReset())

test('a next step that is ready is handed on', async () => {
  loadFile.mockResolvedValue(file({ next: NEXT }))
  const props = await render()
  await expect(props.headerNext).resolves.toEqual(NEXT)
  expect(props.quickSlot).toBe('quick')
})

test('a next step still being worked out does not hold up the job', async () => {
  let arrive: (v: unknown) => void = () => {}
  loadFile.mockResolvedValue(file({ nextLater: new Promise((r) => { arrive = r }) }))
  const props = await render() // returns while the next step is unknown, so the job's own reads can start
  arrive(NEXT)
  await expect(props.headerNext).resolves.toEqual(NEXT)
})

test.each([
  ['a tab the viewer lacks', { label: 'Collect payment', tab: 'money' }],
  ['waiting on someone else', { label: 'Waiting on the office', tab: 'job', waiting: true }],
  ['nothing to do', null],
])('%s: no header step', async (_name, next) => {
  loadFile.mockResolvedValue(file({ next }))
  await expect((await render()).headerNext).resolves.toBeNull()
})

test('no job view (not the file’s one-card page): no header', async () => {
  loadFile.mockResolvedValue(file({ next: NEXT }))
  expect((await render(null as never)).headerNext).toBeUndefined()
})
