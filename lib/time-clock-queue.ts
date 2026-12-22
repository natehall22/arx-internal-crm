'use client'

/**
 * The phone's ONE outbox (same pattern as the canvass offline store: Zustand + persist in localStorage, so a tap made with
 * no signal survives closing the page). The time clock AND every crew day page write (stop Done, roll / Can't finish /
 * Skip, pallets, pallets loaded, lot items, checklist ticks — 2026-12-20, "What if there's no cell service?") go through
 * it. Taps are sent IN TAP ORDER (one line for every endpoint), each with the phone time it was tapped (`at`, set by the
 * caller) and the phone time it was sent (`deviceNow`) — the server uses the first and checks the second against its own
 * clock. Each tap has its own id (`tapId`), so a resend after a lost response changes nothing (every receiving route
 * answers a repeat as done).
 *
 * A refusal retrying can't fix (`permanent: true`, or a 4xx other than 401 / 408 / 429) moves the tap to `failed` with the
 * server's words so the phone can show it; anything else (no signal, 5xx) stops the run and is tried again later.
 * `after`: a tap that only makes sense once another went through (the clock stop after a roll) fails with it — unless
 * the refusal said the work is already settled (`alreadyMoved: true`: the office moved it first), which counts as done.
 * `waitFor`: a key the page's gate checks (`setOutboxGate`): a stop's Done waits while that stop's photos are still
 * uploading, so the server sees them first; with no page (no gate) it waits too. Never longer than WAIT_MAX_MS: then it
 * goes and the server's own photo check decides.
 * `owner`: the signed-in person a session-bound tap (a My day `me.` link) was made by; it is sent only while that same
 * person is signed in on this phone (`setOutboxOwner`), else it waits. Texted-link taps have no owner.
 * NOT one global line: a held tap holds only the taps that depend on it — the same link's later taps (location / owner
 * holds keep a crew's clock in order), the same `waitFor` key, and `after` children. A Done waiting for its photos never
 * holds another stop's taps or the clock. No signal / server trouble stops the whole run (everything would fail anyway).
 * `sent`: the last few taps that went through (bodies without notes), with the server's answer, so a page rendered before
 * them still shows them. Cleared at sign-out (`forgetOutboxOnSignOut`).
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** `hold`: still waiting for the phone's location (at most HOLD_MS); it keeps its place in line meanwhile. */
export type QueuedTap = {
  id: string
  endpoint: string
  body: Record<string, unknown>
  queuedAt: string
  hold?: boolean
  /** POST unless set (lot items change / remove). */
  method?: 'POST' | 'PATCH' | 'DELETE'
  /** Only send once this tap went through; if it failed, this one fails too. */
  after?: string
  /** Wait while the page's gate says this key is still busy (a stop's photos uploading). */
  waitFor?: string
  /** Plain words for the failed list ("Lot 14 done"). */
  label?: string
  /** The signed-in person who made a session-bound tap (My day). */
  owner?: string
}
export type SentTap = QueuedTap & { sentAt: string; result: Record<string, unknown> | null }
export type EnqueueOptions = Pick<QueuedTap, 'method' | 'after' | 'waitFor' | 'label' | 'owner'>

/** How many sent taps are kept (only until the page is read again; never note text). */
export const SENT_KEEP = 40
/** Free text never kept in the sent list (it outlives the page; a shared truck phone). */
const SENT_DROP_KEYS = ['note', 'notes', 'problem', 'lat', 'lng', 'checkNumber', 'signature']
/** The only parts of the server's answer a page reads back (a roll's day, an added line's id). */
const SENT_RESULT_KEYS = ['ok', 'id', 'to', 'replay', 'alreadyDone', 'existing']
/** The longest a tap waits for its `waitFor` key (a stop's photos) before it goes anyway. */
export const WAIT_MAX_MS = 10 * 60_000
/** Words for a tap that never went because the one it depended on failed. */
export const AFTER_FAILED_ERROR = 'Not sent: the save before it didn’t go through.'

let owner: string | null = null
/** Who is signed in on this phone (the crew page for a My day link says so); null = nobody known: owner-tagged taps wait. */
export function setOutboxOwner(id: string | null) {
  owner = id
}
export function getOutboxOwner(): string | null {
  return owner
}
/** Session-bound endpoints: a My day link's crew writes. A texted link is its own key. */
export function sessionBound(endpoint: string): boolean {
  return endpoint.startsWith('/api/crew/day/me.')
}
/** The run each tap belongs to (its order is kept against the others in it): one crew link, or one endpoint. */
export function laneOf(endpoint: string): string {
  const m = /^\/api\/crew\/day\/[^/]+\//.exec(endpoint)
  return m ? m[0] : endpoint
}

