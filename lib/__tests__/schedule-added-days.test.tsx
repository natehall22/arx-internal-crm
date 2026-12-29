/** A signed change order's added days are a suggestion on the Schedule card: a person confirms the finish date, or leaves it. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import ScheduleCard from '@/components/project-tools/ScheduleCard'

const stage = (key: string, start: string, end: string) => ({ id: key, key, name: key, trade: null, start, end, workdays: 5, dependsOn: [], doneAt: null, tradeName: null, bookedDate: null, bookedStatus: null })
let sent: unknown[]
const show = (extra: object) => {
  sent = []
  global.fetch = jest.fn(async (_u: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') sent.push(JSON.parse(String(init.body)))
    return { ok: true, status: 200, json: async () => ({ ready: true, canEdit: true, templates: [], stages: [stage('Drywall', '2027-03-01', '2027-03-05')], ...extra }) }
  }) as never
  render(<ScheduleCard jobId="j1" />)
}

it('shows the new finish date as the number changes, and sends the confirmed number', async () => {
  show({ today: '2027-02-01', addedDays: [{ id: 'co1', number: 'CO-001', days: 5 }] })
  expect((await screen.findByTestId('added-days-finish')).textContent).toBe('Finish moves from Mar 5 to Mar 12.')
  fireEvent.change(screen.getByLabelText('Work days to add'), { target: { value: '2' } })
  expect(screen.getByTestId('added-days-finish').textContent).toBe('Finish moves from Mar 5 to Mar 9.')
  fireEvent.click(screen.getByRole('button', { name: 'Move the schedule' }))
  await waitFor(() => expect(sent).toEqual([{ action: 'added_days', changeOrderId: 'co1', days: 2 }]))
})
it('0 days leaves the schedule; without waiting days, or without edit access, nothing is asked', async () => {
  show({ today: '2027-02-01', addedDays: [{ id: 'co1', number: 'CO-001', days: 5 }] })
  fireEvent.change(await screen.findByLabelText('Work days to add'), { target: { value: '0' } })
  expect(screen.getByRole('button', { name: 'Leave the schedule' })).toBeTruthy()
  document.body.innerHTML = ''
  show({})
  await screen.findByTestId('schedule-card')
  expect(screen.queryByTestId('added-days')).toBeNull()
  document.body.innerHTML = ''
  show({ canEdit: false, addedDays: [{ id: 'co1', number: 'CO-001', days: 5 }] })
  await screen.findByTestId('schedule-card')
  expect(screen.queryByTestId('added-days')).toBeNull()
})
