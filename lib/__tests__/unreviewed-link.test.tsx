/** Job profit "unreviewed" lands on the first cost line waiting for approval (the job page's "Fix it" spot). */
import { act, render, screen, waitFor } from '@testing-library/react'

import JobProfitTable, { type ProfitRow } from '@/components/admin/JobProfitTable'
import ScrollToSection from '@/components/customer-file/ScrollToSection'
import FixSpotlight from '@/components/needs-you/FixSpotlight'
import JobFileWorkspaceCard from '@/components/ops/JobFileWorkspaceCard'
import { HOLD_MS, holdInView } from '@/lib/client/hold-in-view'
import { jobTabFromAddress } from '@/lib/job-tabs'
import { fixQuery, jobFixHref } from '@/lib/needs-fix'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/ops/jobs/j1' }))
jest.mock('@/lib/supabase/client', () => ({}))

const MONTH = { monthStart: '2026-12-01', today: '2026-12-30', prevStart: '2026-11-01', prevEnd: '2026-11-30' }
const row = (o: Partial<ProfitRow> = {}): ProfitRow => ({
  id: 'j1', jobNumber: '26-0041', customerName: 'Cedar Homes', address: null, saleDate: '2026-10-05', saleAmount: 100, financeCost: 0, commissionBase: 100, materials: 0, labor: 0, misc: 0, totalExpenses: 10,
  commission: 1, commissionNote: null, commissionUnrecorded: false, grossProfit: 89, grossPercent: 89, profitBeforeCommission: 90, collected: 0, balance: 100, notes: null,
  status: 'Sold', unreviewed: true, jobStatus: 'sold', callCenter: false, costState: 'finished', stage: 'Sold', payment: 'Unpaid', ...o,
} as ProfitRow)

const line = (id: string, approved: boolean) => ({ id, description: `Cost ${id}`, amount: 5, cost_type: 'misc', status: 'active', approved, vendors: null })
function mockCosts(lines: unknown[], wait: Promise<unknown> = Promise.resolve(), fix: unknown = { open: ['unreviewed_costs'], checked: ['unreviewed_costs'] }) {
  global.fetch = jest.fn(async (url: string) => {
    const u = String(url)
    if (u.includes('/cost-lines')) await wait
    return { ok: true, status: 200, json: async () => (u.includes('/needs-you/') ? fix : u.endsWith('/documents') ? { documents: [] } : u.endsWith('/photos') ? { photos: [] } : u.includes('/cost-lines') ? { costLines: lines } : {}) }
  }) as never
}

let drawn: jest.SpyInstance
let scrolled: Element[]
beforeEach(() => {
  ;(global as { Request?: unknown }).Request ??= class {} // jsdom has none; FixSpotlight's fetch watcher asks for it
  scrolled = []
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
  drawn = jest.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  window.history.replaceState(null, '', '/')
})
afterEach(() => { drawn.mockRestore(); jest.useRealTimers(); window.history.replaceState(null, '', '/') })

it('the link is the "Fix it" address: Money tab, kept through the Customer File redirect', () => {
  render(<JobProfitTable rows={[row()]} month={MONTH} canApprove />)
  expect(screen.getAllByText('unreviewed')[0].closest('a')?.getAttribute('href')).toBe(jobFixHref('j1', 'unreviewed_costs'))
  expect(jobTabFromAddress('?fix=unreviewed_costs', '')).toBe('money')
  expect(fixQuery({ fix: 'unreviewed_costs' })).toBe('?fix=unreviewed_costs')
})

const card = (role = 'admin') => <JobFileWorkspaceCard jobId="j1" userRole={role} sections={['costs']} ledgerElsewhere />

it('only lines waiting for approval are marked, and only for someone who may approve', async () => {
  mockCosts([line('a', true), line('b', false), line('c', false)])
  const { container, unmount } = render(card())
  await waitFor(() => expect(container.querySelectorAll('[data-fix~="unreviewed_costs"]')).toHaveLength(4)) // two lines, phone list and table
  const first = container.querySelector('[data-fix~="unreviewed_costs"]')!
  expect(first.textContent).toContain('Cost b')
  expect(first.querySelector('button')?.textContent).toBe('Pending — Approve')
  unmount()
  const other = render(card('project_manager'))
  await screen.findAllByText('Pending review')
  expect(other.container.querySelector('[data-fix]')).toBeNull()
})

async function doneArrival(before: () => void) {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] })
  window.history.replaceState(null, '', '/ops/jobs/j1?fix=unreviewed_costs')
  let loaded!: () => void
  mockCosts([line('a', true)], new Promise<void>((r) => { loaded = r }), { open: [], checked: ['unreviewed_costs'] })
  // A card still reading is hidden: nothing to scroll to yet.
  drawn.mockImplementation(function (this: Element) { return (this.textContent?.includes('Cost a') ? [{}] : []) as unknown as DOMRectList })
  const view = render(<><FixSpotlight jobId="j1" />{card()}</>)
  await act(async () => { await jest.advanceTimersByTimeAsync(5000) })
  expect(scrolled).toEqual([])
  before()
  await act(async () => { loaded() })
  await act(async () => { await jest.advanceTimersByTimeAsync(1000) })
  return view
}

it('nothing left to approve: the costs section is shown once it has loaded, with no error', async () => {
  const { container } = await doneArrival(() => {})
  expect(scrolled).toContain(container.querySelector('#job-costs-section'))
})

