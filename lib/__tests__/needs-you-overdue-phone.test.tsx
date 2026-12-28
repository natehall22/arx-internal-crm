import React from 'react'
import { fireEvent, render } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))

import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'
import type { NeedsYouRow } from '@/lib/needs-you-strip'

/** On a phone the Overdue pill is hidden when a row has a detail: line 3 says it, once. */
const row = (key: string, sentence: string, over: Partial<NeedsYouRow> = {}) => ({ key, sentence, rank: 1, tag: 'overdue', ...over }) as unknown as NeedsYouRow
const show = (r: NeedsYouRow) => {
  const { container } = render(<NeedsYouStrip list={{ rows: [r], upcoming: [], more: [], total: 1, hiddenOldAppointments: 0 } as never} />)
  return Array.from(container.querySelectorAll(`[data-needs-row="${r.key}"] .sm\\:hidden`)).map((e) => e.textContent)
}

it('says Overdue on a phone only when the row does not already say it is late', () => {
  expect(show(row('a', 'Pat: crew not marked done', { detail: 'Job 26-0044' }))).toContain('Overdue · ')
  expect(show(row('b', 'Pat: invoice overdue', { detail: '$500' }))).not.toContain('Overdue · ')
  expect(show(row('c', 'Pat: invoice open', { detail: '5 days late' }))).not.toContain('Overdue · ')
  expect(show(row('d', 'Pat: needs a crew', { detail: 'Job 26-0045', tag: 'crew' }))).not.toContain('Overdue · ')
})

it('opening "other problems" lists them on their own line, with the icon and button kept at the top', () => {
  const r = row('o', 'Pat: invoice overdue', { others: [{ href: '/ops/jobs/j1', label: 'needs a crew' }], action: { href: '/x', label: 'Open' } })
  const { container } = render(<NeedsYouStrip list={{ rows: [r], upcoming: [], more: [], total: 1, hiddenOldAppointments: 0 } as never} />)
  const li = container.querySelector('[data-needs-row="o"]')!
  expect(li.className).not.toContain('items-start')
  fireEvent.click(container.querySelector('button[aria-expanded="false"]')!)
  expect(li.className).toContain('!items-start')
  expect(li.lastElementChild!.tagName).toBe('UL')
  expect(li.lastElementChild!.textContent).toBe('needs a crew')
})
