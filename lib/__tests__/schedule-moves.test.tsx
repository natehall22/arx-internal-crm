/** @jest-environment jsdom */
import '@/lib/test-helpers/jsdom-text-encoder'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops/schedule',
  useSearchParams: () => new URLSearchParams(),
}))
const undoToasts: Array<{ message: string; onUndo: () => void; also?: { label: string; onClick: () => void }; note?: string | null }> = []
jest.mock('@/components/ui/toast', () => ({
  toast: Object.assign(jest.fn(), {
    success: jest.fn(),
    error: jest.fn(),
    dismiss: jest.fn(),
    undo: jest.fn((message: string, onUndo: () => void, _ms?: number, also?: { label: string; onClick: () => void }, opts?: { note?: Array<{ text: string }> | null }) => (undoToasts.push({ message, onUndo, also, note: opts?.note?.map((n) => n.text).join(' · ') }), 'toast-1')),
  }),
}))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: jest.fn(async () => true) }))

import InstallScheduleClient from '@/app/ops/schedule/InstallScheduleClient'
import { LANDED_MS, useScheduleMoves, withPendingQueue, type ScheduleCrew } from '@/components/schedule/schedule-kit'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import { dispatchCards, type DispatchCard } from '@/lib/dispatch'
import type { MoveRequest, PostResult } from '@/lib/dispatch-week'

const crews: ScheduleCrew[] = [
  { id: 'c1', name: 'Site Crew A', services: [], phone: null, schedulingEmail: 'a@x.test' },
  { id: 'c2', name: 'Landscape Crew B', services: [], phone: null, schedulingEmail: 'b@x.test' },
]
const scheduled = { id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'grading', customer_name: 'DR Horton', address_text: '1 Elm', lot_label: 'Golden · Lot 18', scheduled_date: '2027-03-15', scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled' }
const tradeCard = (): DispatchCard => dispatchCards({ day: '2027-03-15', today: '2027-03-15', scheduled: [scheduled], queue: [], visits: [], tradeLabel: () => 'Grading' })[0]
const ok = (): PostResult => ({ ok: true, status: 200, body: { calendar: 'synced', subNotified: true } })

beforeEach(() => {
  undoToasts.length = 0
  ;(toast.error as jest.Mock).mockClear()
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ subs: [] }) })) as never
})

