/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import { LockableArticle } from '@/components/schedule/LockedCard'
import { dispatchCards, lockLabel } from '@/lib/dispatch'

const open = jest.fn()
const card = (lock: string | null) => (
  <LockableArticle lock={lock}>
    <span>edge</span>
    <a href="#job" onClick={open}>
      job
    </a>
  </LockableArticle>
)
const mouse = (el: Element, type: 'pointerdown' | 'pointermove', x: number) => {
  const e = new MouseEvent(type, { bubbles: true, button: 0, buttons: 1, clientX: x })
  Object.defineProperty(e, 'pointerType', { value: 'mouse' })
  fireEvent(el, e)
}

beforeEach(() => open.mockClear())

it('every lock reason has a short label', () => {
  const trade = (status: string) => ({ id: status, job_id: 'j', job_number: '1', trade: 'roofing', customer_name: null, address_text: null, scheduled_date: '2026-11-10', scheduled_time_start: null, install_days: 1, assigned_sub_id: null, status })
  const visit = (id: string, status: string, userId: string | null) => ({ id, workOrderNumber: null, planName: 'p', stepLabel: null, step: 'service', status, scheduledDate: '2026-11-10', customerName: null, address: null, subId: null, subName: null, userId, userName: null })
  const reasons = dispatchCards({
    day: '2026-11-10',
    today: '2026-11-11',
    scheduled: [trade('completed'), trade('in_progress')],
    queue: [{ id: 'q', job_id: 'j', job_number: '2', trade: 'roofing', customer_name: null, address_text: null, job_status: 'sold' }],
    visits: [visit('s', 'skipped', null), visit('u', 'scheduled', 'user-1')],
    tradeLabel: (s) => s,
  }).map((c) => c.locked as string)
  expect(reasons).toHaveLength(5)
  for (const r of reasons) expect(lockLabel(r)).not.toBe(r)
})

it('a mouse drag shows why and does not open; a plain click opens', () => {
  render(card('why'))
  const link = screen.getByText('job')
  mouse(link, 'pointerdown', 0)
  fireEvent.click(link, { detail: 1 })
  expect(open).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('status')).toBeNull()
  mouse(link, 'pointerdown', 0)
  mouse(link, 'pointermove', 20)
  fireEvent.click(link, { detail: 1 })
  expect(screen.getByRole('status').textContent).toBe('why')
  expect(open).toHaveBeenCalledTimes(1)
})

it('a press off the link shows why; an unlocked card adds nothing', () => {
  const { rerender } = render(card(null))
  mouse(screen.getByText('edge'), 'pointerdown', 0)
  expect(screen.queryByRole('status')).toBeNull()
  rerender(card('why'))
  mouse(screen.getByText('edge'), 'pointerdown', 0)
  expect(screen.getByRole('status').textContent).toBe('why')
})
