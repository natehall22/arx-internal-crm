import React from 'react'
import { fireEvent, render } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))

import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import type { Queue } from '@/lib/today'

/** Three or more alike (overdue invoices, unsigned quotes) are one line until opened; the headline still counts every one. */
const item = (id: string, title: string, extra: object = {}) => ({ id, title, detail: '$100.00 owed · 4 days overdue', href: `/x/${id}`, ref: '', note: '', ...extra })
const unpaid = (n: number, cents?: number): Queue => ({ id: 'unpaid-invoices', title: 'Unpaid invoices', count: n, empty: '', overdue: n, oldestDays: 19, ...(cents ? { overdueCents: cents } : {}), items: Array.from({ length: n }, (_, i) => item(`i${i}`, `Payer ${i}`, { overdue: true })) })
const quotes = (ids: string[]): Queue => ({ id: 'unsigned-proposals', title: 'Quotes', count: ids.length, empty: '', oldestDays: 16, items: ids.map((id) => item(id, `Signer ${id}`)) })
const list = (queues: Queue[]) => buildNeedsYouList({ queues, health: null, strip: [], caps: { edit: false, billing: false } })
const rows = (c: HTMLElement) => c.querySelectorAll('[data-needs-row]')

it('folds 3 overdue invoices and 3 unsigned quotes, and opens to every one', () => {
  const needs = list([unpaid(4, 981000), quotes(['q1', 'q2', 'q3', 'held-q4'])])
  expect(needs.total).toBe(8)
  expect(needs.groups?.map((g) => [g.row.sentence, g.row.detail])).toEqual([['4 overdue invoices, $9,810', 'oldest 19 days'], ['3 quotes waiting for a signature', 'oldest 16 days']])
  const view = render(<NeedsYouStrip list={needs} />)
  expect(view.getByRole('heading', { name: '8 things need you' })).toBeTruthy()
  // Two folded lines and the held quote, which has its own thing to do.
  expect(rows(view.container)).toHaveLength(3)
  fireEvent.click(view.getByRole('button', { name: 'Show 4 overdue invoices, $9,810' }))
  expect(rows(view.container)).toHaveLength(8)
})

it('says no amount without one, and leaves two alike as they are', () => {
  expect(list([unpaid(3)]).groups?.[0].row.sentence).toBe('3 overdue invoices')
  expect(list([unpaid(2, 5000), quotes(['q1', 'q2'])]).groups).toBeUndefined()
})

/** The loaders give at most 8 rows; the heading, the folded line, the chip and where it leads still say every one. */
it.each([3, 8, 12])('agrees with itself at %i overdue invoices and quotes over a week', (n) => {
  const cut = (q: Queue): Queue => ({ ...q, items: q.items.slice(0, 8) })
  const stale: Queue = { ...cut(quotes(Array.from({ length: n }, (_, i) => `q${i}`))), overWeek: true }
  // "+ N more" of the unpaid list would count invoices not yet due.
  const owed = { ...cut(unpaid(n)), count: n + 30 }
  const needs = buildNeedsYouList({ queues: [owed, stale], health: null, strip: [], caps: { edit: true, billing: true } })
  expect(needs.total).toBe(2 * n)
  expect(needs.more).toEqual([])
  expect(needs.groups?.map((g) => [g.row.sentence, g.count, g.row.action?.href])).toEqual([
    [`${n} overdue invoices`, n, n > 8 ? '/billing?show=overdue' : undefined],
    [`${n} quotes waiting over a week`, n, n > 8 ? '/proposals?view=sent' : undefined],
  ])
  if (n > 8) expect(needs.groups?.map((g) => g.row.action?.label)).toEqual([`See all ${n}`, 'See quotes'])
  const view = render(<NeedsYouStrip list={needs} />)
  expect(view.getByRole('heading', { name: `${2 * n} things need you` })).toBeTruthy()
  if (n > 8) {
    fireEvent.click(view.getByRole('button', { name: `See all (${2 * n})` }))
    expect(rows(view.container)).toHaveLength(16)
    expect(view.getByRole('link', { name: '4 more overdue invoices in Billing' })).toBeTruthy()
    expect(view.getByRole('button', { name: `Money ${n}` })).toBeTruthy()
  }
})

it('keeps the keyboard after "Show all", keeps a job’s other problem on its own row, and says "At least" for a cut, scoped list', () => {
  const withJob = unpaid(3)
  withJob.items[0] = { ...withJob.items[0], jobId: 'j1' }
  const health = { generatedAt: '', count: 1, appointments: [], jobs: [{ jobId: 'j1', jobNumber: '26-1', status: 'complete', problems: [{ code: 'permit_pending', fixHref: '', blocksPay: false }] }] }
  const needs = buildNeedsYouList({ queues: [withJob], health: health as never, strip: [], caps: { edit: true, billing: true } })
  expect(needs.rows.filter((r) => r.group === 'overdue-invoices').map((r) => r.action?.href)).toContain('/ops/jobs/j1?fix=invoice_overdue')
  expect(needs.rows.find((r) => r.key === 'job:j1')?.group).toBeUndefined()
  const view = render(<NeedsYouStrip list={needs} />)
  fireEvent.click(view.getByRole('button', { name: 'Show 3 overdue invoices' }))
  expect(document.activeElement?.closest('[data-needs-row]')?.getAttribute('data-needs-row')).toBe('unpaid-invoices:i0')
  expect(list([{ ...unpaid(3), short: true }]).groups?.[0].row.sentence).toBe('At least 3 overdue invoices')
})

/** "N of M done today" and "Fix it" go by row keys: a key that changed with the count would call an unpaid invoice cleared. */
it.each([3, 9])('keeps every other key when one of %i is paid and signed', (n) => {
  const owed = (from: number): Queue => {
    const q = unpaid(n)
    // Every other invoice is on a job; the loaders give at most 8 rows.
    const items = q.items.map((i, k) => (k % 2 ? i : { ...i, jobId: 'j1', ref: `Job 26-1 · Invoice ${k}` })).slice(from)
    return { ...q, count: items.length, overdue: items.length, items: items.slice(0, 8) }
  }
  const signed = (from: number): Queue => {
    const q = quotes(Array.from({ length: n }, (_, i) => `q${i}`))
    const items = q.items.slice(from)
    return { ...q, count: items.length, items: items.slice(0, 8) }
  }
  const health = { generatedAt: '', count: 1, appointments: [], jobs: [{ jobId: 'j1', jobNumber: '26-1', status: 'complete', problems: [{ code: 'permit_pending', fixHref: '', blocksPay: false }] }] }
  const keys = (from: number) => buildNeedsYouList({ queues: [owed(from), signed(from)], health: health as never, strip: [], caps: { edit: true, billing: true } }).rows.map((r) => r.key)
  const before = keys(0)
  const after = keys(1)
  // Only the two that were dealt with leave; the job's own row (its permit) stays beside its invoices.
  expect(before.filter((k) => !after.includes(k)).sort()).toEqual(['unpaid-invoices:i0', 'unsigned-proposals:q0'])
  expect(after).toContain('job:j1')
})
