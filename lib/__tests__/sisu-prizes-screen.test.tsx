/** Admin → Sisu → Prizes to hand out: the screen only says and sends what lib/sisu-handout.ts is built for. */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { HARNESS_HAND_OUT as DATA } from '@/e2e/fixtures'
import PrizesToHandOut from '@/app/admin/sisu/incentives/PrizesToHandOut'

const errors: string[] = []
jest.mock('@/components/ui/toast', () => ({ toast: { error: (m: string) => errors.push(m) } }))

let sent: string[] = []
let patchOk = true
beforeEach(() => {
  sent = []
  patchOk = true
  errors.length = 0
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim())
    if (init?.method === 'PATCH') return { ok: patchOk, json: async () => (patchOk ? { ok: true } : { error: 'That did not save. Try again.' }) }
    return { ok: true, json: async () => (String(url).includes('handed_out') ? { wins: [], canRunStore: false } : DATA) }
  }) as never
})
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const press = async (name: RegExp | string) => { fireEvent.click(screen.getByRole('button', { name })); await flush() }
const open = async () => { render(<PrizesToHandOut />); await flush() }

it('lists who, what, the heat and the day, with a way to the prize store', async () => {
  await open()
  for (const words of ['Jordan Vale · Gift card · $100', 'Gift card for five closed sales · Amazon gift card from Sam', 'Won Dec 28, 2026', 'A sale behind this win was cancelled.']) expect(screen.getByText(words)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Prize store requests' }).getAttribute('href')).toBe('/sisu/store/manage')
})

it('one tap hands out, the row stays with Undo, and Undo takes it back', async () => {
  await open()
  await press(/^Mark handed out: Jordan Vale/)
  expect(sent.at(-1)).toBe('PATCH /api/admin/incentives {"resource":"heat_win","id":"a1","handed_out":true}')
  expect(screen.getByText(/Handed out just now/)).toBeTruthy()
  await press(/^Undo handed out: Jordan Vale/)
  expect(sent.at(-1)).toBe('PATCH /api/admin/incentives {"resource":"heat_win","id":"a1","handed_out":false}')
  expect(screen.getByRole('button', { name: /^Mark handed out: Jordan Vale/ })).toBeTruthy()
})

it('a save that fails says so and leaves the win owed', async () => {
  await open()
  patchOk = false
  await press(/^Mark handed out: Jordan Vale/)
  expect(errors).toEqual(['That did not save. Try again.'])
  expect(screen.getByRole('button', { name: /^Mark handed out: Jordan Vale/ })).toBeTruthy()
})

it('the Handed out filter asks for the history', async () => {
  await open()
  await press('Handed out')
  expect(sent.at(-1)).toBe('GET /api/admin/incentives?resource=prizes&view=handed_out')
  expect(screen.getByText('Nothing handed out yet')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Prize store requests' })).toBeNull()
})
