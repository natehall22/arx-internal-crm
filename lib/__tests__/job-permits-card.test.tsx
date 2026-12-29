/** The Permit card: one permit reads as it always did; several, or a home builder, get the list. */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockConfirm = jest.fn(async (_o: { description?: string }) => true)
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: (o: never) => mockConfirm(o) }))

import JobPermitsCard from '@/components/ops/JobPermitsCard'
import type { JobPermit } from '@/lib/job-permits'

const permit = (over: Partial<JobPermit> = {}): JobPermit => ({ id: 'p1', type: 'Building', number: 'B-1', status: 'pending', pulledBy: null, fee: null, appliedOn: null, issuedOn: null, expiresOn: null, note: null, removed: false, files: [], inCosts: false, costAmount: null, inspections: [], ...over })
const sent: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
let payload: unknown

beforeEach(() => {
  sent.length = 0
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) sent.push({ url, method: init.method, body: JSON.parse(String(init.body)) })
    if (payload === 'down' && !init?.method) return { ok: false, status: 500, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => (init?.method ? { ok: true, permitId: 'p1' } : payload) }
  }) as never
})
const list = (permits: JobPermit[], over = {}) => ({ ready: true, permits, canEdit: true, canSeeMoney: true, canAddCost: true, todayYmd: '2026-12-28', stages: [], ...over })
const old = { permit_required: true, permit_status: 'pending', permit_number: 'B-1' }
const costAdded = jest.fn()
const show = (p: { builder?: boolean; jobStatus?: string; old?: typeof old } = {}) => render(<JobPermitsCard jobId="j1" jobStatus={p.jobStatus ?? 'sold'} old={p.old ?? old} builder={!!p.builder} onChanged={() => {}} onCostAdded={costAdded} />)
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent)

it('before the database update: the line and its buttons, nothing else', async () => {
  payload = { ready: false }
  show()
  await waitFor(() => expect(fetch).toHaveBeenCalled())
  expect(screen.getByText('Permit applied for · #B-1 — waiting on approval')).toBeInTheDocument()
  expect(buttons()).toEqual(['Permit approved', 'No permit needed'])
})

it('a roofing job with one permit: the same line and buttons; "Add another permit" is under More', async () => {
  payload = list([permit()])
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'More for permits' }))
  expect(buttons()).toEqual(['Permit approved', 'No permit needed', 'More for permits', 'Permit details', 'Add another permit'])
  expect(screen.queryByTestId('permit-list')).toBeNull()
  fireEvent.click(screen.getByText('No permit needed'))
  fireEvent.click(screen.getByText('Saving…'))
  await waitFor(() => expect(screen.getByText('No permit needed')).toBeEnabled())
  expect(sent).toEqual([{ url: '/api/ops/jobs/j1/permit', method: 'PATCH', body: { action: 'not_needed' } }])
})

it('no permit yet: one button, as before', async () => {
  payload = list([])
  show({ old: { permit_required: false, permit_status: 'not_needed', permit_number: null as never } })
  await screen.findByRole('button', { name: 'More for permits' })
  expect(buttons()).toEqual(['We applied for a permit', 'More for permits'])
})

