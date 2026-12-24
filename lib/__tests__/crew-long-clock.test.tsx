/** @jest-environment jsdom */
/** A clock left running over a day shows the date, never a huge number; the load card stays put while it says "Saved". */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

jest.mock('@/lib/service-worker-scope', () => ({ registerCrewServiceWorker: async () => undefined, forgetCrewPage: async () => undefined }))
jest.mock('@/components/ui/QrCode', () => ({ QrCode: () => null }))
jest.mock('@/lib/crew-photo-queue', () => ({
  UPLOADED_EVENT: 'x-uploaded',
  useCrewPhotoQueue: () => ({ byStop: {}, add: jest.fn(), retry: jest.fn() }),
  queueCrewPhotos: jest.fn(async () => 1),
  crewPhotosBusy: async () => false,
  flushCrewPhotos: async () => ({ uploaded: 0, failed: 0, remaining: 0, offline: false }),
}))

import CrewDayList from '@/app/crew/day/[token]/CrewDayList'
import { DayClockCard } from '@/components/time/DayClockCard'
import type { Clock } from '@/components/time/useClock'
import { HARNESS_CREW_FLOW, HARNESS_CREW_FLOW_PROJECTS } from '@/e2e/fixtures'

const clock = (startedAt: string) =>
  ({
    state: { ready: true, timeZone: 'America/New_York', people: [{ userId: 'u1', name: 'Marco', isLead: true, open: null, onBreak: false, shift: { startedAt, startedBy: null }, shiftLate: true, paidTodaySeconds: 0 }], equipment: [], equipmentChoices: [], finishQuestions: [], leads: [] },
    failed: [], pending: [], sent: [], leads: [], tap: jest.fn(), retry: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), sending: false, online: true,
  }) as unknown as Clock

afterEach(cleanup)

it('over a day: End day without a running number or a start time of day', () => {
  render(<DayClockCard clock={clock(new Date(Date.now() - 45 * 24 * 3600_000).toISOString())} selected={[]} setSelected={jest.fn()} />)
  expect(screen.getByRole('button', { name: 'End day' }).textContent).toBe('End day')
  expect(document.body.textContent).not.toContain('· since')
  expect(screen.getByTestId('late-clock')).toBeTruthy()
})

it('under a day: the running number stays', () => {
  render(<DayClockCard clock={clock(new Date(Date.now() - 3 * 3600_000).toISOString())} selected={[]} setSelected={jest.fn()} />)
  expect(screen.getByRole('button', { name: 'End day, running 3:00' }).textContent).toContain('3:00')
  expect(document.body.textContent).toContain('· since')
})

it('the load card does not move while open, so "Saved" stays where it was tapped; closed, it goes below the stops', () => {
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch') }) as never
  render(<CrewDayList token="t" crewName="Green Team" companyName="Acme" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} palletsLoaded={{ ready: true, value: null }} />)
  const below = () => Boolean(screen.getByTestId('side-by-side').compareDocumentPosition(screen.getByTestId('load-list')) & Node.DOCUMENT_POSITION_FOLLOWING)
  const toggle = () => fireEvent.click(screen.getByRole('button', { name: /^Load:/ }))
  expect(below()).toBe(false)
  toggle()
  fireEvent.change(screen.getByLabelText('Pallets loaded on truck'), { target: { value: '30' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save pallets loaded' }))
  expect(screen.getByText('Saved')).toBeTruthy()
  expect(below()).toBe(false)
  toggle()
  expect(below()).toBe(true)
})
