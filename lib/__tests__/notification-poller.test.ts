/** @jest-environment node */
import fs from 'fs'
import path from 'path'
import { MAX_POLL_MS, MIN_GAP_MS, NotificationPoller, POLL_MS, pollDelay } from '@/lib/notification-poller'
import { isPublicPath } from '@/lib/public-paths'

function setup(answers: Array<{ status: number; body?: unknown }> = []) {
  const handlers: Record<string, () => void> = {}
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (e: string, fn: any) => void (handlers[e] = fn),
    removeEventListener: (e: string) => void delete handlers[e],
  }
  const win = { addEventListener: (e: string, fn: any) => void (handlers[e] = fn), removeEventListener: (e: string) => void delete handlers[e] }
  const calls: string[] = []
  const fetcher = jest.fn(async (url: any) => {
    calls.push(String(url))
    const a = answers.shift() ?? { status: 200, body: { unread_count: 2, prompts: [], results: [] } }
    return { status: a.status, ok: a.status < 300, json: async () => a.body ?? {} } as Response
  })
  const poller = new NotificationPoller(doc as any, win as any, fetcher as any)
  const seen: any[] = []
  const stop = poller.subscribe((s) => seen.push(s))
  const show = (state: DocumentVisibilityState) => {
    doc.visibilityState = state
    handlers.visibilitychange()
  }
  return { poller, calls, seen, stop, show, handlers, last: () => seen[seen.length - 1] }
}

const run = (ms: number) => jest.advanceTimersByTimeAsync(ms)

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

it('polls once a minute with one request, never the list', async () => {
  const t = setup()
  await run(100)
  expect(t.calls).toEqual(['/api/notifications/poll'])
  expect(t.last().unreadCount).toBe(2)
  await run(POLL_MS - 1)
  expect(t.calls).toHaveLength(1)
  await run(1)
  expect(t.calls).toHaveLength(2)
  expect(POLL_MS).toBeGreaterThanOrEqual(60_000)
})

it('stops while the tab is hidden and catches up when it is shown', async () => {
  const t = setup()
  await run(100)
  t.show('hidden')
  await run(60 * 60_000)
  expect(t.calls).toHaveLength(1)
  t.show('visible')
  await run(0)
  expect(t.calls).toHaveLength(2)
})

it('quick focus changes do not add requests', async () => {
  const t = setup()
  await run(100)
  t.show('hidden')
  t.show('visible')
  t.handlers.focus()
  await run(0)
  expect(t.calls).toHaveLength(1)
  await run(MIN_GAP_MS)
  t.handlers.focus()
  await run(0)
  expect(t.calls).toHaveLength(2)
})

it('backs off while requests fail and returns to a minute on success', async () => {
  expect([0, 1, 2, 3, 20].map(pollDelay)).toEqual([60_000, 120_000, 240_000, 480_000, MAX_POLL_MS])
  const t = setup([{ status: 500 }, { status: 500 }])
  await run(100)
  await run(POLL_MS)
  expect(t.calls).toHaveLength(1)
  await run(POLL_MS)
  expect(t.calls).toHaveLength(2)
  await run(4 * POLL_MS)
  expect(t.calls).toHaveLength(3)
  await run(POLL_MS)
  expect(t.calls).toHaveLength(4)
})

it('renews an expired token and retries', async () => {
  const t = setup([{ status: 401 }, { status: 200 }])
  await run(100)
  expect(t.calls).toEqual(['/api/notifications/poll', '/api/auth/refresh', '/api/notifications/poll'])
  expect(t.last().unreadCount).toBe(2)
})

it.each([
  ['the token cannot be renewed', [{ status: 401 }, { status: 401 }], 2],
  ['the renewed token is still refused', [{ status: 401 }, { status: 200 }, { status: 401 }], 3],
])('stops for good when %s', async (_name, answers, requests) => {
  const t = setup(answers)
  await run(100)
  await run(60 * 60_000)
  t.show('hidden')
  t.show('visible')
  t.handlers.focus()
  t.poller.refresh()
  await t.poller.loadList()
  await run(60 * 60_000)
  expect(t.calls).toHaveLength(requests)
})

it('starts clean after the person has been off the signed-in app (signed in again)', async () => {
  const t = setup([{ status: 401 }, { status: 401 }])
  await run(100)
  t.stop()
  t.poller.subscribe(() => undefined)
  await run(100)
  expect(t.calls).toHaveLength(3)
})

// Pages with no sign-in must never start the poller: the popups sit inside SessionOnly, and no public page draws the bell.
it('nothing that starts the poller is on a page without sign-in', () => {
  const root = path.resolve(__dirname, '../..')
  const layout = fs.readFileSync(path.join(root, 'app/layout.tsx'), 'utf8')
  const inside = layout.slice(layout.indexOf('<SessionOnly>'), layout.indexOf('</SessionOnly>'))
  expect(inside).toContain('<AppointmentFeedbackPrompt />')
  expect(inside).toContain('<SetterFeedbackPrompt />')
  const offenders: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name)
      if (e.isDirectory()) walk(file)
      else if (/\.tsx?$/.test(e.name)) {
        const route = '/' + path.relative(path.join(root, 'app'), path.dirname(file)).replace(/\[[^\]]+\]/g, 'x')
        const open = isPublicPath(route) || (route !== '/' && isPublicPath(route + '/x'))
        if (!open) continue
        if (/components\/Nav['"]|NotificationBell|useRealtimeUpdates/.test(fs.readFileSync(file, 'utf8'))) offenders.push(path.relative(root, file))
      }
    }
  }
  walk(path.join(root, 'app'))
  expect(offenders).toEqual([])
})

it('keeps the last values for anything the server could not read', async () => {
  const t = setup([{ status: 200, body: { unread_count: 3, prompts: [{ id: 'p' }] } }, { status: 200, body: {} }])
  await run(100)
  await run(POLL_MS)
  expect(t.last()).toMatchObject({ unreadCount: 3, appointmentPrompts: [{ id: 'p' }] })
})

it('refresh polls at once; nothing runs after the last listener leaves', async () => {
  const t = setup()
  await run(100)
  t.poller.refresh()
  await run(0)
  expect(t.calls).toHaveLength(2)
  t.stop()
  await run(60 * 60_000)
  expect(t.calls).toHaveLength(2)
  expect(t.handlers).toEqual({})
})

it('reads the list only when asked', async () => {
  const t = setup([{ status: 200, body: { notifications: [{ id: 'n' }], unread_count: 1 } }])
  await t.poller.loadList()
  expect(t.calls).toEqual(['/api/notifications?limit=10'])
  expect(t.last()).toMatchObject({ listLoaded: true, notifications: [{ id: 'n' }], unreadCount: 1 })
})
