/** @jest-environment jsdom */
/** The menu keeps its links between pages, and drops them when the answer fails or someone signs in or out elsewhere. */
import '@testing-library/jest-dom'
import { act, cleanup, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ usePathname: () => '/today', useRouter: () => ({ push: jest.fn(), refresh: jest.fn(), replace: jest.fn() }) }))

import { NAV_SESSION_KEY, savedNavAnswer, saveNavAnswer } from '@/lib/nav-cache'
import Nav from '@/components/Nav'

const answer = (permissions: string[]) => ({ role: 'office', fullAccess: false, permissions, org: { name: 'Acme' }, flags: {} })

let now = 1_000_000
let next: { ok: boolean; status: number; body: unknown } | 'never'
beforeAll(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  global.fetch = jest.fn((url: string) => {
    if (!String(url).includes('effective-permissions') || next === 'never') return new Promise(() => undefined)
    const r = next
    return Promise.resolve({ ok: r.ok, status: r.status, json: () => Promise.resolve(r.body) })
  }) as unknown as typeof fetch
})
afterEach(cleanup)

async function openPage(reply: typeof next) {
  next = reply
  now += 60_000 // past the 5 s shared fetch
  render(<Nav />)
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const invoicesLinks = () => screen.queryAllByRole('link', { name: 'Customers', hidden: true }).length

it('keeps the links on the next page, and a new answer replaces the old one', async () => {
  await openPage({ ok: true, status: 200, body: answer(['customers:view']) })
  expect(invoicesLinks()).toBeGreaterThan(0)
  cleanup()
  await openPage('never')
  expect(invoicesLinks()).toBeGreaterThan(0)
  cleanup()
  await openPage({ ok: true, status: 200, body: answer([]) })
  expect(invoicesLinks()).toBe(0)
  expect(savedNavAnswer()).toEqual(answer([]))
})

it('a failed answer clears what was saved and what was on screen', async () => {
  saveNavAnswer(answer(['customers:view']))
  await openPage({ ok: false, status: 401, body: { error: 'no' } })
  expect(invoicesLinks()).toBe(0)
  expect(savedNavAnswer()).toBeNull()
})

it('a sign-in or sign-out in another tab drops the saved answer', async () => {
  saveNavAnswer(answer(['customers:view']))
  window.localStorage.setItem(NAV_SESSION_KEY, 'written-by-another-tab')
  expect(savedNavAnswer()).toBeNull()
  await openPage('never')
  expect(invoicesLinks()).toBe(0)
})
