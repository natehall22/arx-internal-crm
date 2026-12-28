/** @jest-environment jsdom */
import '@/lib/test-helpers/jsdom-text-encoder'
import { fireEvent, render as rtlRender } from '@testing-library/react'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

// Browser-only helpers (Nav's permission fetch, live updates) are not under test here.
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({ auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } }) }))

import OpsClient from '@/app/ops/OpsClient'
import { HARNESS_OPS_JOBS, HARNESS_LOT_JOBS } from '@/e2e/fixtures'

// The board's effects (live updates, background fetches) need a browser; keep them inert so only what is on screen is tested.
beforeAll(() => {
  Object.assign(globalThis, {
    EventSource: class { close() {} addEventListener() {} removeEventListener() {} },
    fetch: jest.fn(() => new Promise(() => {})),
  })
})

const TZ = 'America/New_York'
const base = HARNESS_OPS_JOBS[0] as Record<string, unknown>
const mk = (id: string, over: Record<string, unknown>) => ({ ...base, id, job_number: `T-${id}`, scheduled_date: null, assigned_crew: null, assigned_sub: null, sale_amount: 10000, collected_cents: 0, ...over })
const recent = new Date(Date.now() - 3 * 86400000).toISOString()

const JOBS = [
  ...HARNESS_LOT_JOBS,
  mk('hold', { status: 'on_hold', paused_from_status: 'scheduled' }),
  mk('prog', { status: 'in_progress' }),
  mk('collect', { status: 'complete' }),
  mk('paid', { status: 'complete', collected_cents: 1000000 }),
  mk('lot-complete', { status: 'complete', sale_amount: null, completed_at: recent }),
  mk('done', { status: 'collected', completed_at: recent }),
  mk('cancelled', { status: 'cancelled' }),
] as Array<Record<string, unknown> & { id: string; status: string }>
const live = JOBS.filter((j) => j.status !== 'cancelled' && j.id !== 'done').map((j) => j.id)

