/** @jest-environment jsdom */
import * as React from 'react'
import { render, waitFor } from '@testing-library/react'

import ScheduleFilterBar from '@/components/schedule/ScheduleFilterBar'
import { EMPTY_FILTERS, filtersToViewState, LAST_FILTER_VIEW } from '@/lib/schedule-filters'

const remembered = { ...EMPTY_FILTERS, q: 'smith' }
beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ views: [{ id: 'l1', name: LAST_FILTER_VIEW, state: filtersToViewState(remembered) }] }) })) as never
})
const bar = (onChange: jest.Mock, ignoreRemembered: boolean) => (
  <ScheduleFilterBar value={EMPTY_FILTERS} onChange={onChange} options={{ crews: [], techs: [], customers: [], developments: [] } as never} trades={[]} viewsKey="sched_visits" ignoreRemembered={ignoreRemembered} />
)

describe('ScheduleFilterBar remembered filter', () => {
  it('restores the remembered filter normally', async () => {
    const onChange = jest.fn()
    render(bar(onChange, false))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ q: 'smith' })))
  })
  it('a tile tap (ignoreRemembered) does not apply it', async () => {
    const onChange = jest.fn()
    render(bar(onChange, true))
    await new Promise((r) => setTimeout(r, 50))
    expect(onChange).not.toHaveBeenCalled()
  })
  it('a tile open does not overwrite the remembered filter until a filter changes', async () => {
    const onChange = jest.fn()
    render(bar(onChange, true))
    await new Promise((r) => setTimeout(r, 900))
    const posts = (global.fetch as jest.Mock).mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
    expect(posts).toHaveLength(0)
  })
})
