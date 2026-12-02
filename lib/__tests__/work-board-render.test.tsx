/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

import OpsClient from '@/app/ops/OpsClient'
import { HARNESS_OPS_JOBS, HARNESS_LOT_JOBS } from '@/e2e/fixtures'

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
const render = (view: 'list' | 'board') => renderToStaticMarkup(<OpsClient initialView={view} initialJobs={JOBS as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} />)

describe('Work board: rows keep what the old cards had', () => {
  it('an on-hold row has a Resume button; a To-collect row keeps Email certificate', () => {
    const html = render('list')
    const row = (id: string) => { const i = html.indexOf(`data-job-id="${id}"`); return html.slice(i, html.indexOf('</li>', i)) }
    expect(row('hold')).toContain('Resume →')
    expect(row('collect')).toContain('Email certificate')
    expect(row('collect')).toContain('Collect payment')
  })
  it('an owner we cannot name says "Former user", never a bare mark', () => {
    const html = renderToStaticMarkup(<OpsClient initialView="list" initialJobs={[{ ...JOBS[0], owner_user_id: 'gone' }] as never} orgId="o" canViewProfitability canViewCompanyTotals timeZone={TZ} jobOwners={{ people: [], defaultOwnerId: null }} />)
    expect(html).toContain('Former user')
    expect(html).not.toContain('>?<')
  })
})

describe('Work board: no job is lost', () => {
  it('list: every open job once, no cancelled job; the recent done job is inside the Done fold', () => {
    const got = ids(render('list'))
    for (const id of [...live, 'done']) expect(got.filter((g) => g === id)).toHaveLength(1)
    expect(got).not.toContain('cancelled')
  })

  it('old board: every open job once (columns + On hold lane + Done list), no cancelled job', () => {
    const got = ids(render('board'))
    for (const id of [...live, 'done']) expect(got.filter((g) => g === id)).toHaveLength(1)
    expect(got).not.toContain('cancelled')
  })

  it('a lot job with no sale amount that is complete is Done, not To collect', () => {
    const html = render('list')
    const done = html.slice(html.indexOf('id="work-group-done"'))
    expect(done).toContain('data-job-id="lot-complete"')
    const collect = html.slice(html.indexOf('id="work-group-to_collect"'), html.indexOf('id="work-group-done"'))
    expect(collect).not.toContain('lot-complete')
  })

  it('stage strip counts equal the jobs in each group', () => {
    const html = render('list')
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

  it('a development of three lots is open in the list', () => {
    const html = render('list')
    expect(html).toContain('Oak Ridge Estates')
    for (const id of ['job-5', 'job-6', 'job-7']) expect(ids(html)).toContain(id)
  })
})
