/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'

import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'
import { jobDrillRow, type JobLite } from '@/lib/dashboard-role-loaders'
import type { NeedsYouList } from '@/lib/needs-you-strip'
import { nextItem, scheduleOf, type TodayRows } from '@/lib/team-schedule'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))

it('opens a row’s other problems in place, each a link', () => {
  const list: NeedsYouList = {
    rows: [{ key: 'job:j1', sentence: 'Melony: needs a date', rank: 1, action: { label: 'Set date', href: '/ops/jobs/j1?fix=date' }, others: [{ label: 'permit still pending', href: '/ops/jobs/j1?fix=permit' }] }],
    upcoming: [], more: [], total: 1, hiddenOldAppointments: 0,
  }
  render(<NeedsYouStrip list={list} />)
  expect(screen.queryByRole('link', { name: 'permit still pending' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'and 1 other problem' }))
  expect(screen.getByRole('link', { name: 'permit still pending' }).getAttribute('href')).toBe('/ops/jobs/j1?fix=permit')
  expect(screen.getByRole('heading', { name: '1 thing needs you' })).toBeTruthy()
})

it('names the board’s stage on a drill-down row, not the raw status', () => {
  const job: JobLite = { id: 'j1', job_number: '26-0021', status: 'sold', job_type: null, address_text: '12 Oak St', scheduled_date: '2026-12-30', completed_at: null }
  expect(jobDrillRow(job, 'America/New_York', 'Scheduled').detail).toBe('#26-0021 · Scheduled Dec 30')
  expect(jobDrillRow(job, 'America/New_York', 'In progress').detail).toBe('#26-0021 · In progress · scheduled Dec 30')
})

it('marks next work that is the crew’s, not the person’s own', () => {
  const rows: TodayRows = { today: '2026-12-21', zone: 'America/New_York', appointments: [], work: [{ id: 'w1', assigned_sub_id: 's1', status: 'scheduled', scheduled_time_start: '13:00:00' }] }
  const items = scheduleOf(rows, { userId: 'u1', crewIds: ['s1'] }, { showPlace: true, linkJobs: false })
  expect(nextItem(items, new Date('2026-12-21T12:00:00Z'), 'America/New_York', false)?.crew).toBe('job')
  const visit: TodayRows = { ...rows, work: [{ ...rows.work[0], work_order_type: 'service_visit' }] }
  expect(nextItem(scheduleOf(visit, { userId: 'u1', crewIds: ['s1'] }, { showPlace: true, linkJobs: false }), new Date('2026-12-21T12:00:00Z'), 'America/New_York', false)?.crew).toBe('visit')
})

it('says a held job is on hold', () => {
  const job: JobLite = { id: 'j1', job_number: '26-0021', status: 'on_hold', job_type: null, address_text: '12 Oak St', scheduled_date: '2026-12-30', completed_at: null }
  expect(jobDrillRow(job, 'America/New_York', 'Scheduled').detail).toBe('#26-0021 · Scheduled Dec 30 · On hold')
})
