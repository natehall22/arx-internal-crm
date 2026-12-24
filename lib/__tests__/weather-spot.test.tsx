/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { act, render } from '@testing-library/react'

import FixSpotlight from '@/components/needs-you/FixSpotlight'
import { scheduleDayHref } from '@/lib/weather-work'

jest.mock('next/navigation', () => ({ usePathname: () => '/ops/schedule', useRouter: () => ({ refresh: jest.fn() }) }))

it('a weather link rings only the named cards on that day, with the reason, and asks the server nothing', async () => {
  jest.useFakeTimers()
  window.history.pushState({}, '', scheduleDayHref('2026-03-12', { refs: ['wo:a@2026-03-12'], short: '70% rain' }))
  const fetchSpy = jest.fn()
  window.fetch = fetchSpy as never
  Element.prototype.scrollIntoView = jest.fn()
  const view = render(
    <>
      <div data-testid="a" data-fix="wo:a@2026-03-12 wo:a@2026-03-13" />
      <div data-testid="b" data-fix="wo:b@2026-03-12" />
      <FixSpotlight />
    </>,
  )
  await act(async () => {
    await jest.advanceTimersByTimeAsync(4000)
  })
  expect(view.getByTestId('a')).toHaveAttribute('data-fix-on', 'open')
  expect(view.getByTestId('a')).toHaveAttribute('data-fix-label', '70% rain')
  expect(view.getByTestId('b')).not.toHaveAttribute('data-fix-on')
  // A thin ring only: no floating bubble over the card and no focus outline on it.
  expect(view.getByTestId('a')).toHaveAttribute('data-fix-spot')
  expect(view.getByTestId('a')).not.toHaveAttribute('tabindex')
  expect(view.queryByText('70% rain')).toBeNull()
  expect(fetchSpy).not.toHaveBeenCalled()
  expect(window.fetch).toBe(fetchSpy)
  jest.useRealTimers()
})
