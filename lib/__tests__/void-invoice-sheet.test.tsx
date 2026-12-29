/** Voiding from the job's invoice list: one dialog of ours (no browser box), the money question in it, busy at once. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import JobInvoicesCard from '@/components/ops/JobInvoicesCard'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({}) }))
jest.mock('@/components/ui/toast', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

const SAYS = '$2,400.00 is on this invoice. It stays on the job, ready to go on another invoice.'
type Answer = { status: number; body: Record<string, unknown> }
let answers: Array<() => Promise<Answer>>
let sent: Array<Record<string, unknown>>
let status: string
let listReads: number
const say = (s: number, body: Record<string, unknown> = {}) => async () => ({ status: s, body })
const changed = jest.fn()

beforeEach(() => {
  answers = []
  sent = []
  status = 'partially_paid'
  listReads = 0
  changed.mockClear()
  window.prompt = jest.fn(() => { throw new Error('the browser box is gone') })
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    let a: Answer
    if (init?.method === 'PATCH') {
      expect(url).toBe('/api/invoices/i1')
      sent.push(JSON.parse(String(init.body)))
      a = await answers.shift()!()
      if (a.status === 200) status = 'void'
    } else {
      listReads++
      a = { status: 200, body: { invoices: [{ id: 'i1', invoice_number: 'INV-7', status, total_cents: 500000, created_at: '2026-12-01T12:00:00Z' }] } }
    }
    return { ok: a.status < 300, status: a.status, json: async () => a.body }
  }) as never
})

const open = async (reason?: string) => {
  render(<JobInvoicesCard jobId="j1" saleAmount={5000} onInvoiceChange={changed} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Void' }))
  if (reason !== undefined) fireEvent.change(screen.getByLabelText('Why are you voiding it?'), { target: { value: reason } })
}
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('no money on it: a reason, one tap, done', async () => {
  answers = [say(200)]
  await open('Wrong price')
  tap('Void it')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(sent).toEqual([{ action: 'void', reason: 'Wrong price' }])
  expect(changed).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Void' })).toBeNull()
})

it('no reason: says so and sends nothing', async () => {
  await open('  ')
  tap('Void it')
  expect(await screen.findByRole('alert')).toHaveTextContent('Say why you are voiding it.')
  expect(sent).toEqual([])
})

it('money on it: the same dialog says how much, and yes sends exactly that amount', async () => {
  answers = [say(409, { error: SAYS, confirm_release_cents: 240000 }), say(200)]
  await open('Wrong price')
  tap('Void it')
  expect(await screen.findByText(SAYS)).toBeInTheDocument()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByLabelText('Why are you voiding it?')).toHaveValue('Wrong price')
  expect(changed).not.toHaveBeenCalled()
  tap('Void it, keep the money')
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
  expect(sent[1]).toEqual({ action: 'void', reason: 'Wrong price', release_cents: 240000 })
})

it('busy at once: says so, a second tap sends nothing, and it cannot be closed before the answer', async () => {
  let answer!: (a: Answer) => void
  answers = [() => new Promise<Answer>((r) => { answer = r })]
  await open('Wrong price')
  tap('Void it')
  const button = screen.getByRole('button', { name: 'Voiding…' })
  expect(button).toBeDisabled()
  fireEvent.submit(button.closest('form')!)
  tap('Close')
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(sent).toHaveLength(1)
  answer({ status: 409, body: { error: SAYS, confirm_release_cents: 240000 } })
  expect(await screen.findByText(SAYS)).toBeInTheDocument()
  tap('Close')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(sent).toHaveLength(1)
})

it('the amount moved since the question: says so, reads the list again, and the next tap asks again', async () => {
  answers = [say(409, { error: SAYS, confirm_release_cents: 240000 }), say(409, { error: 'The money on this invoice just changed.' }), say(409, { error: SAYS, confirm_release_cents: 300000 })]
  await open('Wrong price')
  tap('Void it')
  await screen.findByText(SAYS)
  const before = listReads
  tap('Void it, keep the money')
  expect(await screen.findByRole('alert')).toHaveTextContent('just changed')
  expect(screen.queryByText(SAYS)).toBeNull()
  await waitFor(() => expect(listReads).toBe(before + 1))
  tap('Void it')
  await screen.findByText(SAYS)
  expect(sent[2]).toEqual({ action: 'void', reason: 'Wrong price' })
})

it('no connection: stays open with the reason and the question', async () => {
  answers = [say(409, { error: SAYS, confirm_release_cents: 240000 }), () => Promise.reject(new Error('offline'))]
  await open('Wrong price')
  tap('Void it')
  await screen.findByText(SAYS)
  tap('Void it, keep the money')
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not void it.')
  expect(screen.getByText(SAYS)).toBeInTheDocument()
  expect(screen.getByLabelText('Why are you voiding it?')).toHaveValue('Wrong price')
})
