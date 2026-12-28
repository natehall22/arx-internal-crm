/** @jest-environment jsdom */
/** Today, 2026-12-28 (Nathan): the weather strip is above Needs you at every width, and the schedule starts level with that list. */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

jest.mock('@/components/today/NeedsYouStrip', () => ({ NeedsYouStrip: () => <div data-testid="needs" /> }))
jest.mock('@/components/home/QuickCreate', () => ({ QuickCreate: () => null }))

import { TodayTop } from '@/components/today/TodayTop'
import type { NeedsYouList } from '@/lib/needs-you-strip'

const needs = (total: number): NeedsYouList => ({ rows: [], upcoming: [], more: [], total, partial: false, hiddenOldAppointments: 0 })
const draw = (over: Partial<Parameters<typeof TodayTop>[0]> = {}) =>
  render(<TodayTop eyebrow="Monday" greeting="Hi" needs={needs(3)} clock={<i data-testid="clock" />} setup={<i data-testid="setup" />} schedule={<i data-testid="schedule" />} team={<i data-testid="team" />} weather={<i data-testid="weather" />} {...over} />)
const before = (a: string, b: string) => !!(screen.getByTestId(a).compareDocumentPosition(screen.getByTestId(b)) & Node.DOCUMENT_POSITION_FOLLOWING)

it.each([[3, false], [3, true], [0, false], [0, true]])('%s waiting, team beside %s: clock, setup, weather across the page, then the two columns', (total, teamBeside) => {
  const { container } = draw({ needs: needs(total), teamBeside })
  expect(before('clock', 'setup')).toBe(true)
  expect(before('setup', 'weather')).toBe(true)
  expect(before('weather', 'needs')).toBe(true)
  // Its own row, not inside a column; nothing on the page can pull it below the list.
  const columns = container.querySelector('.lg\\:grid')!
  const strip = screen.getByTestId('weather').parentElement!
  expect(strip.nextElementSibling).toBe(columns)
  expect(strip.className).not.toMatch(/order-/)
  // The list and the schedule each start their own column.
  expect(columns.children[0].firstElementChild).toContainElement(screen.getByTestId('needs'))
  expect(columns.children[1].firstElementChild).toContainElement(screen.getByTestId('schedule'))
  // On a phone the team is last, wherever a computer puts it.
  if (teamBeside) expect(screen.getByTestId('team').parentElement!.className).toContain('order-last')
  else expect(before('schedule', 'team')).toBe(true)
})

it('nobody else gets an empty row where the weather would be, and a strip that hides itself leaves none', () => {
  const { container, unmount } = draw({ weather: null })
  expect(container.querySelector('.lg\\:grid')!.previousElementSibling).toBe(screen.getByTestId('setup'))
  unmount()
  const again = draw({ weather: <></> }).container
  expect(again.querySelector('.lg\\:grid')!.previousElementSibling!.className).toContain('empty:hidden')
})