describe('useScheduleMoves: the one move path for Day, Week and Month', () => {
  it('a drop on another day and crew calls the existing assign writer once, with both', async () => {
    const posts: MoveRequest[] = []
    const onChanged = jest.fn()
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged, postFn: async (r) => (posts.push(r), ok()) }))
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    expect(posts).toEqual([{ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c2', scheduledDate: '2027-03-17', expect: { scheduledDate: '2027-03-15', subId: 'c1' } } }])
    expect(undoToasts[0].message).toBe('Moved to Wed, Mar 17 · Landscape Crew B')
    expect(onChanged).toHaveBeenCalled()
  })
  it('Undo (button or Cmd/Ctrl-Z) posts the same writer back to the old crew and day', async () => {
    const posts: MoveRequest[] = []
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: async (r) => (posts.push(r), ok()) }))
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(posts[1]).toEqual({ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c1', scheduledDate: '2027-03-15', installDays: 1, expect: { scheduledDate: '2027-03-17', subId: 'c2' } } })
    // A second Ctrl-Z after the undo does nothing more.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(posts).toHaveLength(2)
  })
  it('Undo never overwrites a newer change: the writer answers changed_since and the person is told', async () => {
    const posts: MoveRequest[] = []
    const onChanged = jest.fn()
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged, postFn: async (r) => (posts.push(r), (r.body.expect as { scheduledDate?: string }).scheduledDate === '2027-03-17' ? { ok: false, status: 409, body: { error: 'Already moved', code: 'changed_since' } } : ok()) }))
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    await act(async () => {
      undoToasts[0].onUndo()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(posts).toHaveLength(2)
    expect(toast.error).toHaveBeenCalledWith('It was changed since you moved it, so it was not undone.')
    expect(onChanged).toHaveBeenCalledTimes(2)
  })
  it('Undo while the same card is still saving another move sends nothing', async () => {
    const posts: MoveRequest[] = []
    let release: () => void = () => undefined
    let n = 0
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: (r) => new Promise((res) => { posts.push(r); if (++n === 1) res(ok()); else release = () => res(ok()) }) }))
    const c = tradeCard()
    await act(async () => void (await result.current.move([{ card: c, target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    let second: Promise<boolean> = Promise.resolve(false)
    await act(async () => {
      second = result.current.move([{ card: { ...c, start: '2027-03-17', column: 'c2' }, target: { fromDay: '2027-03-17', day: '2027-03-18', crew: 'c2' } }])
      await new Promise((r) => setTimeout(r, 0))
    })
    await act(async () => {
      undoToasts[0].onUndo()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(posts).toHaveLength(2)
    await act(async () => {
      release()
      await second
    })
  })
  it('a double drop while the first is saving writes once', async () => {
    const posts: MoveRequest[] = []
    let release: () => void = () => undefined
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: (r) => new Promise((res) => { posts.push(r); release = () => res(ok()) }) }))
    const item = { card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }
    let first: Promise<boolean> = Promise.resolve(false)
    await act(async () => {
      first = result.current.move([item])
      await new Promise((r) => setTimeout(r, 0))
    })
    await act(async () => void (await result.current.move([item])))
    await act(async () => {
      release()
      await first
    })
    expect(posts).toHaveLength(1)
  })
  it('a Month drop (day only) uses the same assign writer and keeps the crew', async () => {
    const posts: MoveRequest[] = []
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: async (r) => (posts.push(r), ok()) }))
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-22', crew: null } }])))
    expect(posts).toEqual([{ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c1', scheduledDate: '2027-03-22', expect: { scheduledDate: '2027-03-15', subId: 'c1' } } }])
    expect(undoToasts[0].message).toBe('Moved to Mon, Mar 22')
  })
  it('a homeowner whose day moved gets a "Let Bill know?" offer that only opens the draft (nothing is sent)', async () => {
    const posts: MoveRequest[] = []
    const onNotice = jest.fn()
    const homeCard = dispatchCards({ day: '2027-03-15', today: '2027-03-15', scheduled: [{ ...scheduled, lot_label: null, customer_name: 'Bill Cox', address_text: '1 Elm' }], queue: [], visits: [], tradeLabel: () => 'Roofing' })[0]
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: async (r) => (posts.push(r), ok()), onNotice }))
    await act(async () => void (await result.current.move([{ card: homeCard, target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c1' } }])))
    expect(undoToasts[0].also?.label).toBe('Let Bill know?')
    undoToasts[0].also?.onClick()
    expect(onNotice).toHaveBeenCalledWith([expect.objectContaining({ firstName: 'Bill', day: '2027-03-17' })])
    expect(posts).toHaveLength(1)
  })
  it('a person without jobs:edit never writes', async () => {
    const postFn = jest.fn(async () => ok())
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: false, onChanged: jest.fn(), postFn }))
    let moved = true
    await act(async () => void (moved = await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    expect(moved).toBe(false)
    expect(postFn).not.toHaveBeenCalled()
  })
  it('a refusal from the writer is said, and no Undo is offered for nothing', async () => {
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: async () => ({ ok: false, status: 403, body: { error: 'Forbidden' } }) }))
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    expect(toast.error).toHaveBeenCalledWith('Forbidden')
    expect(undoToasts).toHaveLength(0)
  })
})

