/** @jest-environment jsdom */
import * as React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { EMPTY_FILTERS } from '@/lib/schedule-filters'

const options = { crews: [{ value: 'c1', label: 'Green Team' }], techs: [], customers: [], developments: [] }
const trades = [
  { slug: 'lawn', label: 'Lawn care', color: '#0a0', active: true },
  { slug: 'old', label: 'Old trade', color: '#999', active: false },
]

describe('ScheduleFilterBar', () => {
  beforeEach(() => {
    global.fetch = jest.fn(() => new Promise(() => {})) as never // the company-words refresh never answers: first paint only
  })
  it('no filter: no banner, inactive trades hidden', () => {
    render(<ScheduleFilterBar value={EMPTY_FILTERS} onChange={() => undefined} options={options} trades={trades} total={10} shown={10} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Old trade' })).toBeNull()
  })

  it('a filter on: banner counts what is hidden; a selected inactive trade keeps its chip; a selected crew with no work here stays selectable', () => {
    render(<ScheduleFilterBar value={{ ...EMPTY_FILTERS, trades: ['old'], crew: 'gone' }} onChange={() => undefined} options={options} trades={trades} total={10} shown={4} />)
    expect(screen.getByRole('status').textContent).toContain('Filtered — 6 hidden')
    // Each active filter is a chip that removes it; the controls themselves are behind the one Filters button.
    expect(screen.getByRole('button', { name: 'Remove filter Old trade' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }))
    expect(screen.getByRole('button', { name: 'Old trade' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('Crews') as HTMLSelectElement).value).toBe('gone')
  })

  it('a filter that hides nothing says nothing; a list that gives no counts still says it is filtered', () => {
    const on = { ...EMPTY_FILTERS, trades: ['lawn'] }
    const { rerender } = render(<ScheduleFilterBar value={on} onChange={() => undefined} options={options} trades={trades} total={3} shown={3} />)
    expect(screen.queryByRole('status')).toBeNull()
    rerender(<ScheduleFilterBar value={on} onChange={() => undefined} options={options} trades={trades} />)
    expect(screen.getByRole('status').textContent).toContain('Filtered')
  })
})
