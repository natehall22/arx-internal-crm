/** "Save a card for payment" on the web (components/quotes/DoorCardStep.tsx) and the customer's save-a-card page for a door sale. */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import PayClient from '@/components/pay/PayClient'
import DoorCardStep from '@/components/quotes/DoorCardStep'

type Answer = { status?: number; body?: unknown } | 'no signal'
let answers: Answer[]
const calls: string[] = []
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
const tick = async () => { await act(async () => { jest.advanceTimersByTime(5000) }); await settle() }

beforeEach(() => {
  jest.useFakeTimers()
  calls.length = 0
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    const a = answers.shift() ?? { body: { state: 'ask' } }
    if (a === 'no signal') throw new TypeError('offline')
    return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.body ?? {} }
  }) as unknown as typeof fetch
})
afterEach(() => jest.useRealTimers())

const ASK = { body: { state: 'ask', when: '$300 when your soft wash is done' } }

it('shows the code, then "Card saved", and stops asking', async () => {
  answers = [ASK, { body: { url: 'https://crm.example.com/pay/abc' } }, { body: { state: 'ask' } }, { body: { state: 'saved' } }]
  render(<DoorCardStep token="t" />)
  await settle()
  expect(screen.getByText(/We charge \$300 when your soft wash is done\. Nothing today\./)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }))
  await settle()
  expect(screen.getByRole('img', { name: 'Save a card QR code' })).toBeInTheDocument()
  await tick()
  await tick()
  expect(screen.getByText('✓ Card saved')).toBeInTheDocument()
  expect(screen.queryByRole('img')).toBeNull()
  const n = calls.length
  await tick()
  expect(calls).toHaveLength(n)
})
it('no signal: says so, sends nothing later', async () => {
  answers = [ASK, 'no signal']
  render(<DoorCardStep token="t" />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('No signal.')
  await tick()
  expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1)
})
it('Skip closes it; a person who is not the rep sees nothing', async () => {
  answers = [ASK]
  const a = render(<DoorCardStep token="t" />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
  expect(a.container).toBeEmptyDOMElement()
  answers = [{ status: 401 }]
  const b = render(<DoorCardStep token="t" />)
  await settle()
  expect(b.container).toBeEmptyDOMElement()
})
it('the company setting is off: nothing is shown, and it does not keep asking', async () => {
  answers = [{ body: { state: 'off' } }]
  const a = render(<DoorCardStep token="t" />)
  await settle()
  await tick()
  expect(a.container).toBeEmptyDOMElement()
  expect(calls).toHaveLength(1)
})
it('the customer reads the price, when, and the consent before the button; the saved page names no card', () => {
  const view = { kind: 'save_card', state: 'save_card', company: { name: 'Acme', phone: '', email: '', logoHref: null }, customerName: 'Pat Doe', invoice: null, allowPartial: false, minPartialCents: 100, bankPayments: false, canSaveCard: true, consentText: 'I authorize Acme to charge this card once', cardOnFile: null, door: { price: '$300', when: '$300 when your soft wash is done', what: 'soft wash', day: '2027-01-05' } } as const
  const { rerender } = render(<PayClient token="t" view={view} returned={false} />)
  expect(screen.getByTestId('door-card-terms')).toHaveTextContent('$300Charged when your soft wash is donePlanned for Jan 5, 2027Nothing is charged today.')
  expect(screen.getByText('I authorize Acme to charge this card once')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Agree and add card' })).toBeEnabled()
  rerender(<PayClient token="t" view={{ ...view, state: 'closed', door: { ...view.door, done: true } }} returned={false} />)
  expect(screen.getByText('Your soft wash is done')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<PayClient token="t" view={{ ...view, state: 'card_saved' }} returned />)
  expect(screen.getByText('We charge $300 when your soft wash is done. Nothing is charged today.')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})
