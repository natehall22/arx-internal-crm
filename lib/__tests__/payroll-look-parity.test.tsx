/** Restyling payroll must not change what it says or does. The snapshot was written by running this file on the screens BEFORE the restyle (origin/main 3cea5d3b) with the same sample data. */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { MY_PAY, PAY_WEEK } from '@/e2e/fixtures'
import { formatDateShort } from '@/lib/format'
import MyPayClient from '@/components/payroll/MyPayClient'
import PayWeekClient from '@/components/payroll/PayWeekClient'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: jest.fn() }) }))
// Counts climb on screen over time: draw the final number, so a busy machine cannot change the snapshot.
jest.mock('@/components/ui/count-to', () => ({ CountTo: ({ value }: { value: number }) => value }))
jest.mock('@/components/ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

// The snapshot was written in 2026, and a date from another year shows its year: hold the day still, leave the timers real.
beforeAll(() => {
  const real = Date
  const now = real.parse('2026-12-29T17:00:00Z')
  global.Date = class extends real {
    constructor(...a: unknown[]) { super(...((a.length ? a : [now]) as [number])) }
    static now() { return now }
  } as DateConstructor
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})

const base = PAY_WEEK as unknown as Record<string, unknown>
const WEEKS: Record<string, Record<string, unknown>> = {
  'needs you': base,
  'blocked by a weekly minimum': { ...base, canApprove: false, blockedBy: { code: 'minimum_unanswered', text: 'Answer the weekly minimum for 1 person first.', count: 1 } },
  'not an owner': { ...base, viewer: { canApprove: false, canEditSchedule: false } },
  approved: { ...base, state: 'approved', nextWeek: { periodId: 'n', weekEnding: '2026-11-01', payDate: '2026-11-06', fixes: [{ id: 'f1', name: 'Jordan Vale', amount: -120, reason: 'Closed with a partner' }] } },
  empty: { ...base, people: [], jobs: [], waiting: [], needs: [], warnings: [], advances: [], earlier: [], canApprove: false, totals: { amount: 0, people: 0 } },
}

let calls: string[] = []
const serve = (week: unknown) => {
  calls = []
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`)
    const u = String(url)
    const body = u.includes('/previews') ? { state: { sends: {}, noEmail: ['u-riley'], schedule: { auto: false, weekday: 1, hour: 9 }, canEditSchedule: true } }
      : u.includes('/accounting') ? { state: { configured: true, toWords: 'Becky', status: 'sent', atWords: '8:31 AM' } }
      : u.includes('/approve') ? { total: PAY_WEEK.totals.amount, people: PAY_WEEK.totals.people }
      : u.includes('/email') ? { sent: 6, skipped: 0, failed: 0 }
      : u.includes('/me/pay') ? MY_PAY : week
    return { ok: true, status: 200, json: async () => body }
  }) as never
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

/** Every amount (one entry each time it shows), every button and every link on the screen. */
function said() {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const money: string[] = []
  for (let n = walk.nextNode(); n; n = walk.nextNode()) money.push(...(n.textContent?.match(/[-+−]?\$\d[\d,]*(\.\d\d)?/g) ?? []))
  const name = (el: Element) => (el.getAttribute('aria-label') || el.textContent || '').replace(/[›\s]+/g, ' ').trim()
  return {
    money: money.sort(),
    buttons: Array.from(document.querySelectorAll('button')).map((b) => `${name(b)}${b.disabled ? ' [off]' : ''}`).sort(),
    links: Array.from(document.querySelectorAll('a')).map((a) => `${name(a)} -> ${a.getAttribute('href')}`).sort(),
  }
}
/** Which of these words are on the screen: names, jobs, addresses, reasons and each line's math. */
function shows(words: unknown[]) {
  const text = document.body.textContent ?? ''
  // A date inside a sentence may be drawn in words ("Oct 12"): the same sentence.
  const inWords = (w: string) => w.replace(/\d{4}-\d{2}-\d{2}/g, (d) => formatDateShort(d))
  return (words.filter(Boolean) as string[]).filter((w) => text.includes(w) || text.includes(inWords(w))).sort()
}
const wordsOf = (w: any) => Array.from(new Set([
  ...w.people.flatMap((p: any) => [p.name, p.roleLabel, ...p.lines.flatMap((l: any) => [l.what, l.math])]),
  ...w.jobs.flatMap((j: any) => [j.address, ...j.paid.flatMap((x: any) => [x.name, x.math])]),
  ...w.waiting.flatMap((x: any) => [x.jobNumber, x.address, x.reason]),
  ...w.needs.flatMap((n: any) => [n.name, n.text, n.what, ...(n.names ?? [])]),
  ...w.warnings.map((x: any) => x.text),
  ...w.advances.flatMap((a: any) => [a.name, a.note, a.rule]),
]))

describe('payroll screens say and do the same after the restyle', () => {
  for (const [label, week] of Object.entries(WEEKS)) {
    it(`Pay this week: ${label}`, async () => {
      serve(week)
      const { unmount } = render(<PayWeekClient />)
      await screen.findByText(label === 'approved' ? 'Total paid' : 'Total to pay')
      await flush()
      for (const p of (week as any).people) fireEvent.click(screen.getByRole('button', { name: new RegExp(`${p.name}.*${p.roleLabel}`) }))
      const people = { ...said(), words: shows(wordsOf(week)) }
      fireEvent.mouseDown(screen.getByRole('tab', { name: /By job/ }), { button: 0 })
      const jobs = { ...said(), words: shows(wordsOf(week)) }
      expect({ people, jobs, asked: [...calls].sort() }).toMatchSnapshot()
      unmount()
    })
  }

  it('Approve sends the same request', async () => {
    serve(base)
    render(<PayWeekClient />)
    await screen.findByText('Total to pay')
    fireEvent.click(screen.getByRole('button', { name: /^Approve/ }))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toMatchSnapshot()
    await act(async () => { fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => /^Approve/.test(b.textContent ?? ''))!) })
    await flush()
    expect(calls.filter((c) => c.startsWith('POST'))).toMatchSnapshot()
  })

  it('My pay', async () => {
    serve(base)
    render(<MyPayClient />)
    await screen.findByText(/My pay/)
    for (const b of screen.getAllByRole('button', { expanded: false })) fireEvent.click(b)
    const all = [...MY_PAY.thisWeek, ...MY_PAY.coming, ...MY_PAY.paid.flatMap((p) => p.lines)]
    expect({ ...said(), words: shows(all.flatMap((l) => [l.title, l.why, l.math])) }).toMatchSnapshot()
  })
})
