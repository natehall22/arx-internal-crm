/**
 * The Jobs page's numbers: every row read, the ONE balance rule, development cards grouped before the cap, one "open"
 * classification for header / tiles / columns / list, filters that reach every number, and failed reads that say so.
 * @jest-environment jsdom
 */
import '@/lib/test-helpers/jsdom-text-encoder'
import { fireEvent, render } from '@testing-library/react'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
}))

import OpsClient from '@/app/ops/OpsClient'
import { HARNESS_OPS_JOBS } from '@/e2e/fixtures'
import { outstandingCents } from '@/lib/job-collection'
import { loadBoardPayments } from '@/lib/ops-board-money'
import { whenBucket, whenLabels, workClock } from '@/lib/ops-groups'
import { boardJobCollection } from '@/lib/job-status'
import { ymdInZone } from '@/lib/timezone'

beforeAll(() => { global.fetch = jest.fn(async () => ({ ok: false, json: async () => null })) as never })

const TZ = 'America/New_York'
const today = ymdInZone(new Date(), TZ)
const BASE = HARNESS_OPS_JOBS[0] as unknown as Record<string, unknown>
const mk = (id: string, over: Record<string, unknown>) => ({
  ...BASE, id, job_number: `26-${id}`, customer: { id: `c-${id}`, name: `Customer ${id}` }, development: null, catch_up: null,
  priority: 'normal', trades: [], status: 'sold', sale_date: today, scheduled_date: null, sale_amount: 1000, collected_cents: 0,
  invoice_tax_cents: 0, tm_invoiced_cents: null, tm_pending: null, allow_close_with_balance: null, close_balance_by: null,
  started_at: null, completed_at: null, ...over,
})
const board = (jobs: unknown[], props: Record<string, unknown> = {}) =>
  render(<OpsClient initialJobs={jobs as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} {...props} />).container
const text = (el: Element | null) => el?.textContent ?? ''
const tile = (c: HTMLElement, label: string) =>
  Array.from(c.querySelectorAll('[data-testid="filter-tiles"] button[aria-pressed]')).find((b) => text(b).startsWith(label)) as HTMLElement | undefined
const count = (c: HTMLElement, group: string) => c.querySelector(`[data-group="${group}"] [data-testid="group-count"]`)?.textContent ?? '0'
const header = (c: HTMLElement) => text(c.querySelector('[data-testid="money-line"]'))

describe('every row is read', () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `p${i}`, job_id: 'j1', amount_cents: 100, funding_status: null, paid_at: '2026-01-02' }))
  const db = (fail = false) => ({
    from: () => {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'in', 'order']) q[m] = () => q
      q.range = async (from: number, to: number) => (fail && from > 0 ? { data: null, error: { message: 'boom' } } : { data: rows.slice(from, to + 1), error: null })
      return q
    },
  })
  it('adds up payments past the 1,000-row stop', async () => {
    expect((await loadBoardPayments(db() as never, ['j1']))?.collected.j1).toBe(250000)
  })
  it('a failed later page is no answer at all, never a short total', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await loadBoardPayments(db(true) as never, ['j1'])).toBeNull()
  })
  it('payments unread: a dash and a note, no dollar figure', () => {
    const c = board([mk('a', { status: 'complete' })], { paymentsFailed: true })
    expect(text(tile(c, 'To collect')!)).toContain('—')
    expect(text(tile(c, 'To collect')!)).not.toContain('$')
    expect(text(c.querySelector('[data-group="to_collect"] [data-testid="column-total"]') ?? c)).toContain('— due')
    expect(c.textContent).toContain('Payments couldn’t load'.replace('’', "'"))
    // Paid or not is unknown, so no card claims it is unpaid or asks for money.
    const card = text(c.querySelector('[data-job-id="a"]')!)
    expect(card).toContain('Finished')
    expect(card).not.toMatch(/Unpaid|Collect payment/)
  })
  it('jobs unread: says so, never the new-company start page', () => {
    const c = board([], { loadFailed: true })
    expect(c.textContent).toContain("couldn't load")
    expect(c.textContent).not.toContain('No jobs yet')
  })
})

