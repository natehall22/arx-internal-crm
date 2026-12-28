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
