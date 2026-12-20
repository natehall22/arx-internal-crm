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
 * `after`: a tap that only makes sense once another went through (the clock stop after a roll) fails with it.
 * `waitFor`: a key the page's gate checks (`setOutboxGate`): a stop's Done waits while that stop's photos are still
 * uploading, so the server sees them first; with no page (no gate) such a tap waits for the crew page to open.
 * `sent`: the last taps that went through, with the server's answer, so a page rendered before them still shows them.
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
}
export type SentTap = QueuedTap & { sentAt: string; result: Record<string, unknown> | null }
export type EnqueueOptions = Pick<QueuedTap, 'method' | 'after' | 'waitFor' | 'label'>

/** How many sent taps are kept (enough for a whole day of one crew phone). */
export const SENT_KEEP = 120
/** Words for a tap that never went because the one it depended on failed. */
export const AFTER_FAILED_ERROR = 'Not sent: the save before it didn’t go through.'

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
export type FailedTap = QueuedTap & { error: string }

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
      flush: async () => {
        if (get().sending) return
        set({ sending: true })
        try {
          for (;;) {
            const next = get().pending[0]
            if (!next) break
            // Taps go in tap order: one still waiting for its location holds the line (never longer than HOLD_MS,
            // also after a reload).
            if (next.hold && Date.now() - Date.parse(next.queuedAt) < HOLD_MS) break
            if (next.after && get().failed.some((f) => f.id === next.after)) {
              set((s) => ({ pending: s.pending.filter((t) => t.id !== next.id), failed: [...s.failed, { ...next, error: AFTER_FAILED_ERROR }].slice(-20) }))
              continue
            }
            if (next.waitFor) {
              const g = gate
              if (!g) break // no crew page open to say whether its photos are in: wait for it
              let busy = true
              try {
                busy = await g(next.waitFor)
              } catch {
                busy = true
              }
              if (busy) break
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
            if (!res) break // no signal: keep it, try later
            const out = (await res.json().catch(() => null)) as { error?: string; permanent?: unknown } | null
            if (res.ok) {
              const sentAt = new Date().toISOString()
              set((s) => ({ pending: s.pending.filter((t) => t.id !== next.id), sent: [...s.sent, { ...next, sentAt, result: out as Record<string, unknown> | null }].slice(-SENT_KEEP), lastSentAt: sentAt }))
              continue
            }
            if (isPermanentRefusal(res.status, out)) {
              set((s) => ({ pending: s.pending.filter((t) => t.id !== next.id), failed: [...s.failed, { ...next, error: out?.error || 'The office needs to fix this one.' }].slice(-20) }))
              continue
            }
            break // server trouble: keep the order, try later
          }
        } finally {
          set({ sending: false })
        }
      },
      dismissFailed: (id) => set((s) => ({ failed: s.failed.filter((t) => t.id !== id) })),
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
