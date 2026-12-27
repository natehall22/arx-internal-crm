/** @jest-environment jsdom */
import { renderHook, waitFor } from '@testing-library/react'

import { useCrewCalendars } from '@/components/schedule/schedule-kit'

const ok = { ok: true, json: async () => ({ source: 'connected', subs: [{ id: 'c1', shareStatus: 'ok', busyDates: ['2027-03-16'] }] }) }

it('reads once per loaded range, and an answer never speaks for another range', async () => {
  const was = global.fetch
  const fetcher = jest.fn(async (url: string) => (String(url).includes('start=2027-03-15') ? ok : { ok: false, status: 500, json: async () => ({}) }))
  global.fetch = fetcher as unknown as typeof fetch
  const first = {}
  const { result, rerender } = renderHook(({ start, end, board }) => useCrewCalendars(start, end, board), { initialProps: { start: '2027-03-15', end: '2027-03-21', board: null as unknown } })
  // The board has not loaded: nothing is read and nobody is "free".
  expect(fetcher).not.toHaveBeenCalled()
  expect(result.current.spareWord('c1')).toBe('unbooked')
  rerender({ start: '2027-03-15', end: '2027-03-21', board: first })
  await waitFor(() => expect(result.current.spareWord('c1')).toBe('free'))
  expect(result.current.busy('c1', '2027-03-16')).toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(1)
  // Next week, still loading: last week's answer is not used.
  rerender({ start: '2027-03-22', end: '2027-03-28', board: null })
  expect(result.current.spareWord('c1')).toBe('unbooked')
  expect(result.current.source).toBeNull()
  // Its read fails: still nobody is "free".
  rerender({ start: '2027-03-22', end: '2027-03-28', board: {} })
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
  expect(result.current.spareWord('c1')).toBe('unbooked')
  global.fetch = was
})