it('several permits: a row each, no old buttons, and the thing that needs somebody on its row', async () => {
  payload = list([permit({ status: 'approved' }), permit({ id: 'p2', type: 'Electrical', number: 'E-2', status: 'denied', inspections: [{ id: 'i', type: 'Rough-in', date: '2026-12-20', result: 'failed', note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: '' }] })])
  show()
  const rows = await screen.findByTestId('permit-list')
  expect(rows).toHaveTextContent(/^Electrical #E-2Rough-in permit inspection Dec 20\.Inspection failedBuilding #B-1Approved$/)
  expect(screen.queryByText('Permit approved')).toBeNull()
  expect(screen.getByRole('button', { name: 'Add permit' })).toBeInTheDocument()
})

it('a home builder sees the row and "Add permit" from the first permit on', async () => {
  payload = list([permit()])
  show({ builder: true })
  expect(await screen.findByTestId('permit-list')).toHaveTextContent('Building #B-1')
  expect(buttons()).toEqual(['Permit approved', 'No permit needed', 'Add permit', expect.stringContaining('Building')])
})

it('setting the re-inspection date sends which failure it is for; only the changed field of a permit is sent', async () => {
  payload = list([permit({ inspections: [{ id: 'i1', type: 'Framing', date: '2026-12-20', result: 'failed', note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: '' }] })])
  show({ builder: true })
  fireEvent.click(await screen.findByText('Framing permit inspection Dec 20.'))
  fireEvent.click(await screen.findByRole('button', { name: 'Set re-inspection date' }))
  expect(screen.queryByLabelText('Permit inspection')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Passed' })).toBeNull()
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2027-01-04' } })
  fireEvent.click(screen.getByRole('button', { name: 'Set re-inspection date' }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatchObject({ url: '/api/ops/jobs/j1/permits/inspections', method: 'POST', body: { permitId: 'p1', reinspection_of: 'i1', inspection_date: '2027-01-04' } })
  expect(sent[0].body).not.toHaveProperty('result')
  fireEvent.change(await screen.findByLabelText('Who pulled it'), { target: { value: 'Us' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1].body).toEqual({ permitId: 'p1', pulled_by: 'Us' })
})

it('the job’s old permit opens, takes an inspection, and becomes a row first; what is typed stays', async () => {
  payload = list([permit({ id: null })])
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'More for permits' }))
  fireEvent.click(screen.getByText('Permit details'))
  fireEvent.change(await screen.findByLabelText('Who pulled it'), { target: { value: 'Dana' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add permit inspection' }))
  fireEvent.change(screen.getByLabelText('Permit inspection'), { target: { value: 'Final' } })
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2027-01-04' } })
  fireEvent.click(screen.getAllByRole('button', { name: 'Save' }).slice(-1)[0])
  await waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[0].body).toEqual({ permitId: null })
  expect(sent[1].body).toMatchObject({ permitId: 'p1', inspection_type: 'Final' })
  expect(screen.getByLabelText('Who pulled it')).toHaveValue('Dana')
})

it('fees: no box and no cost button without money access; the button is there only for a saved fee not yet in the costs', async () => {
  payload = list([permit({ fee: null })], { canSeeMoney: false, canAddCost: false })
  const { unmount } = show({ builder: true })
  fireEvent.click(await screen.findByText('Building', { exact: false, selector: 'span.font-semibold' }))
  await screen.findByLabelText('Who pulled it')
  expect(screen.queryByLabelText('Fee')).toBeNull()
  unmount()
  payload = list([permit({ fee: 150 })])
  show({ builder: true })
  fireEvent.click(await screen.findByText('Building', { exact: false, selector: 'span.font-semibold' }))
  const add = await screen.findByRole('button', { name: 'Add $150.00 to job costs' })
  expect(sent).toEqual([])
  fireEvent.click(add)
  await waitFor(() => expect(sent).toEqual([{ url: '/api/ops/jobs/j1/permits/cost', method: 'POST', body: { permitId: 'p1' } }]))
  await waitFor(() => expect(costAdded).toHaveBeenCalledTimes(1))
})

it('a failed load says so and keeps the buttons; a cancelled job has none', async () => {
  payload = 'down'
  const { unmount } = show()
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the permit details.')
  expect(buttons()).toEqual(['Permit approved', 'No permit needed', 'Try again'])
  unmount()
  payload = list([permit(), permit({ id: 'p2', type: 'Electrical' })])
  show({ jobStatus: 'cancelled' })
  await screen.findByTestId('permit-list')
  expect(screen.queryByRole('button', { name: 'Add permit' })).toBeNull()
})

it('a scheduled one gets its result as its own step; a failed one offers no way to turn it into a pass', async () => {
  const i = (id: string, result: 'scheduled' | 'failed') => ({ id, type: `Final ${id}`, date: '2026-12-20', result, note: null, fee: null, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: '' })
  payload = list([permit({ inspections: [i('a', 'scheduled'), i('b', 'failed')] })])
  show({ builder: true })
  fireEvent.click(await screen.findByText('Building', { exact: false, selector: 'span.font-semibold' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Add result' }))
  expect(screen.getByRole('button', { name: 'Save result' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Passed' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save result' }))
  await waitFor(() => expect(sent).toEqual([{ url: '/api/ops/jobs/j1/permits/inspections', method: 'PATCH', body: { permitId: 'p1', inspectionId: 'a', result: 'passed' } }]))
  fireEvent.click(await screen.findByText('Final b'))
  await screen.findByLabelText('Permit inspection')
  expect(screen.queryByRole('button', { name: 'Passed' })).toBeNull()
})

it('a fee already in the costs says how much, from the cost line itself', async () => {
  payload = list([permit({ fee: 250, inCosts: true, costAmount: 210 })])
  show({ builder: true })
  fireEvent.click(await screen.findByText('Building', { exact: false, selector: 'span.font-semibold' }))
  expect(await screen.findByText('$210.00 in job costs, but the fee is now $250.00. Change the cost on the Money tab.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /to job costs/ })).toBeNull()
})

it('a re-inspection fee goes to costs the same way; "No permit needed" says a cost stays, and asks only then', async () => {
  payload = list([permit({ fee: 210, inCosts: true, costAmount: 210, inspections: [{ id: 'i1', type: 'Final', date: '2026-12-20', result: 'failed', note: null, fee: 75, stageId: null, reinspectionOf: null, inCosts: false, costAmount: null, createdAt: '' }] })])
  show({ builder: true })
  fireEvent.click(await screen.findByText('Building', { exact: false, selector: 'span.font-semibold' }))
  expect(await screen.findByText('$210.00 in job costs')).toBeInTheDocument()
  // The panel's badge is the problem, never a green "Approved" over it.
  expect(screen.getAllByText('Inspection failed').length).toBeGreaterThan(1)
  fireEvent.click(screen.getByRole('button', { name: 'Add $75.00 to job costs' }))
  await waitFor(() => expect(sent).toEqual([{ url: '/api/ops/jobs/j1/permits/cost', method: 'POST', body: { permitId: 'p1', inspectionId: 'i1' } }]))
  mockConfirm.mockResolvedValueOnce(false)
  fireEvent.click(screen.getByText('No permit needed'))
  await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1))
  expect(mockConfirm.mock.calls[0][0].description).toContain('$210.00 already in job costs stays there')
  expect(sent).toHaveLength(1)
})
