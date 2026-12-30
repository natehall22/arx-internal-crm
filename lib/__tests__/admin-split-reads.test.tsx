/** @jest-environment jsdom */
/** A page that reads two lists keeps their failures apart: one refused list does not take the other away. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import CampaignsPage from '@/app/admin/campaigns/page'
import SchedulingPage from '@/app/admin/scheduling/page'

const router = { push: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(), usePathname: () => '/admin' }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/CalendarConnectCard', () => ({ __esModule: true, default: () => null }))

const answers: Record<string, { status: number; body: unknown }> = {}
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  global.fetch = jest.fn(async (url: string) => {
    const a = answers[String(url)] ?? { status: 200, body: {} }
    return { ok: a.status < 300, status: a.status, json: async () => a.body }
  }) as never
  for (const k of Object.keys(answers)) delete answers[k]
})

const campaign = { id: 'c1', name: 'Spring mailer', source_type: 'website', channel: 'inbound', is_active: true, total_leads: 3, budget: 0, spent: 0, cost_per_lead: 0 }

describe('Campaigns', () => {
  it('keeps the campaigns when lead sources are not allowed (403)', async () => {
    answers['/api/campaigns'] = { status: 200, body: { campaigns: [campaign] } }
    answers['/api/lead-sources'] = { status: 403, body: { error: 'Forbidden' } }
    render(<CampaignsPage />)
    await waitFor(() => screen.getByText('Spring mailer'))
    fireEvent.click(screen.getByRole('button', { name: /^Lead Sources/ }))
    screen.getByText('You do not have access to lead sources.')
    expect(screen.queryByRole('button', { name: 'New Lead Source' })).toBeNull()
    expect(screen.queryByText(/No lead sources/)).toBeNull()
  })
  it('keeps the campaigns when lead sources fail, and offers Try again there', async () => {
    answers['/api/campaigns'] = { status: 200, body: { campaigns: [campaign] } }
    answers['/api/lead-sources'] = { status: 500, body: {} }
    render(<CampaignsPage />)
    await waitFor(() => screen.getByText('Spring mailer'))
    fireEvent.click(screen.getByRole('button', { name: /^Lead Sources/ }))
    screen.getByText('Couldn’t load your lead sources')
    screen.getByRole('button', { name: 'Try again' })
  })
})

describe('Scheduling', () => {
  it('keeps the queues when the appointment types fail', async () => {
    answers['/api/admin/scheduling'] = { status: 200, body: { teams: [{ id: 't1', name: 'North team' }] } }
    answers['/api/admin/appointment-types'] = { status: 500, body: {} }
    render(<SchedulingPage />)
    await waitFor(() => screen.getByText('North team'))
    screen.getByText('Couldn’t load your appointment types')
    expect(screen.queryByText(/types yet/)).toBeNull()
  })
  it('keeps the appointment types when the queues fail', async () => {
    answers['/api/admin/scheduling'] = { status: 500, body: {} }
    answers['/api/admin/appointment-types'] = { status: 200, body: { appointmentTypes: [{ id: 'a1', name: 'Roof check', category: 'close', active: true, duration_minutes: 60, color: '#000' }] } }
    render(<SchedulingPage />)
    await waitFor(() => screen.getByText('Roof check'))
    screen.getByText('Couldn’t load your queues')
    expect(screen.queryByText('No teams created yet.')).toBeNull()
  })
})