describe('what is still owed follows the one collection rule', () => {
  const jobs = [
    // Billed by the hour: no sale amount, $5,000 invoiced and unpaid.
    mk('tm', { status: 'complete', sale_amount: null, tm_invoiced_cents: 500000 }),
    // Force-closed by a super admin with a balance left: nothing more is owed.
    mk('forced', { status: 'complete', allow_close_with_balance: true, close_balance_by: 'u1', collected_cents: 20000 }),
    mk('plain', { status: 'complete', collected_cents: 25000 }),
  ]
  it('counts the hourly job and drops the written-off balance', () => {
    expect(jobs.map((j) => outstandingCents(boardJobCollection(j as never)))).toEqual([500000, 0, 75000])
    const c = board(jobs)
    expect(text(tile(c, 'To collect')!)).toContain('$5,750')
    expect(text(c.querySelector('[data-group="to_collect"] [data-testid="column-total"]'))).toBe('$5,750 due')
    expect(text(c.querySelector('[data-job-id="tm"]'))).toContain('$5,000 left')
  })
})

describe('developments are grouped before the 20 cap', () => {
  it('60 lots are one card that says 60', () => {
    const lots = Array.from({ length: 60 }, (_, i) => mk(`lot${i}`, { customer: { id: 'b1', name: 'Builder' }, development: { name: 'Oak Ridge', key: 'oak', lot: String(i + 1) } }))
    const c = board(lots)
    expect(c.textContent).toContain('60 jobs · 60 lots')
    expect(c.textContent).not.toContain('Show 20 more')
  })
})

describe('one classification for header, tiles, columns and list', () => {
  const lot = (i: number, over: Record<string, unknown>) => mk(`l${i}`, { development: { name: 'Oak Ridge', key: 'oak', lot: String(i) }, ...over })
  const jobs = [
    mk('a', {}), mk('b', { status: 'scheduled', scheduled_date: today }), mk('c', { status: 'in_progress' }), mk('d', { status: 'complete' }),
    // Finished with nothing to collect: the board calls these Done, so they are not open.
    lot(1, { status: 'complete', sale_amount: null, completed_at: new Date().toISOString() }),
    lot(2, { status: 'complete', sale_amount: null, completed_at: new Date().toISOString() }),
  ]
  it.each(['board', 'list'])('%s: the totals agree', (view) => {
    const c = board(jobs, { initialView: view })
    const columns = ['to_schedule', 'scheduled', 'in_progress', 'to_collect'].map((g) => Number(count(c, g)))
    expect(columns).toEqual([1, 1, 1, 1])
    expect(header(c)).toContain('4 open jobs')
    expect(header(c)).toContain('$4,000')
    expect(['To schedule', 'Scheduled', 'In progress'].map((l) => text(tile(c, l)!).replace(/\D/g, ''))).toEqual(['1', '1', '1'])
  })
  it('uses the company word', () => {
    const c = board(jobs, { orgProfile: { terms: { job: 'Project', jobs: 'Projects' }, nav: { order: [], hidden: [] } } })
    expect(header(c)).toContain('4 open projects')
  })
})

describe('filters reach every number', () => {
  const next = new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10)
  const jobs = [mk('now', { status: 'scheduled', scheduled_date: today }), mk('later', { status: 'scheduled', scheduled_date: next }), mk('open', {})]
  const pick = (c: HTMLElement, value: string) => fireEvent.change(c.querySelector('#ops-job-when-filter')!, { target: { value } })
  it('the date menu narrows header, tiles and columns, a tile keeps it, and the chart still counts every week', () => {
    const c = board(jobs)
    pick(c, 'w0')
    expect(header(c)).toContain('1 open job')
    expect(text(tile(c, 'Scheduled')!)).toContain('1')
    expect(tile(c, 'To schedule')).toBeUndefined()
    expect(c.querySelector('[aria-label^="Next week: "]')?.getAttribute('aria-label') ?? c.querySelector('[title^="Next week: "]')?.getAttribute('title')).toBe('Next week: 1 scheduled')
    fireEvent.click(tile(c, 'Scheduled')!)
    expect((c.querySelector('#ops-job-when-filter') as HTMLSelectElement).value).toBe('w0')
    expect(c.querySelectorAll('[data-job-id]')).toHaveLength(1)
  })
  it('a search whose only match is closed opens Done and counts it', () => {
    const c = board([mk('a', {}), mk('zed', { status: 'collected', completed_at: new Date().toISOString() })])
    fireEvent.change(c.querySelector('#ops-job-search')!, { target: { value: 'Customer zed' } })
    expect(text(c.querySelector('[data-testid="showing-count"]'))).toBe('Showing 1')
    expect(c.querySelector('[data-job-id="zed"]')).not.toBeNull()
  })
  it('a board with only old closed jobs still says they are there', () => {
    const c = board([mk('old', { status: 'collected', completed_at: '2020-01-01T12:00:00Z', sale_date: '2020-01-01' })])
    expect(c.textContent).toContain('1 older, search to find it')
  })
})