const ids = (html: string) => Array.from(html.matchAll(/data-job-id="([^"]+)"/g)).map((m) => m[1])
const markup = () => rtlRender(<OpsClient initialJobs={JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />).container.innerHTML

/** The board as a person sees it with every development card tapped open (and its lots shown): nothing may be missing. */
const renderExpanded = () => {
  const { container } = rtlRender(<OpsClient initialJobs={JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)
  for (let i = 0; i < 20; i++) {
    const closed = container.querySelector('button[aria-expanded="false"][aria-label$="Expand"]') as HTMLElement | null
    if (!closed) break
    fireEvent.click(closed)
  }
  Array.from(container.querySelectorAll('button')).filter((b) => b.textContent === 'Show lots').forEach((b) => fireEvent.click(b))
  return container.innerHTML
}
const render = () => renderExpanded()

describe('Work board: rows keep what the old cards had', () => {
  it('an on-hold row has a Resume button; a To-collect row keeps Email certificate', () => {
    const html = render()
    const row = (id: string) => { const i = html.indexOf(`data-job-id="${id}"`); return html.slice(i, html.indexOf('</li>', i)) }
    expect(row('hold')).toContain('>Resume<')
    expect(row('collect')).toContain('Email certificate')
    expect(row('collect')).toContain('Collect payment')
  })
  it('an owner we cannot name says "Former user", never a bare mark', () => {
    const html = rtlRender(<OpsClient initialJobs={[{ ...JOBS[0], owner_user_id: 'gone' }] as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} jobOwners={{ people: [], defaultOwnerId: null }} />).container.innerHTML
    expect(html).toContain('Former user')
    expect(html).not.toContain('>?<')
  })
})

describe('Work board: no job is lost', () => {
  it('list: every open job once, no cancelled job; the recent done job is inside the Done fold', () => {
    const got = ids(render())
    for (const id of [...live, 'done']) expect(got.filter((g) => g === id)).toHaveLength(1)
    expect(got).not.toContain('cancelled')
  })

  it('one job is drawn once in either view, and Calendar is a link to the existing month view', () => {
    const { container, getByRole, getAllByRole } = rtlRender(<OpsClient initialJobs={JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)
    expect(container.querySelector('[data-testid="board"]')).not.toBeNull()
    // Two of them: the phone's button and the one in the computer's view switch.
    for (const a of getAllByRole('link', { name: 'Calendar' })) expect(a.getAttribute('href')).toBe('/ops/schedule?view=month')
    fireEvent.click(getByRole('button', { name: 'List' }))
    expect(container.querySelector('[data-testid="board"]')).toBeNull()
    expect(container.querySelector('[data-testid="table-head"]')).not.toBeNull()
    expect(document.cookie).toContain('ops_view_=list')
  })

  it('without company-money access there is no total, no balance and no pipeline value', () => {
    const jobs = [mk('part', { status: 'complete', collected_cents: 250000 })]
    const html = rtlRender(<OpsClient initialJobs={jobs as never} orgId="o" canViewProfitability={false} timeZone={TZ} />).container.innerHTML
    expect(html).not.toContain('column-total')
    expect(html).not.toContain(' left</span>')
    expect(html).not.toContain('$7,500')
    expect(html).not.toContain('Pipeline value')
    const money = rtlRender(<OpsClient initialJobs={jobs as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />).container.innerHTML
    expect(money).toContain('$7,500')
  })

  it('a card says when costs (from In progress on) or a price were never entered, only to someone with job costs', () => {
    const jobs = [
      mk('nocost', { status: 'in_progress', job_costs: { total: 0 } }), mk('done-nocost', { status: 'complete', completed_at: recent, job_costs: { total: 0 } }),
      mk('early', { status: 'scheduled', scheduled_date: '2099-01-05', job_costs: { total: 0 } }), mk('early-noprice', { status: 'sold', sale_amount: null, job_costs: { total: 0 } }),
      mk('noprice', { status: 'scheduled', sale_amount: null, job_costs: { total: 500 } }), mk('fine', { status: 'in_progress', job_costs: { total: 500 } }), mk('unread', { status: 'in_progress', job_costs: null }),
    ]
    const notes = (canViewProfitability: boolean) => {
      const { container, unmount } = rtlRender(<OpsClient initialJobs={jobs as never} orgId="o" canViewProfitability={canViewProfitability} canViewCompanyTotals timeZone={TZ} />)
      const out = Array.from(container.querySelectorAll('[data-cost-gap]')).map((e) => `${e.closest('[data-job-id]')!.getAttribute('data-job-id')}: ${e.textContent}`).sort()
      unmount()
      return out
    }
    expect(notes(true)).toEqual(['done-nocost: Costs not entered', 'early-noprice: No price yet', 'nocost: Costs not entered', 'noprice: No price yet'])
    expect(notes(false)).toEqual([])
  })
  it('tiles leave out what has nothing to say and filter the board', () => {
    const jobs = [mk('a', { status: 'sold', sale_date: new Date().toISOString().slice(0, 10) }), mk('b', { status: 'in_progress' })]
    const { container } = rtlRender(<OpsClient initialJobs={jobs as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)
    const tiles = () => Array.from(container.querySelectorAll('[data-testid="filter-tiles"] button[aria-pressed]')) as HTMLElement[]
    expect(tiles().map((t) => t.textContent)).not.toEqual(expect.arrayContaining([expect.stringContaining('To collect')]))
    fireEvent.click(tiles().find((t) => t.textContent!.includes('In progress'))!)
    expect(ids(container.innerHTML)).toEqual(['b'])
  })

  it('a lot job with no sale amount that is complete is Done, not To collect', () => {
    const html = render()
    const done = html.slice(html.indexOf('id="work-group-done"'))
    expect(done).toContain('data-job-id="lot-complete"')
    const collect = html.slice(html.indexOf('id="work-group-to_collect"'), html.indexOf('id="work-group-done"'))
    expect(collect).not.toContain('lot-complete')
  })

  it('column counts equal the jobs in each column', () => {
    const { container } = rtlRender(<OpsClient initialJobs={JOBS.filter((j) => !j.development) as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)
    const columns = Array.from(container.querySelectorAll('[data-group]'))
    expect(columns.length).toBeGreaterThanOrEqual(4)
    for (const column of columns) expect(column.querySelector('[data-testid="group-count"]')!.textContent).toBe(String(column.querySelectorAll('[data-job-id]').length))
  })

  it('a development is collapsed by default (lots behind a tap) and opens by itself on a filter or a flagged job', () => {
    const html = markup()
    expect(html).toContain('Oak Ridge Estates')
    // Collapsed or auto-opened (flagged job): either way the head says which, and a calm one hides its lots.
    const heads = Array.from(html.matchAll(/aria-expanded="(true|false)"[^>]*aria-label="Oak Ridge Estates[^"]*"/g)).map((m) => m[1])
    expect(heads.length).toBeGreaterThan(0)
    const { container } = rtlRender(<OpsClient initialJobs={JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)
    const head = container.querySelector('button[aria-label^="Oak Ridge Estates"]') as HTMLElement
    const wasOpen = head.getAttribute('aria-expanded') === 'true'
    // Open only because a lot is overdue / urgent / stuck; otherwise it must start closed.
    const flagged = Boolean(head.parentElement!.querySelector(':scope > p.text-red-700'))
    expect(wasOpen).toBe(flagged)
  })
})

describe('a builder’s lot leads its card', () => {
  it.each(['board', 'list'])('%s: the lot number first, the development and builder under it', (view) => {
    const jobs = [mk('lot', { status: 'sold', priority: 'urgent', customer: { id: 'b', name: 'DR Horton' }, development: { name: 'Oak Ridge', key: 'oak ridge', lot: '204' } })]
    const { container } = rtlRender(<OpsClient initialJobs={jobs as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} initialView={view as 'board'} />)
    const row = container.querySelector('[data-job-id="lot"]')!
    expect(row.querySelector('[data-lot]')!.textContent).toBe('Urgent · Lot 204')
    expect(Array.from(row.querySelectorAll('[data-lot-under]')).map((e) => e.textContent)).toEqual(['Oak Ridge', 'DR Horton'])
  })
})
