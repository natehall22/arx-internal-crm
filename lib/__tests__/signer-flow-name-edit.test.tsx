/**
 * /sign: a typed signature / initials are made from the name. Editing the name afterwards must never re-type them (a stray
 * backspace to "Jo" must not become `typed:Jo`): it empties them and Finish stays blocked until they are adopted again.
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/components/signing/PdfPages', () => ({ __esModule: true, default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> }))
jest.mock('@/components/signing/useSigningBeacon', () => ({ useSigningBeacon: () => undefined }))

import SignerFlow, { type SignerField } from '@/components/signing/SignerFlow'

const fields: SignerField[] = [
  { id: 'f1', roleKey: 'owner', kind: 'signature', page: 0, x: 0.1, y: 0.3, w: 0.4, h: 0.06, required: true, mine: true, roleLabel: 'Owner' },
  { id: 'f2', roleKey: 'owner', kind: 'initials', page: 0, x: 0.1, y: 0.4, w: 0.1, h: 0.05, required: true, mine: true, roleLabel: 'Owner' },
]
const bodies: Array<Record<string, unknown>> = []

beforeEach(() => {
  bodies.length = 0
  Element.prototype.scrollIntoView = jest.fn()
  global.fetch = jest.fn(async (_u: unknown, init?: { body?: string }) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')))
    return { ok: true, json: async () => ({ ok: true, state: 'signed' }) } as Response
  }) as never
})

async function adoptBoth() {
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Adopt and sign' })) })
  fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Adopt initials' })) })
  fireEvent.click(screen.getByRole('button', { name: 'Review and finish' }))
}

it('a name edit empties the typed marks, never re-types them, and blocks Finish until re-adopted', async () => {
  render(<SignerFlow token="tok" title="Lease" companyName="Acme" signerName="Jordan Owner" roleLabel="Owner" fields={fields} consent={null} declineEnabled={false} alreadySigned={false} completed={false} waitingFor={null} />)
  await adoptBoth()
  const name = screen.getByLabelText('Your full name') as HTMLInputElement
  fireEvent.change(name, { target: { value: 'Jordan Owne' } })
  fireEvent.change(name, { target: { value: 'Jo' } })
  expect(screen.getByText('Name changed — tap your signature again')).toBeTruthy()
  const finish = screen.getByRole('button', { name: 'Sign and finish' }) as HTMLButtonElement
  expect(finish.disabled).toBe(true)
  fireEvent.click(finish)
  expect(bodies).toHaveLength(0)

  // Adopting again uses the name as it is now, and only then can they finish.
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Adopt and sign' })) })
  fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Adopt initials' })) })
  fireEvent.click(screen.getByRole('button', { name: 'Review and finish' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign and finish' })) })
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect(bodies[0]).toMatchObject({ signature: 'typed:Jo', initials: 'typed:J', printName: 'Jo' })
  expect(bodies.map((b) => b.signature)).not.toContain('typed:Jordan Owne')
})