type Gate = (key: string) => boolean | Promise<boolean>
let gate: Gate | null = null
/** The crew page tells the outbox which keys are still busy (true = wait). Returns the unregister function. */
export function setOutboxGate(fn: Gate | null): () => void {
  gate = fn
  return () => {
    if (gate === fn) gate = null
  }
}

/** The longest a tap waits for a location before it goes without one. */
export const HOLD_MS = 5000
/** `satisfied`: refused, but the work is already where the tap wanted it (the office moved it first): `after` children still go. */
export type FailedTap = QueuedTap & { error: string; satisfied?: boolean }

type QueueState = {
  pending: QueuedTap[]
  failed: FailedTap[]
  sent: SentTap[]
  sending: boolean
  lastSentAt: string | null
  /** Queue a tap NOW (its place in line is fixed at the tap); a location, if asked for, is attached when it arrives. */
  enqueue: (endpoint: string, body: Record<string, unknown>, location?: Promise<{ lat: number; lng: number } | null>, opts?: EnqueueOptions) => string
  flush: () => Promise<void>
  dismissFailed: (id: string) => void
  /** Sign-out: forget the sent list and the failed list (their words are about the person leaving). Waiting taps stay: a texted link's go as before, a My day tap waits for its own person. */
  forgetOnSignOut: () => void
}

export function newTapId(): string {
  const c = typeof crypto !== 'undefined' ? crypto : null
  if (c && 'randomUUID' in c) return c.randomUUID()
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

/** A response that retrying won't change. */
export function isPermanentRefusal(status: number, body: { permanent?: unknown } | null): boolean {
  if (body?.permanent === true) return true
  if (body?.permanent === false) return false
  return status >= 400 && status < 500 && status !== 408 && status !== 429 && status !== 401
}

type Store = { set: (fn: Partial<QueueState> | ((s: QueueState) => Partial<QueueState>)) => void; get: () => QueueState }

/** The run in progress, and whether a call came in during it (a tap just queued): then it goes round once more. */
let running: Promise<void> | null = null
let rerun = false

/**
 * One pass over the waiting taps in tap order; a held tap holds only what depends on it (see the top of this file).
 * Returns 'progress' when something was sent / settled, 'idle' when nothing could go, 'stop' on no signal / server trouble.
 */
async function onePass({ set, get }: Store): Promise<'progress' | 'idle' | 'stop'> {
  let progress = false
  const blocked = new Set<string>()
  for (const tid of get().pending.map((t) => t.id)) {
    const next = get().pending.find((t) => t.id === tid)
    if (!next) continue
    const lane = `lane:${laneOf(next.endpoint)}`
    const waitKey = next.waitFor ? `wait:${next.waitFor}` : null
    const hold = (...keys: Array<string | null>) => {
      blocked.add(`id:${next.id}`)
      for (const k of keys) if (k) blocked.add(k)
    }
    if (blocked.has(lane) || (waitKey && blocked.has(waitKey)) || (next.after && blocked.has(`id:${next.after}`))) {
      // Behind a held tap of the same run: it keeps its place, and so do the taps behind it.
      hold(lane, waitKey)
      continue
    }
    const parent = next.after ? get().failed.find((f) => f.id === next.after) : undefined
    if (parent && !parent.satisfied) {
      set((s) => ({ pending: s.pending.filter((t) => t.id !== next.id), failed: [...s.failed, { ...next, error: AFTER_FAILED_ERROR }].slice(-20) }))
      progress = true
      continue
    }
    // Still waiting for its location (never longer than HOLD_MS, also after a reload): the same run's later taps wait behind it.
    if (next.hold && Date.now() - Date.parse(next.queuedAt) < HOLD_MS) {
      hold(lane)
      continue
    }
    // A My day tap goes only while the person who made it is signed in here.
    if (next.owner && next.owner !== owner) {
      hold(lane)
      continue
    }
    if (next.waitFor && Date.now() - Date.parse(next.queuedAt) < WAIT_MAX_MS) {
      const g = gate
      let busy = true
      if (g) {
        try {
          busy = await g(next.waitFor)
        } catch {
          busy = true
        }
      }
      if (busy) {
        hold(waitKey)
        continue
      }
    }
    let res: Response | null = null
    try {
      res = await fetch(next.endpoint, {
        method: next.method ?? 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...next.body, deviceNow: new Date().toISOString() }),
      })
    } catch {
      res = null
    }
    if (!res) return 'stop' // no signal: keep everything, try later
    const out = (await res.json().catch(() => null)) as { error?: string; permanent?: unknown; alreadyMoved?: unknown } | null
    if (res.ok) {
      const sentAt = new Date().toISOString()
      const body = Object.fromEntries(Object.entries(next.body).filter(([k]) => !SENT_DROP_KEYS.includes(k)))
      const result = out && typeof out === 'object' ? (Object.fromEntries(Object.entries(out).filter(([k]) => SENT_RESULT_KEYS.includes(k))) as Record<string, unknown>) : null
      set((s) => ({ pending: s.pending.filter((t) => t.id !== next.id), sent: [...s.sent, { ...next, body, sentAt, result }].slice(-SENT_KEEP), lastSentAt: sentAt }))
      progress = true
      continue
    }
    if (isPermanentRefusal(res.status, out)) {
      set((s) => ({ pending: s.pending.filter((t) => t.id !== next.id), failed: [...s.failed, { ...next, error: out?.error || 'The office needs to fix this one.', ...(out?.alreadyMoved === true ? { satisfied: true } : {}) }].slice(-20) }))
      progress = true
      continue
    }
    return 'stop' // server trouble: keep the order, try later
  }
  return progress ? 'progress' : 'idle'
}

