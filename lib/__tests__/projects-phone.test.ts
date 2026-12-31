/** @jest-environment node */
/** The Projects page on a phone with category colors on: its boxes, money and today's count. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { boxMoney, ProjectsPhoneTop, type PhoneBox } from '@/components/ops/ProjectsPhoneTop'
import { loadTodaysJobIds } from '@/lib/today-crews'

describe('the phone top', () => {
  it('money: never cents, thousands from $100,000', () => {
    expect(boxMoney(240000).short).toBe('$2,400')
    expect(boxMoney(240049).short).toBe('$2,400')
    expect(boxMoney(9999900).short).toBe('$99,999')
    expect(boxMoney(10000000).short).toBe('$100.0K')
    expect(boxMoney(12453200)).toEqual({ short: '$124.5K', full: '$124,532' })
    expect(boxMoney(123456700).short).toBe('$1,234.6K')
  })

  const box = (p: Partial<PhoneBox>): PhoneBox => ({ key: 'stuck', label: 'Stuck', meaning: 'late', value: 0, selected: false, onPick: () => {}, ...p })
  const top = (boxes: PhoneBox[], totals: Array<{ label: string; value: string }> = []) =>
    renderToStaticMarkup(createElement(ProjectsPhoneTop, { heading: '19 open projects', totalsLabel: 'Project totals', totals, more: null, boxes, missing: [] }))

  it('zero is calm, a big number keeps its whole amount in its name, an unread one is a dash', () => {
    expect(top([box({})])).toContain('data-tint="stone"')
    expect(top([box({ value: 10 })])).toContain('data-tint="rose"')
    expect(top([box({ key: 'to_collect', label: 'To collect', meaning: 'owed', value: 12453200, money: true })])).toContain('aria-label="To collect: $124,532"')
    expect(top([box({ value: null, meaning: 'today' })])).toContain('could not load')
  })

  it('no money figures, no totals button', () => {
    expect(top([])).not.toContain('Project totals')
    expect(top([], [{ label: 'Pipeline value', value: '$1' }])).toContain('Project totals')
  })
})

describe("today's jobs, by the Today page's rule", () => {
  const rows: Record<string, unknown[]> = {
    work_orders: [
      { id: 'w1', job_id: 'a', trade: 'roofing', status: 'scheduled', assigned_sub_id: null, scheduled_date: '2026-12-31', install_days: 1 },
      { id: 'w2', job_id: 'a', trade: 'gutters', status: 'scheduled', assigned_sub_id: null, scheduled_date: '2026-12-31', install_days: 1 },
      // Started yesterday: the Today page lists a booking on the day it starts.
      { id: 'w3', job_id: 'b', trade: 'roofing', status: 'scheduled', assigned_sub_id: null, scheduled_date: '2026-12-30', install_days: 2 },
    ],
    production_jobs: [
      { id: 'a', job_number: '1', address_text: 'x', status: 'scheduled', scheduled_date: '2026-12-31' },
      { id: 'b', job_number: '2', address_text: 'y', status: 'in_progress', scheduled_date: '2026-12-30' },
      { id: 'c', job_number: '3', address_text: 'z', status: 'scheduled', scheduled_date: '2026-12-31' },
    ],
  }
  const fake = () => {
    const from = (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'neq', 'not', 'gte', 'lte', 'in', 'order', 'is', 'or', 'limit']) q[m] = () => q
      q.range = async () => ({ data: rows[table] ?? [], error: null })
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(ok)
      return q
    }
    return { from } as never
  }
  it('each job once, on the company day', async () => {
    // 2 am UTC on Jan 1 is still Dec 31 in New York.
    expect((await loadTodaysJobIds(fake(), 'org', 'America/New_York', new Date('2027-01-01T02:00:00Z'))).sort()).toEqual(['a', 'c'])
  })
})
