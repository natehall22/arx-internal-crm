/** The Projects list screen: tabs, tiles, search and what an empty answer offers. */
import { fireEvent, render, screen, within } from '@testing-library/react'

jest.mock('@/components/Nav', () => function Stub() { return null })
import ProjectFinancialSnapshot from '@/components/ProjectFinancialSnapshot'
import ProjectsView from '@/components/projects/ProjectsView'
import { hasWords } from '@/components/ui/data-table'
import type { ProjectListRow } from '@/lib/projects-list'

const trade = { slug: 'roofing', label: 'Roofing' }
const row = (id: string, customer: string, more: Partial<ProjectListRow> = {}): ProjectListRow => ({ id, customer, address: '12 Elm Street, Concord NC 28025', closer: 'Nathan Hall', bucket: 'active', status: 'sold', days: null, stuck: false, sitting: null, trades: [trade], next: null, thisWeek: false, valueCents: 1000000, owedCents: 1000000, ...more })
const ROWS = [
  row('a', 'Dana Whitfield', { stuck: true, sitting: 9, days: 9 }),
  row('b', 'Priya Raman', { status: 'on_hold', stuck: true, sitting: 21, days: 21, owedCents: 5000000, valueCents: 6000000 }),
  row('c', 'Marcus Okafor', { status: 'scheduled', next: { date: '2026-12-31', crew: 'Rain Co', started: false, passed: false }, thisWeek: true }),
  row('d', 'Grace Lin', { bucket: 'done', status: 'complete', owedCents: 412000 }),
  row('e', 'Ashley Gaines', { bucket: 'done', status: 'collected', owedCents: 0 }),
]
const KEY = 'capitol-projects-status:u1'
const show = (more: Partial<Parameters<typeof ProjectsView>[0]> = {}) => render(<ProjectsView rows={ROWS} trades={[trade]} projectsError={null} userId="u1" showWork showOwed showTotals {...more} />)
const names = () => screen.queryAllByRole('row').slice(1).map((r) => r.querySelector('a span span')?.textContent)
const type = (v: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value: v } })
const tile = (name: RegExp) => within(screen.getByTestId('filter-tiles')).getByRole('button', { name })
const tab = (name: RegExp) => within(screen.getByRole('group', { name: 'Status' })).getByRole('button', { name })
beforeEach(() => window.localStorage.clear())

it('opens on Active; each tile lists its worst first and tapping it again goes back; none of it is remembered', () => {
  show()
  expect(names()).toEqual(['Dana Whitfield', 'Priya Raman', 'Marcus Okafor'])
  fireEvent.click(tile(/^Left to collect/))
  expect(names()).toEqual(['Grace Lin', 'Priya Raman', 'Dana Whitfield', 'Marcus Okafor']) // finished work, then the largest
  fireEvent.click(tile(/^On hold or stuck/))
  expect(names()).toEqual(['Priya Raman', 'Dana Whitfield'])
  expect(tile(/^On hold or stuck/).textContent).toContain('1 on hold, 1 stuck')
  fireEvent.click(tile(/^On hold or stuck/))
  expect(names()).toHaveLength(3)
  expect(window.localStorage.getItem(KEY)).toBeNull()
  fireEvent.click(tab(/^Done/))
  expect(window.localStorage.getItem(KEY)).toBe('done')
  fireEvent.click(tile(/^Active/)) // a tile is a look, Active too: Done stays the opening view
  expect(names()).toHaveLength(3)
  expect(window.localStorage.getItem(KEY)).toBe('done')
})

it('a search that only finds finished work says where, shows it on a tap with the words kept, and remembers nothing', () => {
  show()
  type('concord grace')
  expect(names()).toEqual([])
  expect(screen.getByText('1 match in Done')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Show it' }))
  expect(names()).toEqual(['Grace Lin'])
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('concord grace')
  type('nobody at all')
  fireEvent.click(screen.getByRole('button', { name: 'Show active projects' }))
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
  expect(tab(/^Active/).getAttribute('aria-pressed')).toBe('true')
  expect(names()).toHaveLength(3)
  expect(window.localStorage.getItem(KEY)).toBeNull()
})

it('each word is looked for on its own, in the crew too', () => {
  expect([hasWords('Dana Whitfield 12 Elm Street, Concord', 'concord DANA'), hasWords('Dana Whitfield', 'dana lin'), hasWords('x', '  ')]).toEqual([true, false, true])
  show()
  type('rain marcus')
  expect(names()).toEqual(['Marcus Okafor'])
})

it('operations gets the same words with counts; money that could not be read shows no number and no "$0"', () => {
  const { unmount } = show({ showTotals: false })
  expect(tile(/^Left to collect/).textContent).toBe('Left to collect41 on finished work')
  unmount()
  show({ rows: ROWS.map((r) => ({ ...r, owedCents: null })) })
  expect(tile(/^Left to collect/).textContent).toBe('Left to collect—')
})

it('one closer on every row: no Closer column; two: there it is. No projects: one line, no tabs or tiles', () => {
  const { unmount } = show()
  expect(screen.queryByRole('columnheader', { name: 'Closer' })).toBeNull()
  unmount()
  const two = show({ rows: [...ROWS, row('f', 'Lot One', { closer: 'Riley' })] })
  expect(screen.getByRole('columnheader', { name: 'Closer' })).toBeInTheDocument()
  two.unmount()
  show({ rows: [] })
  expect(screen.getByText(/shows up here once/)).toBeInTheDocument()
  expect([screen.queryByTestId('filter-tiles'), screen.queryByRole('group', { name: 'Status' }), screen.queryByRole('searchbox')]).toEqual([null, null, null])
})

it('the project page’s money box without billing access: the price only, and it asks for nothing', () => {
  global.fetch = jest.fn() as never
  render(<ProjectFinancialSnapshot projectId="p" jobId="j" jobNumber="26-1" contractTotal={1000} canViewPayments={false} />)
  expect(screen.getByText('$1,000.00')).toBeInTheDocument()
  expect([screen.queryByText('Collected'), screen.queryByText('Remaining'), screen.queryByText('$0.00'), screen.queryByText(/Progress/)]).toEqual([null, null, null, null])
  expect(global.fetch).not.toHaveBeenCalled()
})