describe('the company week, and the schedule link', () => {
  it('a Sunday-start company counts its own weeks', () => {
    // Saturday Dec 26 2026; the next day starts a new week only when weeks start on Sunday.
    const now = new Date('2026-12-26T17:00:00Z')
    expect([whenBucket('2026-12-27', workClock(now, TZ)), whenBucket('2026-12-27', workClock(now, TZ, 0))]).toEqual(['w0', 'w1'])
    expect(whenLabels(workClock(now, TZ, 0)).w2.long).toBe('Week of Jan 3')
  })
  it('a booked job keeps "Open schedule" (its date, on a card and in the list)', () => {
    const c = board([mk('b', { status: 'scheduled', scheduled_date: today })])
    expect(c.querySelector('a[title="Open schedule"]')?.getAttribute('href')).toBe(`/ops/schedule?day=${today}`)
    expect(c.querySelector('[data-job-id="b"] a[title="Open schedule"]')?.getAttribute('href')).toBe(`/ops/schedule?day=${today}`)
    const list = board([mk('b', { status: 'scheduled', scheduled_date: today })], { initialView: 'list' })
    expect(list.querySelector('[data-job-id="b"] a[title="Open schedule"]')?.getAttribute('href')).toBe(`/ops/schedule?day=${today}`)
  })
})

describe('profit on the board is the report’s own rule (lib/job-cost-state.ts)', () => {
  const costs = (total: number) => ({ materials: total, labor: 0, other: 0, total, dealerFeeLine: 0, lineCount: total ? 1 : 0, hasMaterials: total !== 0, hasLabor: false, hasUnreviewed: false })
  it('running and finished apart; no costs or no price is counted, never shown as profit or loss', () => {
    const c = board([
      mk('a', { status: 'in_progress', job_costs: costs(400) }),
      mk('b', { status: 'complete', job_costs: costs(250) }),
      mk('c', { job_costs: costs(0) }), mk('d', { job_costs: costs(0) }),
      // Billed by the hour, nothing invoiced yet: $2,266 spent is not a $2,266 loss.
      mk('e', { status: 'in_progress', sale_amount: null, job_price: 0, job_costs: costs(2266) }),
      mk('f', { status: 'in_progress', sale_amount: null, job_price: 3000, tm_invoiced_cents: 300000, job_costs: costs(1000) }),
    ])
    expect(header(c)).toContain('Profit so far $2,600')
    expect(header(c)).toContain('Profit, finished $750')
    expect(header(c)).toContain('Costs not entered 2 ')
    expect(header(c)).toContain('Costs but no price yet 1 ')
    expect(header(c)).not.toContain('-$')
  })
  it('without financial access: no profit and no cost counts', () => {
    const c = board([mk('a', { status: 'in_progress', job_costs: costs(400) }), mk('c', { job_costs: costs(0) })], { canViewCompanyTotals: false })
    expect(header(c)).not.toMatch(/Profit|Costs/)
  })
})

describe('the cost gaps in the header', () => {
  it('a count shows only its jobs, with a way back', () => {
    const costs = (total: number) => ({ job_costs: { materials: total, labor: 0, permit: 0, other: 0, total } })
    const c = board([mk('a', costs(0)), mk('b', costs(400))])
    const shown = () => Array.from(c.querySelectorAll('[data-job-id]')).map((e) => e.getAttribute('data-job-id'))
    expect(shown().sort()).toEqual(['a', 'b'])
    fireEvent.click(c.querySelector('[data-testid="money-line"] button[aria-pressed]')!)
    expect(shown()).toEqual(['a'])
    expect(text(tile(c, 'To schedule')!)).toContain('1')
    expect(text(tile(c, 'To schedule')!)).not.toContain('2')
    fireEvent.click(c.querySelector('[data-testid="cost-filter"] button')!)
    expect(c.querySelector('[data-testid="cost-filter"]')).toBeNull()
    expect(shown().sort()).toEqual(['a', 'b'])
  })
})
