/** The claim package box: ticking reads the package again, and what is sent is the choice on screen. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import DepreciationPackage from '@/components/insurance/DepreciationPackage'

const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
let fail = 0
const answer = (url: string, init?: RequestInit) => {
  calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
  if (fail) return { ok: false, status: fail, json: async () => ({ error: 'Look again' }) }
  if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true, to: 'a@b.co' }) }
  const off = url.includes('linePrices=0')
  return { ok: true, status: 200, json: async () => ({ preview: { to: 'a@b.co', subject: 's', text: 't', attachments: [{ kind: 'invoice', name: 'Invoice 7' }], blockers: [], warnings: [], fingerprint: off ? 'off' : 'on', alreadySentAt: null } }) }
}
beforeEach(() => { calls.length = 0; fail = 0; global.fetch = jest.fn(async (u: string, i?: RequestInit) => answer(u, i)) as never })
const box = () => screen.getByRole('checkbox', { name: /Show line prices on the invoice/ }) as HTMLInputElement
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const open = async () => {
  render(<DepreciationPackage jobId="j" canEdit adjusterEmail="a@b.co" sentAt={null} sentTo={null} followUpDue={false} daysSince={0} version="v" onChanged={() => undefined} />)
  tap('Review package')
  await screen.findByText('Show line prices on the invoice')
}

it('on to start; off reads again, opens and sends the copy without prices; the next package starts on', async () => {
  await open()
  expect(box().checked).toBe(true)
  fireEvent.click(box())
  await waitFor(() => expect(box().checked).toBe(false))
  expect(screen.getByRole('link', { name: 'Open it' }).getAttribute('href')).toBe('/api/ops/jobs/j/claim/package?linePrices=0&invoice=1')
  tap('Send to the adjuster')
  await screen.findByText('Sent to a@b.co.')
  expect(calls[2].body).toEqual({ fingerprint: 'off', resend: false, linePrices: false })
  tap('Review package')
  await screen.findByText('Show line prices on the invoice')
  expect(box().checked).toBe(true)
})

it('a change that could not be read keeps the choice on screen; "look again" after a send keeps it off', async () => {
  await open()
  fail = 500
  fireEvent.click(box())
  await screen.findByText('Look again')
  expect(box().checked).toBe(true)
  fail = 0
  fireEvent.click(box())
  await waitFor(() => expect(box().checked).toBe(false))
  fail = 409
  tap('Send to the adjuster')
  await waitFor(() => expect(screen.queryByText('Show line prices on the invoice')).toBeNull())
  fail = 0
  tap('Review package')
  await screen.findByText('Show line prices on the invoice')
  expect(box().checked).toBe(false)
})