async function runFlush(store: Store): Promise<void> {
  store.set({ sending: true })
  try {
    for (let i = 0; i < 100; i++) {
      rerun = false
      const r = await onePass(store)
      if (r === 'stop') break
      if (r === 'idle' && !rerun) break
    }
  } finally {
    store.set({ sending: false })
  }
}

export const useTimeClockQueue = create<QueueState>()(
  persist(
    (set, get) => ({
      pending: [],
      failed: [],
      sent: [],
      sending: false,
      lastSentAt: null,
      enqueue: (endpoint, body, location, opts) => {
        const id = typeof body.tapId === 'string' ? body.tapId : newTapId()
        // A double tap of the same tap id is ONE tap.
        if (get().pending.some((t) => t.id === id) || get().sent.some((t) => t.id === id)) return id
        const extra: EnqueueOptions = {}
        if (opts?.method && opts.method !== 'POST') extra.method = opts.method
        if (opts?.after) extra.after = opts.after
        if (opts?.waitFor) extra.waitFor = opts.waitFor
        if (opts?.label) extra.label = opts.label
        if (opts?.owner) extra.owner = opts.owner
        else if (sessionBound(endpoint) && owner) extra.owner = owner
        set((s) => ({ pending: [...s.pending, { id, endpoint, body: { ...body, tapId: id }, queuedAt: new Date().toISOString(), hold: !!location, ...extra }] }))
        if (location) {
          const release = (loc: { lat: number; lng: number } | null) => {
            set((s) => ({ pending: s.pending.map((t) => (t.id === id && t.hold ? { ...t, hold: false, body: { ...t.body, ...(loc ?? {}) } } : t)) }))
            void get().flush()
          }
          void Promise.race([location.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), HOLD_MS))]).then(release)
        }
        void get().flush()
        return id
      },
      flush: () => {
        // One run at a time; a call during a run (a tap just queued) makes the run go round once more, and waits for it.
        if (running) {
          rerun = true
          return running
        }
        running = runFlush({ set, get }).finally(() => {
          running = null
        })
        return running
      },
      dismissFailed: (id) => set((s) => ({ failed: s.failed.filter((t) => t.id !== id) })),
      forgetOnSignOut: () => {
        owner = null
        set({ sent: [], failed: [] })
      },
    }),
    { name: 'time-clock-queue', partialize: (s) => ({ pending: s.pending, failed: s.failed, sent: s.sent, lastSentAt: s.lastSentAt }) }
  )
)

if (typeof window !== 'undefined') {
  const nudge = () => void useTimeClockQueue.getState().flush()
  window.addEventListener('online', nudge)
  window.addEventListener('focus', nudge)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && nudge())
  window.setInterval(nudge, 30_000)
}
