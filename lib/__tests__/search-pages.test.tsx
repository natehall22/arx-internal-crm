/**
 * @jest-environment jsdom
 */
/** Cmd-K finds PAGES from the menu's own list: closed menu sections never hide a page from search, and search never offers more than the menu. */
import { fireEvent, render, screen } from '@testing-library/react'

import GlobalSearch from '@/components/search/GlobalSearch'
import { matchMenuPages, menuGroups, visibleNav, type NavContext } from '@/lib/nav-config'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

const flags = { isOpsOnly: false, canSeeOpsDashboard: false, canSeeJobBoard: false, canSeeInsideSales: false, projectsBarred: false, salesDocBarred: false, customerRecords: false, reports: false, isPayrollAdmin: false, earnsPay: true, payWeek: true }
const ctx = (o: Partial<NavContext>): NavContext => ({ permsReady: true, role: 'sales_rep', fullAccess: false, permissionNames: new Set(), flags, ...o })
const pagesFor = (c: NavContext) => menuGroups(visibleNav(c)).flatMap((g) => g.items)
const owner = pagesFor(ctx({ role: 'owner', fullAccess: true, features: { projectTools: true }, flags: { ...flags, isPayrollAdmin: true } }))
const rep = pagesFor(ctx({ permissionNames: new Set(['customers:view']) }))

const type = (pages: typeof owner, q: string) => {
  render(<GlobalSearch pages={pages} />)
  fireEvent.keyDown(window, { key: 'k', metaKey: true })
  const box = screen.getByRole('combobox', { name: 'Search' })
  fireEvent.change(box, { target: { value: q } })
  return box
}
const options = () => screen.queryAllByRole('option').map((o) => o.textContent)

beforeEach(() => {
  push.mockClear()
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ results: [{ kind: 'customer', id: 'c1', title: 'Pat Payne', subtitle: '', href: '/customers/c1' }] }) })) as never
})

it('"pay" offers Payroll and My pay at once, above the records; Enter opens the first', async () => {
  const box = type(owner, 'pay')
  expect(options()).toEqual(['Go to PayrollPage', 'Go to My payPage'])
  await screen.findByText('Pat Payne')
  expect(options()).toEqual(['Go to PayrollPage', 'Go to My payPage', 'Pat PayneCustomer'])
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(push).toHaveBeenCalledWith('/admin/payroll')
})

it('arrows move from pages into records', async () => {
  const box = type(owner, 'pay')
  await screen.findByText('Pat Payne')
  fireEvent.keyDown(box, { key: 'ArrowDown' })
  fireEvent.keyDown(box, { key: 'ArrowDown' })
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(push).toHaveBeenCalledWith('/customers/c1')
})

it('finds builders; a page this person cannot see is never offered', () => {
  type(owner, 'builders')
  expect(options()).toEqual(['Go to BuildersPage'])
  expect(matchMenuPages(rep, 'payroll')).toEqual([])
  expect(matchMenuPages(rep, 'builders')).toEqual([])
  expect(matchMenuPages(rep, 'pay').map((i) => i.label)).toEqual(['My pay'])
})

it('matches the start of a word only, from two characters, so a name is not hijacked by a page', () => {
  expect(matchMenuPages(owner, 'day')).toEqual([])
  expect(matchMenuPages(owner, 'p')).toEqual([])
  expect(matchMenuPages([{ key: 'equipment', href: '/equipment', label: 'Fleet & equipment' }], 'fleet')).toHaveLength(1)
})
