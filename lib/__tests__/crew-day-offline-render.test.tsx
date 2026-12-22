/** @jest-environment jsdom */
/**
 * A crew day page reopened with no signal (from the phone's saved copy, rendered at 6:42 AM) shows the day AS TAPPED: the visit
 * Done while offline sits in "Done today", the stop rolled while offline is gone, the banner counts the saves still on the phone,
 * and the note says how old the day is. Nothing has been sent.
 */
import React from 'react'
import { act, render, screen } from '@testing-library/react'

jest.mock('@/lib/crew-photo-queue', () => ({
  UPLOADED_EVENT: 'x-uploaded',
  useCrewPhotoQueue: () => ({ byStop: {}, add: jest.fn(), retry: jest.fn() }),
  queueCrewPhotos: jest.fn(async () => 1),
  crewPhotosBusy: async () => false,
  flushCrewPhotos: async () => ({ uploaded: 0, failed: 0, remaining: 0, offline: false }),
}))
jest.mock('@/lib/service-worker-scope', () => ({ registerCrewServiceWorker: async () => undefined, forgetCrewPage: async () => undefined }))
jest.mock('@/components/ui/QrCode', () => ({ QrCode: () => null }))

import CrewDayList, { type CrewDayVisit } from '@/app/crew/day/[token]/CrewDayList'
import { useTimeClockQueue } from '@/lib/time-clock-queue'

const visit = (id: string, pos: number, address: string): CrewDayVisit => ({
  id, scheduledDate: '2026-12-20', planName: 'Weekly mow', address, lat: null, lng: null, accessNotes: 'Gate 4321', status: 'scheduled', skipReason: null,
  photoCount: 0, routePosition: pos, resultOptions: [], officeNotes: null, checklist: [], money: null,
})

it('reopened offline: shows the taps made with no signal, how many saves wait, and "as of" the saved day', async () => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false })
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch') }) as never
  useTimeClockQueue.setState({
    sending: false,
    failed: [],
    sent: [],
    pending: [
      { id: 'tap-done-v1', endpoint: '/api/crew/day/tok1/visits/v1', body: { action: 'done', tapId: 'tap-done-v1', at: '2026-12-20T12:10:00.000Z' }, queuedAt: '2026-12-20T12:10:00.000Z', label: 'Stop 1 done' },
      { id: 'tap-roll-v2', endpoint: '/api/crew/day/tok1/roll', body: { id: 'v2', from: '2026-12-20', tapId: 'tap-roll-v2' }, queuedAt: '2026-12-20T12:20:00.000Z', label: 'Stop 2 rolled' },
    ],
  })
  await act(async () => {
    render(<CrewDayList token="tok1" crewName="Green Team" companyName="Acme Lawn" today="2026-12-20" timeZone="America/New_York" renderedAt="2026-12-20T11:42:00.000Z" visits={[visit('v1', 1, '1 Oak St'), visit('v2', 2, '2 Elm St'), { ...visit('v3', 3, '3 Pine St'), accessNotes: 'Side gate' }]} />)
  })
  expect(screen.getByTestId('crew-offline-note').textContent).toContain('Offline — showing the day as of 6:42 AM')
  expect(screen.getByTestId('crew-outbox-waiting').textContent).toBe('2 saves waiting — they’ll send when you have signal')
  // Done stops are name-only (2026-12-22, Nathan): no address on a finished stop.
  expect(screen.getByTestId('done-stop').textContent).toContain('Weekly mow — Done')
  expect(screen.getByTestId('done-stop').textContent).not.toContain('1 Oak St')
  expect(screen.queryByText('2 Elm St')).toBeNull() // rolled away
  expect(screen.getByText(/Stop 2 rolled to the next working day/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('Gate 4321') // the done visit's gate code is hidden
  expect(document.body.textContent).toContain('Side gate') // the next stop (3) is open
  expect(screen.getByTestId('visit-stop').textContent).toContain('3 Pine St')
  // Nothing went out: the taps are still on the phone.
  expect(useTimeClockQueue.getState().pending).toHaveLength(2)
})

it('the plain location line shows before the first job start only when the company flags starts away from the lot', async () => {
  const { startLocationNote } = await import('@/app/crew/day/[token]/CrewDayList')
  expect(startLocationNote(true, false)).toBe('Your location is checked when you start a job.')
  expect(startLocationNote(true, true)).toBeNull() // a job is already running
  expect(startLocationNote(false, false)).toBeNull()
  expect(startLocationNote(undefined, false)).toBeNull()
})
