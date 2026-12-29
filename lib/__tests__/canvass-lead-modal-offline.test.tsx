/** @jest-environment jsdom */
/** The pin sheet with no signal (2026-12-28): a result always saves, a booking never pretends to. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import LeadModal from '@/app/(canvass-app)/canvass/components/LeadModal'
import type { CanvassPin } from '@/app/(canvass-app)/canvass/page'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({}) }))
beforeEach(() => { global.fetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })) as never })

const pin: CanvassPin = { id: 'L1', lat: 1, lng: 2, status: 'new', disposition: 'not_home', address_text: '9 Birch Ln', created_at: '2026-12-01T00:00:00Z', synced: true }
const teams = [{ id: 't', name: 'Closers' }]
const save = () => fireEvent.click(screen.getByRole('button', { name: /^(Update|Book)$/ }))

it('Hot Lead with no signal saves the result', async () => {
  const onSave = jest.fn()
  render(<LeadModal pin={pin} location={null} onSave={onSave} onClose={jest.fn()} teams={teams} isOnline={false} />)
  fireEvent.click(screen.getByRole('button', { name: /Hot Lead/ }))
  save()
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ disposition: 'hot_lead' })))
  expect(onSave.mock.calls[0][0]).not.toHaveProperty('schedule_inspection')
})

it('the signal goes while booking: said plainly, and the rest can still be saved', async () => {
  const onSave = jest.fn()
  const props = { pin, location: null, onSave, onClose: jest.fn(), teams }
  const view = render(<LeadModal {...props} isOnline />)
  fireEvent.click(screen.getByRole('button', { name: /Hot Lead/ }))
  view.rerender(<LeadModal {...props} isOnline={false} />)
  save()
  expect(await screen.findByText(/^Not booked\./)).toBeTruthy()
  expect(onSave).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Continue without booking' }))
  save()
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
  expect(onSave.mock.calls[0][0]).not.toHaveProperty('schedule_inspection')
})

it('a pin with something waiting says so', () => {
  const show = (over: Partial<CanvassPin>) => render(<LeadModal pin={{ ...pin, ...over }} location={null} onSave={jest.fn()} onClose={jest.fn()} />)
  show({}).unmount()
  expect(screen.queryByTestId('pin-waiting')).toBeNull()
  show({ synced: false })
  expect(screen.getByTestId('pin-waiting').textContent).toContain('Waiting to send')
})
