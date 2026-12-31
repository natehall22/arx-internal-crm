/** The Projects board with category colors on, on a phone: first paint, a failed today's read, no company totals. */
import '@/lib/test-helpers/jsdom-text-encoder'
import { fireEvent, render } from '@testing-library/react'
import { renderToString } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
}))

import OpsClient from '@/app/ops/OpsClient'
import { BoxColorsProvider } from '@/components/ui/box-symbol'
import { HARNESS_OPS_JOBS } from '@/e2e/fixtures'

const board = (props: Record<string, unknown> = {}) => (
  <BoxColorsProvider on>
    <OpsClient initialJobs={HARNESS_OPS_JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone="America/New_York" {...props} />
  </BoxColorsProvider>
)

beforeAll(() => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => null })) as never
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
})

it('first paint waits for the width instead of showing long cards to a phone', () => {
  expect(renderToString(board())).toContain('data-testid="width-unknown"')
  const { container } = render(board())
  expect(container.querySelector('[data-testid="width-unknown"]')).toBeNull()
  expect(container.querySelector('[data-phone-card]')).not.toBeNull()
})

it("today's read failed: the box filters nothing and reads again", () => {
  const fetchMock = jest.fn(async () => ({ ok: false }))
  global.fetch = fetchMock as never
  const { container } = render(board({ initialTodayJobIds: null }))
  const cards = () => container.querySelectorAll('[data-phone-card]').length
  const before = cards()
  fireEvent.click(container.querySelector('[data-box="today"]')!)
  expect(cards()).toBe(before)
  expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('today=1'))
})

it('without company totals "To collect" is the count', () => {
  const { container } = render(board({ canViewCompanyTotals: false }))
  const name = container.querySelector('[data-box="to_collect"]')!.getAttribute('aria-label')!
  expect(name).toMatch(/^To collect: \d+$/)
})
