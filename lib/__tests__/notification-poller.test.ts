/** @jest-environment node */
import fs from 'fs'
import path from 'path'
import { MAX_POLL_MS, MIN_GAP_MS, NotificationPoller, POLL_MS, TIMEOUT_MS, pollDelay } from '@/lib/notification-poller'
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

it('backs off 1, 2, then 5 minutes while requests fail, and returns to a minute on success', async () => {
  expect([0, 1, 2, 3, 20].map(pollDelay)).toEqual([60_000, 60_000, 120_000, MAX_POLL_MS, MAX_POLL_MS])
  const t = setup([{ status: 500 }, { status: 500 }, { status: 500 }])
  await run(100)
  for (const [wait, total] of [[POLL_MS, 2], [2 * POLL_MS, 3], [5 * POLL_MS, 4], [POLL_MS, 5]]) {
    await run(wait - 1)
    expect(t.calls).toHaveLength(total - 1)
    await run(1)
    expect(t.calls).toHaveLength(total)
  }
})

it('keeps polling after a quick hide and return', async () => {
  const t = setup()
  await run(100)
  t.show('hidden')
  await run(1000)
  t.show('visible')
  await run(MIN_GAP_MS)
  expect(t.calls).toHaveLength(2)
  await run(POLL_MS)
  expect(t.calls).toHaveLength(3)
})

it.each([
  ['server errors', 500, 2],
  ['401s', 401, 4],
])('repeated focus while failing (%s) asks at most every few seconds', async (_name, status, most) => {
  const t = setup(Array.from({ length: 50 }, () => ({ status })))
  await run(100)
  await run(MIN_GAP_MS)
  const before = t.calls.length
  for (let i = 0; i < 20; i++) {
    t.handlers.focus()
    await run(i === 19 ? 499 : 500) // 20 focuses in just under 10 seconds
  }
  expect(t.calls.length - before).toBe(most)
})

it('renews an expired token and retries', async () => {
  const t = setup([{ status: 401 }, { status: 200 }])
  await run(100)
  expect(t.calls).toEqual(['/api/notifications/poll', '/api/auth/refresh', '/api/notifications/poll'])
  expect(t.last().unreadCount).toBe(2)
})

it.each([
  ['the refresh also answers 401', [{ status: 401 }, { status: 401 }]],
  ['the renewed token is refused once', [{ status: 401 }, { status: 200 }, { status: 401 }]],
])('a passing 401 does not silence notifications when %s', async (_name, answers) => {
  const t = setup([...answers])
  await run(100)
  expect(t.last().unreadCount).toBe(0)
  await run(POLL_MS)
  expect(t.last().unreadCount).toBe(2)
  const n = t.calls.length
  await run(POLL_MS)
  expect(t.calls).toHaveLength(n + 1)
})

it('a request that never answers does not stop the polling', async () => {
  const doc = { visibilityState: 'visible' as const, addEventListener: () => undefined, removeEventListener: () => undefined }
  const fetcher = jest.fn(() => new Promise<Response>(() => undefined))
  new NotificationPoller(doc as any, doc as any, fetcher as any).subscribe(() => undefined)
  await run(100)
  await run(TIMEOUT_MS + POLL_MS)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('a response body that stalls does not stop the polling', async () => {
  const doc = { visibilityState: 'visible' as const, addEventListener: () => undefined, removeEventListener: () => undefined }
  const fetcher = jest.fn(async () => ({ status: 200, ok: true, json: () => new Promise(() => undefined) }) as unknown as Response)
  new NotificationPoller(doc as any, doc as any, fetcher as any).subscribe(() => undefined)
  await run(100)
  await run(TIMEOUT_MS + POLL_MS)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('says when the list could not be read, and a retry clears it', async () => {
  const t = setup([{ status: 500 }, { status: 200, body: { notifications: [], unread_count: 0 } }])
  await t.poller.loadList()
  expect(t.last()).toMatchObject({ listFailed: true, listLoaded: false })
  await t.poller.loadList()
  expect(t.last()).toMatchObject({ listFailed: false, listLoaded: true })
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
