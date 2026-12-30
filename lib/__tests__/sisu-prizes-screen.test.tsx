/** Admin → Sisu → Prizes to hand out: the screen only says and sends what lib/sisu-handout.ts is built for. */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { HARNESS_HAND_OUT as DATA } from '@/e2e/fixtures'
import PrizesToHandOut from '@/app/admin/sisu/incentives/PrizesToHandOut'

const errors: string[] = []
jest.mock('@/components/ui/toast', () => ({ toast: { error: (m: string) => errors.push(m) } }))

let sent: string[] = []
let patchOk = true
let canMark = true
let held: Array<() => void> | null = null
let now = 1_000_000
/** Past the second in which a row ignores taps. */
const wait = () => { now += 1100 }
beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  canMark = true
  held = null
  sent = []
  patchOk = true
  errors.length = 0
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim())
    if (init?.method === 'PATCH') {
      if (held) await new Promise<void>((r) => held!.push(r))
      return { ok: patchOk, json: async () => (patchOk ? { ok: true, paid_at: JSON.parse(String(init.body)).handed_out ? 'STAMP' : null } : { error: 'That did not save. Try again.' }) }
    }
    return { ok: true, json: async () => (String(url).includes('handed_out') ? { wins: DONE, canMark } : { ...DATA, canMark }) }
  }) as never
})
const DONE = [{ ...DATA.wins[0], paid_at: '2026-12-29T15:00:00+00:00', handed_out_on: '2026-12-29', handed_out_by: 'Sam Boss' }]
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
  wait()
  await press(/^Undo handed out: Jordan Vale/)
  expect(sent.at(-1)).toBe('PATCH /api/admin/incentives {"resource":"heat_win","id":"a1","handed_out":false,"paid_at":"STAMP"}')
  expect(screen.getByRole('button', { name: /^Mark handed out: Jordan Vale/ })).toBeTruthy()
})

it('a save that fails says so and leaves the win owed', async () => {
  await open()
  patchOk = false
  await press(/^Mark handed out: Jordan Vale/)
  expect(errors).toEqual(['That did not save. Try again.'])
  expect(screen.getByRole('button', { name: /^Mark handed out: Jordan Vale/ })).toBeTruthy()
})

it('a tap right after the row changed is ignored, so a slow double tap does not undo itself', async () => {
  await open()
  await press(/^Mark handed out: Jordan Vale/)
  now += 400
  await press(/^Undo handed out: Jordan Vale/)
  expect(sent.filter((x) => x.startsWith('PATCH'))).toHaveLength(1)
  wait()
  await press(/^Undo handed out: Jordan Vale/)
  expect(sent.filter((x) => x.startsWith('PATCH'))).toHaveLength(2)
})

it('the history names who marked it, and Undo sends the hand-out it takes back', async () => {
  await open()
  await press('Handed out')
  expect(sent.at(-1)).toBe('GET /api/admin/incentives?resource=prizes&view=handed_out')
  expect(screen.getByText('Won Dec 28, 2026 · Handed out Dec 29, 2026 by Sam Boss')).toBeTruthy()
  await press(/^Undo handed out: Jordan Vale/)
  expect(sent.at(-1)).toContain('"handed_out":false,"paid_at":"2026-12-29T15:00:00+00:00"')
})

it('someone who may not mark sees the list and no buttons', async () => {
  canMark = false
  await open()
  expect(screen.getByText('Jordan Vale · Gift card · $100')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /handed out:/i })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Prize store requests' })).toBeNull()
})

it('a locked row (stuck on payroll) has no button', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ canMark: true, wins: [{ ...DATA.wins[0], locked: true, note: 'Marked for payroll.' }] }) })) as never
  await open()
  expect(screen.getByText('Marked for payroll.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /handed out:/i })).toBeNull()
})

it('a save that answers after the list changed is not applied; the list is asked for again', async () => {
  await open()
  held = []
  await press(/^Mark handed out: Jordan Vale/)
  await press('Handed out')
  const before = sent.filter((x) => x.startsWith('GET')).length
  await act(async () => { held!.forEach((r) => r()) })
  await flush()
  expect(sent.filter((x) => x.startsWith('GET'))).toHaveLength(before + 1)
  expect(screen.queryByText(/Handed out just now/)).toBeNull()
  expect(screen.getByRole('button', { name: /^Undo handed out: Jordan Vale/ })).toBeTruthy()
})
