/** @jest-environment jsdom */
import * as React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import AllWorkCalendar from '@/components/schedule/AllWorkCalendar'
import { EMPTY_FILTERS } from '@/lib/schedule-filters'
import RollButton from '@/components/schedule/RollButton'
import { HARNESS_ALL_WORK } from '../../e2e/fixtures'

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))

const saved: Array<{ name: string; state: unknown }> = []
beforeEach(() => {
  saved.length = 0
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url)
    if (u.startsWith('/api/ops/all-work')) return { ok: true, json: async () => HARNESS_ALL_WORK } as Response
    if (u.startsWith('/api/table-views')) {
      if (init?.method === 'POST') {
        const b = JSON.parse(String(init.body))
        saved.push({ name: b.name, state: b.state })
        return { ok: true, json: async () => ({ view: { id: 'v1', name: b.name, state: b.state } }) } as Response
      }
      return { ok: true, json: async () => ({ views: [] }) } as Response
    }
    return { ok: false, json: async () => ({}) } as Response
  }) as never
})

describe('All work calendar', () => {
  it('month shows a count per section; a day lists its work by crew; a section chip narrows it; the last filter is remembered', async () => {
    jest.useFakeTimers()
    render(<AllWorkCalendar />)
    const day = await screen.findByLabelText('Tue, Nov 10: 3 items')
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    fireEvent.click(screen.getByRole('button', { name: 'Grading' }))
    expect(screen.getByRole('button', { name: 'Remove filter Grading' })).toBeTruthy()
    expect(screen.getByLabelText('Tue, Nov 10: 1 item')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Grading' })) // off again
    fireEvent.click(await screen.findByLabelText('Tue, Nov 10: 3 items'))
    expect(await screen.findByText('Rolled 2×')).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Green Team/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Blue Team/ })).toBeTruthy()
    expect(day).toBeTruthy()
    // "Last filter" is saved quietly into table_views a moment after the change.
    fireEvent.click(screen.getByRole('button', { name: 'Visits' }))
    await act(async () => {
      jest.advanceTimersByTime(900)
    })
    await waitFor(() => expect(saved.map((s) => s.name)).toContain('__last'))
    jest.useRealTimers()
  })
})

describe('All work month chips', () => {
  it('lists chips with a type badge, narrows live with the search box, and filters by status', async () => {
    render(<AllWorkCalendar />)
    await screen.findByLabelText('Tue, Nov 10: 3 items')
    const chips = Array.from(document.querySelectorAll('[data-month-chips] a')).map((a) => a.getAttribute('title'))
    expect(chips).toContain('Pat Lee · Weekly mowing')
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    expect(screen.getAllByText('LC').length).toBeGreaterThan(0) // Lawn care badge (two words → initials)
    fireEvent.change(screen.getByPlaceholderText(/Search customer/), { target: { value: 'builder' } })
    await waitFor(() => expect(document.querySelectorAll('[data-month-chips] a')).toHaveLength(2)) // the 2-day grading job sits on Nov 10 and 11
    fireEvent.change(screen.getByPlaceholderText(/Search customer/), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Status filter: Done, ready to bill' }))
    await waitFor(() => expect(document.querySelectorAll('[data-month-chips] a')).toHaveLength(1))
    expect(screen.getByLabelText('Thu, Nov 12: 1 item')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Status filter: Rolled (not ready)' }))
    await waitFor(() => expect(document.querySelectorAll('[data-month-chips] a')).toHaveLength(2))
  })
})

describe('All work filter bar: billing and assignee picker', () => {
  it('a person who cannot bill is not offered the ready to bill chip', async () => {
    const orig = global.fetch
    global.fetch = jest.fn(async (url: RequestInfo | URL) => (String(url).startsWith('/api/ops/all-work') ? ({ ok: true, json: async () => ({ ...HARNESS_ALL_WORK, canBill: false }) } as Response) : ({ ok: true, json: async () => ({ views: [] }) } as Response))) as never
    render(<AllWorkCalendar />)
    await screen.findByLabelText('Tue, Nov 10: 3 items')
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    expect(screen.queryByRole('button', { name: 'Status filter: Done, ready to bill' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Status filter: Done' })).toBeTruthy()
    global.fetch = orig
  })
  it('the picker shows a removed saved id as a removable row, and closes on Escape and outside click', async () => {
    const { AssigneePicker } = await import('@/components/schedule/ScheduleFilterBar')
    const patches: Array<Record<string, unknown>> = []
    render(<AssigneePicker value={{ ...EMPTY_FILTERS, crew: 'gone-1' }} options={{ crews: [{ value: 's1', label: 'Green Team' }], techs: [], customers: [], developments: [] }} onChange={(p) => patches.push(p)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Assignee (1)' }))
    fireEvent.click(screen.getByLabelText('Unknown (removed)'))
    expect(patches[0]).toEqual({ crew: '' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByLabelText('Search assignees')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Assignee (1)' }))
    expect(screen.getByLabelText('Search assignees')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByLabelText('Search assignees')).toBeNull()
  })
})

describe('All work on a phone', () => {
  it('starts on the day-by-day week; Month and Day stay one pick away', async () => {
    window.matchMedia = ((q: string) => ({ matches: q.includes('max-width'), addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
    render(<AllWorkCalendar />)
    const show = (await screen.findByLabelText('Show by')) as HTMLSelectElement
    await screen.findAllByText(/Grading · 26-0201/)
    expect(show.value).toBe('week')
    expect(document.querySelector('[data-month-chips]')).toBeNull()
    fireEvent.change(show, { target: { value: 'month' } })
    expect(await screen.findByLabelText('Tue, Nov 10: 3 items')).toBeTruthy()
    delete (window as { matchMedia?: unknown }).matchMedia
  })
})

describe('RollButton', () => {
  it('opens the reason chips and sends the chosen reason (or none)', async () => {
    const onRoll = jest.fn(async () => ({ ok: true as const, to: '2026-11-11' }))
    render(<RollButton onRoll={onRoll} rolls={3} />)
    expect(screen.getByText('Rolled 3×')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Not ready — roll' }))
    fireEvent.click(screen.getByRole('button', { name: 'Weather' }))
    await waitFor(() => expect(onRoll).toHaveBeenCalledWith('weather'))
    await screen.findByText('Rolled to the next working day')
    fireEvent.click(screen.getByRole('button', { name: 'Not ready — roll' }))
    fireEvent.click(screen.getByRole('button', { name: 'Just roll' }))
    await waitFor(() => expect(onRoll).toHaveBeenLastCalledWith(null))
  })
  it('shows the server’s refusal and keeps the chips', async () => {
    render(<RollButton onRoll={async () => ({ ok: false, error: 'Only scheduled work can be rolled' })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Not ready — roll' }))
    fireEvent.click(screen.getByRole('button', { name: 'Other' }))
    expect(await screen.findByText('Only scheduled work can be rolled')).toBeTruthy()
  })
})
