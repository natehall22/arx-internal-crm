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

  it('the Old board is gone: no switch, no column board, no view prop', () => {
    const { container } = rtlRender(<OpsClient initialJobs={JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)
    expect(Array.from(container.querySelectorAll('button')).some((b) => /old board/i.test(b.textContent ?? ''))).toBe(false)
    expect(container.querySelector('[data-column]')).toBeNull()
    expect(container.querySelector('[data-lane]')).toBeNull()
  })

  it('a lot job with no sale amount that is complete is Done, not To collect', () => {
    const html = render()
    const done = html.slice(html.indexOf('id="work-group-done"'))
    expect(done).toContain('data-job-id="lot-complete"')
    const collect = html.slice(html.indexOf('id="work-group-to_collect"'), html.indexOf('id="work-group-done"'))
    expect(collect).not.toContain('lot-complete')
  })

  it('stage strip counts equal the jobs in each group', () => {
    const html = render()
    const sections = html.split(/<section[^>]*id="work-group-/).slice(1)
    const strip = Array.from(html.matchAll(/href="#work-group-([a-z_]+)"[^>]*>[\s\S]*?<\/a>/g))
    expect(strip.length).toBe(5)
    for (const sec of sections) {
      const key = sec.slice(0, sec.indexOf('"'))
      const n = ids(sec.split('</section>')[0]).length
      const tile = strip.find((m) => m[1] === key)![0]
      expect(tile.replace(/<[^>]+>/g, ' ')).toMatch(new RegExp(`\\b${n}\\b`))
    }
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