it.each([
  ['tapped', () => { window.dispatchEvent(new Event('pointerdown')) }],
  ['typed', () => { window.dispatchEvent(new Event('keydown')) }],
])('the person %s before the card loaded: the page stays put', async (_how, move) => {
  await doneArrival(move)
  expect(scrolled).toEqual([])
})

it('a dragged scrollbar while the spot is missing ends the hold', () => {
  jest.useFakeTimers()
  let el: HTMLElement | null = null
  holdInView(() => el)
  Object.defineProperty(window, 'scrollY', { value: 300, configurable: true })
  jest.advanceTimersByTime(200)
  el = document.body.appendChild(document.createElement('div'))
  jest.advanceTimersByTime(500)
  expect(scrolled).toEqual([])
  el.remove()
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
})

it('a cost card that loads long after the check is still landed on', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] }) // or jsdom's MutationObserver never runs
  window.history.replaceState(null, '', '/ops/jobs/j1?fix=unreviewed_costs')
  let loaded!: () => void
  mockCosts([line('b', false)], new Promise<void>((r) => { loaded = r }))
  render(<><FixSpotlight jobId="j1" />{card()}</>)
  await act(async () => { await jest.advanceTimersByTimeAsync(8000) })
  expect(scrolled).toEqual([])
  await act(async () => { loaded() }) // React draws when act ends; the timers run after
  await act(async () => { await jest.advanceTimersByTimeAsync(1000) })
  expect(scrolled[0]?.getAttribute('data-fix')).toBe('unreviewed_costs')
  expect(scrolled[0]?.getAttribute('data-fix-label')).toBe('Needs approval')
})

it('a linked spot that is still hidden is held until it is drawn, then for the usual time', () => {
  jest.useFakeTimers()
  drawn.mockReturnValue([] as unknown as DOMRectList)
  const el = document.createElement('div')
  document.body.appendChild(el)
  let top = 0
  el.getBoundingClientRect = () => ({ top }) as DOMRect
  holdInView(() => el)
  jest.advanceTimersByTime(HOLD_MS * 2)
  const before = scrolled.length
  drawn.mockReturnValue([{}] as unknown as DOMRectList)
  top = 500
  jest.advanceTimersByTime(200)
  expect(scrolled.length).toBe(before + 1)
  jest.advanceTimersByTime(HOLD_MS)
  top = 900
  jest.advanceTimersByTime(200)
  expect(scrolled.length).toBe(before + 1)
  el.remove()
})

it('a full load of a Needs you spot lands, even after the page scrolled itself to the section first', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] })
  window.history.replaceState(null, '', '/c/c1/d/d1/sales?fix=row&row=r1&at=spot1')
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ open: ['spot1'], checked: ['spot1'] }) })) as never
  // Every scroll moves the page and says so, as in a browser; the page's height does not change.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
    Object.defineProperty(window, 'scrollY', { value: this.id === 'sec-sales' ? 900 : 300, configurable: true })
    window.dispatchEvent(new Event('scroll'))
  }
  const page = (streamed: boolean, card: boolean) => (
    <>
      <FixSpotlight />
      {streamed ? <><ScrollToSection id="sec-sales" /><div id="sec-sales" />{card ? <div data-fix="spot1">The card</div> : null}</> : null}
    </>
  )
  try {
    // The layout's ring is listening before the page has streamed in; the ringed card draws after the section.
    const view = render(page(false, false))
    await act(async () => { await jest.advanceTimersByTimeAsync(100) })
    view.rerender(page(true, false))
    await act(async () => { await jest.advanceTimersByTimeAsync(500) })
    view.rerender(page(true, true))
    await act(async () => { await jest.advanceTimersByTimeAsync(1000) })
    expect(scrolled[scrolled.length - 1]?.textContent).toBe('The card')
  } finally {
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  }
})

it('a key already done: a row that draws late never leaves its card saying "Fixed"', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] })
  window.history.replaceState(null, '', '/ops/jobs/j1?fix=permit_pending')
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ open: ['invoice_overdue'], checked: ['permit_pending', 'invoice_overdue'], items: { invoice_overdue: ['i1'] } }) })) as never
  const page = (row: boolean) => (
    <>
      <FixSpotlight jobId="j1" />
      <div data-fix="invoice_overdue" data-testid="invoices">{row ? <p data-fix-item="i1">INV-1</p> : <p>Loading</p>}</div>
    </>
  )
  const view = render(page(false))
  await act(async () => { await jest.advanceTimersByTimeAsync(500) })
  view.rerender(page(true))
  await act(async () => { await jest.advanceTimersByTimeAsync(500) })
  expect(screen.getByTestId('invoices').getAttribute('data-fix-on')).toBeNull()
  expect(screen.getByText('INV-1').getAttribute('data-fix-on')).toBe('open')
})

it('the margin tile still filters: a remount on the new filters ignores the address it came from', () => {
  // Next draws the new page before it changes the address, so the old filters are still there.
  window.history.replaceState(null, '', '/admin/job-profit-tracker?costs=unreviewed')
  const rows = [row({ customerName: 'Thin Margin', grossPercent: 5, unreviewed: false }), row({ id: 'j2', customerName: 'Fat Margin', grossPercent: 50, unreviewed: true })]
  render(<JobProfitTable rows={rows} month={MONTH} initialFilters={{ margin: 'low' }} />)
  expect(screen.getAllByText('Thin Margin').length).toBeGreaterThan(0)
  expect(screen.queryByText('Fat Margin')).toBeNull()
  expect(window.location.search).toBe('?costs=unreviewed') // the table never writes the address
})
