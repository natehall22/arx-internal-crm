/**
 * @jest-environment jsdom
 */
/** The pop-up, the dashboard and the two feedback pages send each visit to its own cards; "another visit" opens the one scheduler. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const nav = { push: jest.fn(), replace: jest.fn() }
let mockQuery = ''
let mockPrompts: unknown[] = []
jest.mock('next/navigation', () => ({ useRouter: () => nav, usePathname: () => '/today', useSearchParams: () => new URLSearchParams(mockQuery) }))
jest.mock('@/hooks/useRealtimeUpdates', () => ({ useAppointmentPrompts: () => ({ prompts: mockPrompts, refresh: jest.fn() }), wakeNotifications: jest.fn(), refreshNotifications: jest.fn() }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/InspectionStatusCard', () => ({ __esModule: true, default: ({ onComplete }: { onComplete: (d: object) => void }) => <button onClick={() => onComplete({ outcome: 'moving_to_close', notes: '', setterFeedback: '', requiresCloseSchedule: true })}>INSPECTION FORM</button> }))

import AppointmentFeedbackPage from '@/app/appointments/feedback/page'
import CloseFeedbackPage from '@/app/appointments/close-feedback/page'
import AppointmentFeedbackPrompt from '@/components/AppointmentFeedbackPrompt'
import { useInspectionPrompts } from '@/components/dashboard/InspectionPrompts'

const CLOSE = '/appointments/close-feedback?scheduled_appointment_id=v&opportunity_id=d'
const prompt = (type: string, over: object = {}, id = 'v') => ({ id: `p-${id}`, appointment_id: id, prompt_at: '2026-12-01T15:00:00Z', snooze_count: 0, scheduled_appointments: { id, scheduled_for: '2026-12-01T15:00:00Z', lead_id: 'l', opportunity_id: 'd', appointment_type: type, leads: { id: 'l', homeowner_name: 'Pat' } }, ...over })
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response
let sent: Array<{ url: string; body: Record<string, unknown> }> = []
let replies: Record<string, unknown> = {}
beforeEach(() => {
  mockQuery = ''
  mockPrompts = []
  sent = []
  replies = {
    '/api/close-appointments/context?book=1': { can_book: true, closer_user_id: 'c', duration_minutes: 60, notes: 'n', users: [{ id: 'c', full_name: 'Cal', has_calendar: false }], teams: [], opportunity: { customer_name: 'Pat', address_text: '1 Main' } },
    '/api/close-appointments/context': { mode: 'legacy_scheduled', opportunity: { customer_name: 'Pat', address_text: '1 Main' }, scheduled_appointment: { scheduled_for: '2026-12-01T15:00:00Z' } },
    '/api/canvass/availability': { slots: [{ time: '2026-12-30T10:00', display: '10:00 AM', available: true }], timezone: 'America/New_York' },
  }
  nav.push.mockReset()
  nav.replace.mockReset()
  window.scrollTo = jest.fn()
  window.history.replaceState(null, '', '/appointments/close-feedback')
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push({ url, body: JSON.parse(String(init.body)) })
    const path = String(url).split('?')[0]
    return json(replies[path + (String(url).includes('book=1') ? '?book=1' : '')] ?? {})
  }) as never
})
afterEach(cleanup)

function Dashboard({ prompts }: { prompts: any[] }) {
  const { modal, reminder } = useInspectionPrompts(prompts)
  return <>{modal}{reminder}</>
}
const later = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

test('the pop-up: a close visit opens the close cards, also once it is overdue and blocks the app', () => {
  mockPrompts = [prompt('close')]
  const { rerender } = render(<AppointmentFeedbackPrompt />)
  tap(/need feedback/)
  tap('Give Feedback')
  expect(nav.push).toHaveBeenLastCalledWith(CLOSE)
  mockPrompts = [prompt('close', { snooze_count: 2 })]
  rerender(<AppointmentFeedbackPrompt />)
  tap('Give Feedback Now')
  expect(nav.push).toHaveBeenLastCalledWith(CLOSE)
  mockPrompts = [prompt('inspection', { snooze_count: 2 })]
  rerender(<AppointmentFeedbackPrompt />)
  tap('Give Feedback Now')
  expect(nav.push).toHaveBeenLastCalledWith('/appointments/feedback?id=v&lead_id=l')
})

test('the dashboard never draws the inspection form for a close visit; its button opens the close cards', () => {
  const list = [prompt('close')]
  render(<Dashboard prompts={list} />)
  expect(screen.queryByText('INSPECTION FORM')).toBeNull()
  tap('Update Now')
  expect(nav.push).toHaveBeenLastCalledWith(CLOSE)
})

test('the dashboard inspection form: Moving to close saves first, then opens the scheduler', async () => {
  replies['/api/inspections/status'] = { opportunity_id: 'd' }
  const list = [prompt('close'), prompt('inspection', {}, 'i')]
  render(<Dashboard prompts={list} />)
  tap('INSPECTION FORM')
  await waitFor(() => expect(nav.push).toHaveBeenLastCalledWith('/appointments/close-feedback?opportunity_id=d&scheduled_appointment_id=i&book=1'))
  expect(sent.map((s) => s.url)).toEqual(['/api/inspections/status'])
})

test('an old link to the visit form with a close visit lands on the close cards', async () => {
  mockQuery = 'id=v&lead_id=l'
  replies['/api/appointments/v'] = { appointment: { id: 'v', appointment_type: 'close', opportunity_id: 'd', scheduled_for: '2026-12-01T15:00:00Z' } }
  render(<AppointmentFeedbackPage />)
  await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(CLOSE))
  expect(screen.queryByText(/not found/)).toBeNull()
})

test('inspection, Moving to close: one answer is saved, then the scheduler opens', async () => {
  mockQuery = 'id=i&lead_id=l'
  replies['/api/appointments/i'] = { appointment: { id: 'i', appointment_type: 'inspection', opportunity_id: 'd', scheduled_for: '2026-12-01T15:00:00Z' } }
  replies['/api/inspections/status'] = { opportunity_id: 'd' }
  render(<AppointmentFeedbackPage />)
  expect((await screen.findByRole('link', { name: 'Open roof report' })).getAttribute('href')).toBe('/opportunities/d/report')
  tap(/^Moving to Close/)
  tap('Next')
  await later(650)
  const submit = screen.getByRole('button', { name: 'Submit feedback' })
  fireEvent.click(submit)
  fireEvent.click(submit)
  await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/appointments/close-feedback?opportunity_id=d&scheduled_appointment_id=i&book=1'))
  expect(sent).toHaveLength(1)
})

async function answerNeedsAnother() {
  mockQuery = 'opportunity_id=d&scheduled_appointment_id=v'
  replies['/api/close-appointments/submit'] = { success: true, needs_visit: true }
  render(<CloseFeedbackPage />)
  fireEvent.click(await screen.findByRole('button', { name: /^Needs Another Visit/ }))
  tap('Next')
  await later(650)
  expect(screen.getByText('Next you book the visit.')).toBeTruthy()
  tap('Submit feedback')
  await screen.findByRole('heading', { name: 'Book the next visit' })
}

test('close visit, needs another visit: saved, then the scheduler on the same person; one booking for a double tap', async () => {
  await answerNeedsAnother()
  expect(window.location.search).toBe('?opportunity_id=d&scheduled_appointment_id=v&book=1')
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('c')
  tap('Tomorrow')
  fireEvent.click(await screen.findByRole('button', { name: '10:00 AM' }))
  const use = screen.getByRole('button', { name: 'Use this slot' })
  fireEvent.click(use)
  fireEvent.click(use)
  await screen.findByText('Visit booked')
  expect(sent.map((s) => s.url)).toEqual(['/api/close-appointments/submit', '/api/inspections/schedule-close'])
  expect(sent[1].body).toMatchObject({ original_appointment_id: 'v', scheduled_for: '2026-12-30T10:00', closer_user_id: 'c', use_round_robin: false })
  expect(sent[1].body.notes).toBeUndefined()
})

test('leaving the scheduler keeps the answer and goes to the deal', async () => {
  await answerNeedsAnother()
  tap('Cancel')
  expect(nav.replace).toHaveBeenLastCalledWith('/opportunities/d')
  expect(sent.map((s) => s.url)).toEqual(['/api/close-appointments/submit'])
})

test('no permission to book: the answer is saved and it says who to ask, with no scheduler', async () => {
  mockQuery = 'opportunity_id=d&scheduled_appointment_id=v&book=1'
  replies['/api/close-appointments/context?book=1'] = { can_book: false, users: [], teams: [], duration_minutes: 60, opportunity: { customer_name: 'Pat', address_text: '1 Main' } }
  render(<CloseFeedbackPage />)
  expect(await screen.findByText('Your answer is saved. You can’t book visits: ask the office to book the next one.')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Book the next visit' })).toBeNull()
})
