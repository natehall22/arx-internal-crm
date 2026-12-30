/** @jest-environment jsdom */
/** A settings page that could not be read must not open blank: Save would write the blanks over the company's settings. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import AdminSettingsPage from '@/app/admin/settings/page'

const router = { push: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(), usePathname: () => '/admin/settings' }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))

const reads: Array<[string, () => Promise<unknown>]> = [
  ['the server refuses the read', async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) })],
  ['the connection drops', async () => { throw new Error('offline') }],
  ['the answer has no company in it', async () => ({ ok: true, status: 200, json: async () => ({}) })],
  ['the company row could not be read (the server answers an empty one)', async () => ({ ok: true, status: 200, json: async () => ({ org: {}, role: 'admin' }) })],
]

describe.each(reads)('Admin settings when %s', (_name, answer) => {
  it('shows the error with Try again, no form and no Save', async () => {
    const calls: string[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      return String(url).startsWith('/api/admin/settings') ? answer() : Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    }) as never
    jest.spyOn(console, 'error').mockImplementation(() => {})
    render(<AdminSettingsPage />)
    await waitFor(() => screen.getByText('Couldn’t load your settings'))
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    const before = calls.filter((c) => c === 'GET /api/admin/settings').length
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(calls.filter((c) => c === 'GET /api/admin/settings').length).toBe(before + 1))
    expect(calls.some((c) => !c.startsWith('GET'))).toBe(false)
  })
})
