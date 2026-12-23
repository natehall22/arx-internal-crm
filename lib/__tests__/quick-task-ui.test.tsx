/**
 * @jest-environment jsdom
 */
/** The task sheet closes on save (owner, 2026-12-23), stays open with the error, saves once on a double tap; "+ Task" on a note. */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockUndo = jest.fn()
const mockError = jest.fn()
jest.mock('@/components/ui', () => {
  const real = jest.requireActual('@/components/ui')
  return { ...real, toast: Object.assign(jest.fn(), { success: jest.fn(), error: (m: unknown) => mockError(m), undo: (...a: unknown[]) => mockUndo(...a), dismiss: jest.fn() }) }
})
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }), useParams: () => ({}) }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ reminders: true }), useOrgBrandNames: () => ({ shortName: 'ARX', name: 'ARX' }), useRoofingWord: () => (roofing: string) => roofing }))

import ThreadPanel from '@/components/customer-file/ThreadPanel'
import RemindButton from '@/components/reminders/RemindButton'

let posted: Array<Record<string, unknown>>
let fail = false
let deleted: string[]
const json = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response)

beforeEach(() => {
  posted = []
  fail = false
  deleted = []
  mockUndo.mockClear()
  mockError.mockClear()
  Object.defineProperty(global, 'crypto', { configurable: true, value: { randomUUID: () => '00000000-0000-4000-8000-000000000001' } })
  global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
    if (init?.method === 'DELETE') { deleted.push(String(url)); return json({ ok: true }) }
    if (init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)))
      return fail ? json({ error: 'Pick someone from your company' }, 400) : json({ reminder: { id: 'r9' } }, 201)
    }
    if (String(url).startsWith('/api/users')) return json({ users: [] })
    return json({ today: '2026-12-22', meId: 'me', seesAll: false, reminders: [] })
  }) as never
})

async function openAndType() {
  render(<RemindButton target={{ jobId: 'j1' }} />)
  fireEvent.click(await screen.findByRole('button', { name: '+ Task' }))
  const box = await screen.findByLabelText('What needs doing?')
  await screen.findByRole('option', { name: 'Me' })
  fireEvent.change(box, { target: { value: 'Order drip edge' } })
}

test('a double tap saves once; the sheet closes and the toast offers Undo and View', async () => {
  await openAndType()
  fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }))
  const save = screen.getByRole('button', { name: 'Save task' })
  fireEvent.click(save)
  fireEvent.click(save)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({ jobId: 'j1', assigneeId: 'me', dueOn: '2026-12-23', body: 'Order drip edge' })
  expect(mockUndo).toHaveBeenCalledWith('Task saved for tomorrow', expect.any(Function), 10_000, expect.objectContaining({ label: 'View' }))
})

test('Undo asks the server to cancel the task, never to mark it done', async () => {
  await openAndType()
  fireEvent.click(screen.getByRole('button', { name: 'Save task' }))
  await waitFor(() => expect(mockUndo).toHaveBeenCalled())
  ;(mockUndo.mock.calls[0][1] as () => void)()
  await waitFor(() => expect(deleted).toEqual(['/api/reminders/r9']))
  expect(posted).toHaveLength(1)
})

test('an error keeps the sheet open with the text', async () => {
  fail = true
  await openAndType()
  fireEvent.click(screen.getByRole('button', { name: 'Save task' }))
  await waitFor(() => expect(mockError).toHaveBeenCalledWith('Pick someone from your company'))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByLabelText('What needs doing?')).toHaveValue('Order drip edge')
  expect(mockUndo).not.toHaveBeenCalled()
})

test('"+ Task" beside Send: one Save posts the note, then the task from that note; the composer clears', async () => {
  const calls: Array<[string, Record<string, unknown>]> = []
  global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
    const u = String(url)
    if (init?.method === 'POST' && u.endsWith('/messages')) { calls.push(['note', JSON.parse(String(init.body))]); return json({ message: { id: 'm9' } }) }
    if (init?.method === 'POST' && u === '/api/reminders') { calls.push(['task', JSON.parse(String(init.body))]); return json({ reminder: { id: 'r9' } }, 201) }
    if (u.includes('/mentionable')) return json({ users: [{ id: 'sam', full_name: 'Sam Ops' }] })
    if (u.includes('/messages?')) return json({ messages: [], pinned: [], nextBefore: null, hiddenSalesCount: 0, writable: ['production'], defaultAudience: 'production', canAllowSetters: false, canPin: false, viewerId: 'me', isOwner: false, seesSalesHistoryChip: false })
    if (u.startsWith('/api/users')) return json({ users: [{ id: 'sam', full_name: 'Sam Ops' }] })
    if (u.startsWith('/api/reminders')) return json({ today: '2026-12-22', meId: 'me', seesAll: false, reminders: [] })
    return json({})
  }) as never
  render(<ThreadPanel customerId="c1" dealId="d1" variant="page" />)
  const composer = await screen.findByLabelText('Message')
  fireEvent.change(composer, { target: { value: '@Sam Ops order the drip edge' } })
  await waitFor(() => expect(screen.getByRole('button', { name: '+ Task' })).toBeEnabled())
  await new Promise((r) => setTimeout(r, 0))
  fireEvent.click(screen.getByRole('button', { name: '+ Task' }))
  await screen.findByRole('option', { name: 'Sam Ops' })
  expect(screen.getByLabelText('For')).toHaveValue('sam')
  expect(calls).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Save task' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(calls.map((c) => c[0])).toEqual(['note', 'task'])
  // The note carries the task's fields, so the server can refuse both together.
  expect(calls[0][1].task).toMatchObject({ assigneeId: 'sam', dueOn: '2026-12-22', body: '@Sam Ops order the drip edge' })
  expect(calls[1][1]).toMatchObject({ fromMessageId: 'm9', assigneeId: 'sam', body: '@Sam Ops order the drip edge', dueOn: '2026-12-22' })
  expect(composer).toHaveValue('')
})
