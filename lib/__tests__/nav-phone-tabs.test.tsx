/** @jest-environment jsdom */
/** The phone's section tabs: /ops is also the start of /ops/schedule, and only one tab may be current. */
import { act, render } from '@testing-library/react'

jest.mock('next/navigation', () => ({ usePathname: () => '/ops/schedule', useRouter: () => ({ push: jest.fn(), refresh: jest.fn(), replace: jest.fn() }) }))

import Nav from '@/components/Nav'

it('marks the longest matching section tab only', async () => {
  const body = { role: 'admin', fullAccess: true, permissions: [], org: { name: 'Acme' }, flags: {} }
  global.fetch = jest.fn((url: string) => (String(url).includes('effective-permissions') ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }) : new Promise(() => undefined))) as unknown as typeof fetch
  const { container } = render(<Nav />)
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  const on = container.querySelectorAll('.look-toptabs [aria-current="page"]')
  expect(Array.from(on, (a) => a.getAttribute('href'))).toEqual(['/ops/schedule'])
})