describe('critique 1: optimistic drop, holidays, Best', () => {
  const queueCard = (): DispatchCard => dispatchCards({ day: '2027-03-15', today: '2027-03-15', scheduled: [], queue: [{ id: 'q1', job_id: 'j9', job_number: '26-0022', trade: 'grading', customer_name: 'Pat Lee', address_text: '2 Oak', job_status: 'sold' }], visits: [], tradeLabel: () => 'Grading' }).find((c) => c.id === 'q1') as DispatchCard

  it('a Not assigned card dropped on a day is on that day at once, stays there after the save, and leaves Not assigned', async () => {
    let finish: (r: PostResult) => void = () => undefined
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: () => new Promise<PostResult>((r) => (finish = r)) }))
    const card = queueCard()
    let done: Promise<boolean> = Promise.resolve(false)
    act(() => void (done = result.current.move([{ card, target: { fromDay: null, day: '2027-03-18', crew: 'c1' } }])))
    await waitFor(() => expect(result.current.pending[card.key]).toBeDefined())
    expect(withPendingQueue([], [card], result.current.pending)).toEqual([expect.objectContaining({ key: card.key, start: '2027-03-18', column: 'c1', tone: 'scheduled' })])
    await act(async () => {
      finish(ok())
      await done
    })
    // The board reads again; a slow or cached read must not bounce it back to Not assigned.
    expect(result.current.pending[card.key]).toMatchObject({ start: '2027-03-18', crew: 'c1' })
    expect(LANDED_MS).toBeGreaterThanOrEqual(5000)
    expect(undoToasts[0].message).toBe('Thu, Mar 18 · Site Crew A · Pat\u00a0Lee')
  })

  it('a refused drop goes straight back (rollback) with the reason', async () => {
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: async () => ({ ok: false, status: 409, body: { error: 'Someone just moved this', code: 'changed_since' } }) }))
    const card = queueCard()
    await act(async () => void (await result.current.move([{ card, target: { fromDay: null, day: '2027-03-18', crew: 'c1' } }])))
    expect(result.current.pending[card.key]).toBeUndefined()
    expect(toast.error).toHaveBeenCalled()
  })

  it('a visit whose day saves but whose crew is refused: drawn on the new day with the OLD crew, read again at once, never shown as fully saved', async () => {
    const visit = dispatchCards({ day: '2027-03-15', today: '2027-03-15', scheduled: [], queue: [], visits: [{ id: 'v1', workOrderNumber: 'V-1', planName: 'Lawn', stepLabel: null, step: 'service', status: 'scheduled', scheduledDate: '2027-03-15', customerName: 'Pat Lee', address: '2 Oak', subId: 'c1', subName: 'Site Crew A', userId: null, userName: null, estimatedHours: 2 }] as never, tradeLabel: () => 'Lawn' }).find((c) => c.kind === 'visit') as DispatchCard
    const posts: MoveRequest[] = []
    let readDone: () => void = () => undefined
    const onChanged = jest.fn(() => new Promise<void>((r) => (readDone = r)))
    const { result } = renderHook(() =>
      useScheduleMoves({ crews, canEdit: true, onChanged, postFn: async (r) => (posts.push(r), (r.body as { action?: string }).action === 'assign' ? { ok: false, status: 403, body: { error: 'Landscape Crew B is not on this plan' } } : ok()) })
    )
    let done: Promise<boolean> = Promise.resolve(false)
    act(() => void (done = result.current.move([{ card: visit, target: { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' } }])))
    // While it reads again (right away): the new day with the OLD crew, what really saved.
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.pending[visit.key]).toMatchObject({ start: '2027-03-17', crew: 'c1' }))
    await act(async () => {
      readDone()
      await done
    })
    expect(posts.map((p) => (p.body as { action: string }).action)).toEqual(['move', 'assign'])
    // After the read: nothing kept over the server's answer.
    expect(result.current.pending[visit.key]).toBeUndefined()
    expect(toast.error).toHaveBeenCalledWith('The day saved, but the crew didn’t change: Landscape Crew B is not on this plan')
    expect(undoToasts[0].message).toBe('Moved to Wed, Mar 17')
  })

  it('a drop on a company holiday asks first; Cancel writes nothing', async () => {
    const posts: MoveRequest[] = []
    ;(confirmDialog as jest.Mock).mockResolvedValueOnce(false)
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), holidays: { '2027-03-17': 'Founders Day' }, postFn: async (r) => (posts.push(r), ok()) }))
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: null } }])))
    expect(confirmDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Book .+ on Founders Day\?$/), confirmLabel: 'Book' }))
    expect(posts).toEqual([])
    expect(result.current.pending).toEqual({})
    // Book = it goes through.
    await act(async () => void (await result.current.move([{ card: tradeCard(), target: { fromDay: '2027-03-15', day: '2027-03-17', crew: null } }])))
    expect(posts).toHaveLength(1)
  })

  it('dropped on another day than the Best hint: the toast says so', async () => {
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), bestOf: () => ({ crew: 'c1', crewName: 'Site Crew A', day: '2027-03-16', free: 8 }), postFn: async () => ok() }))
    await act(async () => void (await result.current.move([{ card: queueCard(), target: { fromDay: null, day: '2027-03-19', crew: 'c1' } }])))
    expect(undoToasts[0].note).toContain('Best was Tue · Site Crew A')
  })
})

describe('Week view gating', () => {
  const board = { subs: [{ id: 'c1', company_name: 'Site Crew A', services: [], scheduling_email: 'a@x.test', phone: null }], scheduled: [scheduled], unscheduled: [{ id: 'q1', job_id: 'j2', job_number: '26-0002', trade: 'grading', customer_name: 'DR Horton', address_text: null, lot_label: 'Golden · Lot 19', job_status: 'sold', sold_at: '2027-03-01' }], orgTrades: [{ slug: 'grading', label: 'Grading', active: true }] }
  const mount = (canEdit: boolean) => {
    globalThis.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('availability') ? { subs: [] } : board) })) as never
    return render(<InstallScheduleClient today="2027-03-15" weekStartDay={1} canEdit={canEdit} />)
  }
  it('read-only: the grid shows, nothing can be dragged or moved', async () => {
    const { container } = mount(false)
    await waitFor(() => expect(screen.getAllByText('Golden · Lot 18').length).toBeGreaterThan(0))
    expect(container.querySelector('[draggable="true"]')).toBeNull()
    expect(screen.queryAllByRole('button', { name: /^Move / })).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '+ Schedule work' })).toBeNull()
  })
  it('an editor gets drag, Move… on every card and the tray (with its count)', async () => {
    const { container } = mount(true)
    await waitFor(() => expect(screen.getAllByText('Golden · Lot 18').length).toBeGreaterThan(0))
    expect(container.querySelector('[draggable="true"][data-card="wo:t1"]')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: 'Move Golden · Lot 18…' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Golden · Lot 19').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Waiting 14 days').length).toBeGreaterThan(0)
  })
})
