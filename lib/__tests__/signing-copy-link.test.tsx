/** @jest-environment jsdom */
import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/components/ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/app-url', () => ({ clientLinkBase: () => 'https://acme.example.com' }))

import SigningStatus from '@/components/signing/SigningStatus'
import fs from 'fs'
import path from 'path'

const writeText = jest.fn().mockResolvedValue(undefined)
Object.assign(navigator, { clipboard: { writeText } })

function mockFetch(status: unknown) {
  global.fetch = jest.fn(async (url: string) => {
    if (String(url).startsWith('/api/signing-link/')) return { ok: true, json: async () => ({ path: '/contracts/sign/tok123' }) }
    return { ok: true, json: async () => status }
  }) as unknown as typeof fetch
}

describe('Copy link sits with the signing actions', () => {
  beforeEach(() => writeText.mockClear())

  it('is the first button while the link is open, and copies the company link', async () => {
    mockFetch({ ready: true, status: 'viewed', statusLabel: 'Opened', sentAt: '2026-12-07', firstViewedAt: '2026-12-07', expiresAt: '2026-12-14', customerEmail: 'a@b.c' })
    render(<SigningStatus kind="contract" id="c1" waiting />)
    const buttons = await screen.findAllByRole('button')
    expect(buttons[0]).toHaveTextContent('Copy link')
    expect(buttons.map((b) => b.textContent)).toEqual(expect.arrayContaining(['Resend', 'Extend 7 days', 'Void']))
    await act(async () => { fireEvent.click(buttons[0]) })
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://acme.example.com/contracts/sign/tok123'))
  })

  it('hides Copy link once the link has expired (a dead link is never handed out)', async () => {
    mockFetch({ ready: true, status: 'expired', statusLabel: 'Expired', sentAt: '2026-11-01', expiresAt: '2026-11-08', customerEmail: 'a@b.c' })
    render(<SigningStatus kind="contract" id="c1" waiting />)
    expect(await screen.findByRole('button', { name: 'Extend and resend' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Copy link/ })).toBeNull()
  })

  it('still shows Copy link alone for a waiting document with no signing record', async () => {
    mockFetch({ ready: false })
    render(<SigningStatus kind="contract" id="c1" waiting />)
    expect(await screen.findByRole('button', { name: /Copy link/ })).toBeInTheDocument()
  })

  it('shows nothing for a document that is not waiting and has no record', async () => {
    mockFetch({ ready: false })
    const { container } = render(<SigningStatus kind="contract" id="c1" />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('no longer has a separate copy button in the contract and change-order headers', () => {
    for (const f of ['components/contracts/ContractListItem.tsx', 'components/change-orders/ChangeOrdersSection.tsx']) {
      const src = fs.readFileSync(path.join(process.cwd(), f), 'utf8')
      expect(src).not.toMatch(/Copy (Signing )?Link/)
      expect(src).toMatch(/waiting/)
    }
  })
})
