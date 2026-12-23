/**
 * The ONE background poll behind the bell badge and the two feedback popups (GET /api/notifications/poll).
 * Once a minute while the tab is visible, nothing while it is hidden, a catch-up when it comes back, and a doubling
 * backoff while requests fail. The bell's list is not polled: it is read when the bell is opened (loadList).
 * It replaced a server stream that read the database every 10 seconds for every open tab.
 */
import type { Notification } from '@/lib/types/database'

export const POLL_MS = 60_000
export const MAX_POLL_MS = 15 * 60_000
/** Focus, tab-visible and page changes never poll more often than this. */
export const MIN_GAP_MS = 5_000

export function pollDelay(failures: number): number {
  return Math.min(POLL_MS * 2 ** failures, MAX_POLL_MS)
}

export interface PollState<Prompt, Result> {
  notifications: Notification[]
  /** false until the list has been read once, so the bell does not say "none" before it knows. */
  listLoaded: boolean
  unreadCount: number
  appointmentPrompts: Prompt[]
  inspectionResults: Result[]
}

type Doc = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>
type Win = Pick<Window, 'addEventListener' | 'removeEventListener'>

export class NotificationPoller<Prompt = unknown, Result = unknown> {
  private listeners = new Set<(s: PollState<Prompt, Result>) => void>()
  private state: PollState<Prompt, Result> = { notifications: [], listLoaded: false, unreadCount: 0, appointmentPrompts: [], inspectionResults: [] }
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight = false
  private again = false
  private failures = 0
  private lastAt: number | null = null
  /** A 401 that renewing the token did not cure: no more requests from this signed-in page. */
  private dead = false

  constructor(private doc: Doc, private win: Win, private fetcher: typeof fetch = (...a) => fetch(...a)) {}

  subscribe(listener: (s: PollState<Prompt, Result>) => void): () => void {
    this.listeners.add(listener)
    listener(this.state)
    if (this.listeners.size === 1) {
      this.doc.addEventListener('visibilitychange', this.wake)
      this.win.addEventListener('focus', this.wake)
      // A short delay so sign-in cookies are settled on first load.
      this.schedule(100)
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.doc.removeEventListener('visibilitychange', this.wake)
        this.win.removeEventListener('focus', this.wake)
        this.clear()
        // Nothing listens only once the person is off the signed-in app (e.g. at /login). Signing in from there does not
        // reload the page, so start clean or the bell would stay silent until a reload.
        this.dead = false
      }
    }
  }

  /** The tab was shown or focused, or the person changed page: poll now unless one just ran. */
  wake = (): void => {
    if (this.listeners.size === 0 || this.dead) return
    if (this.hidden()) return this.clear()
    const since = this.lastAt === null ? Infinity : Date.now() - this.lastAt
    if (since >= MIN_GAP_MS) void this.poll()
  }

  /** After the person did something (answered a prompt, marked read): poll now. */
  refresh = (): void => {
    if (this.listeners.size === 0) return
    if (this.inFlight) this.again = true
    else void this.poll()
  }

  /** The bell's 10 newest, read when it is opened. */
  loadList = async (): Promise<void> => {
    if (this.dead) return
    try {
      const res = await this.fetcher('/api/notifications?limit=10', { cache: 'no-store' })
      if (!res.ok) return
      const data = await res.json()
      this.update({ notifications: data.notifications || [], unreadCount: data.unread_count || 0, listLoaded: true })
    } catch {
      /* keep what is shown */
    }
  }

  private hidden() {
    return this.doc.visibilityState === 'hidden'
  }

  private clear() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(ms: number) {
    this.clear()
    if (this.listeners.size === 0 || this.dead || this.hidden()) return
    this.timer = setTimeout(() => void this.poll(), ms)
  }

  private update(partial: Partial<PollState<Prompt, Result>>) {
    this.state = { ...this.state, ...partial }
    this.listeners.forEach((l) => l(this.state))
  }

  private async poll(): Promise<void> {
    if (this.inFlight || this.dead || this.listeners.size === 0 || this.hidden()) return
    this.clear()
    this.inFlight = true
    this.lastAt = Date.now()
    try {
      let res = await this.fetcher('/api/notifications/poll', { cache: 'no-store' })
      if (res.status === 401) {
        // Middleware does not refresh /api/*, so a long-open page renews its own token once.
        const renewed = await this.fetcher('/api/auth/refresh', { method: 'POST' })
        if (renewed.status === 401) this.dead = true
        else if (renewed.ok) {
          res = await this.fetcher('/api/notifications/poll', { cache: 'no-store' })
          if (res.status === 401) this.dead = true
        }
      }
      if (!res.ok) throw new Error(`poll ${res.status}`)
      const data = await res.json()
      // A key the server left out (its read failed) keeps the last value.
      const next: Partial<PollState<Prompt, Result>> = {}
      if (typeof data.unread_count === 'number') next.unreadCount = data.unread_count
      if (data.prompts) next.appointmentPrompts = data.prompts
      if (data.results) next.inspectionResults = data.results
      this.update(next)
      this.failures = 0
    } catch {
      this.failures++
    } finally {
      this.inFlight = false
      if (this.again) {
        this.again = false
        void this.poll()
      } else {
        this.schedule(pollDelay(this.failures))
      }
    }
  }
}
