/**
 * The crew day page with no signal (2026-12-20, owner: "What if there's no cell service?"). Pure rules shared by the page
 * and the crew day routes; the outbox itself is lib/time-clock-queue.ts, the photos lib/crew-photo-queue.ts, the page
 * shell public/crew-sw.js. Rules: docs/rules/service-plans-and-visits.md "Crew day with no signal".
 *
 * The page shows the server's day (rendered at `renderedAt`) PLUS every tap still waiting on the phone and every tap that
 * went through after that render (`crewDayOverlay`): a reload with no signal shows the same picture as before the reload.
 * A tap that the server refused leaves the outbox's pending / sent lists, so its effect drops off and the page falls back
 * to the server's answer (the refusal is listed in the banner with "Ask the office").
 */
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { resolveTapTime } from '@/lib/time-tracking'

// ---------------------------------------------------------------------------------------------------------------------
// Server side: a late tap's time, and "already done" for a repeat
// ---------------------------------------------------------------------------------------------------------------------

/**
 * When a crew page write was TAPPED: the phone's `at`, moved by the phone's clock error at send time (`deviceNow`) and
 * never in the future — the clock writer's own `resolveTapTime`. Null (use the server's now) when the phone sent no
 * times, bad times, or a tap older than the clock accepts: a stamp is never a reason to refuse the save.
 */
export function crewTapTime(body: Record<string, unknown> | null | undefined, serverNow = new Date()): Date | null {
  const at = body?.at
  const deviceNow = body?.deviceNow
  if (typeof at !== 'string' || typeof deviceNow !== 'string' || !Number.isFinite(Date.parse(at)) || !Number.isFinite(Date.parse(deviceNow))) return null
  const r = resolveTapTime({ at, deviceNow }, serverNow)
  return 'error' in r ? null : r.at
}

/**
 * The company day a crew page write belongs to: the day it was TAPPED (`crewTapTime`, company zone), so a tap made at 4:30 PM
 * with no signal and sent the next morning is checked against yesterday's stops. Only today or yesterday (as for visits);
 * no / bad / older tap time = today.
 */
export function crewTapDay(body: Record<string, unknown> | null | undefined, timeZone: string, now = new Date()): string {
  const today = ymdInZone(now, timeZone)
  const t = crewTapTime(body, now)
  if (!t) return today
  const day = ymdInZone(t, timeZone)
  return day >= addDaysYmd(today, -1) && day <= today ? day : today
}

/** A crew Done / Skip on a visit that is already in that state: a resend (lost answer, double tap) — answer OK, change nothing. */
export function crewVisitReplay(action: string, status: string): boolean {
  return (action === 'done' && status === 'completed') || (action === 'skip' && status === 'skipped')
}

// ---------------------------------------------------------------------------------------------------------------------
// Phone side: what the waiting / just-sent taps change on screen
// ---------------------------------------------------------------------------------------------------------------------

export type OutboxItem = { id: string; endpoint: string; body: Record<string, unknown>; method?: string; label?: string; sentAt?: string; result?: Record<string, unknown> | null; owner?: string }

export type VisitOverlay = { status?: 'completed' | 'skipped'; skipReason?: string; result?: string; checklist?: Record<string, boolean> }
export type CrewDayOverlay = {
  visits: Record<string, VisitOverlay>
  /** Stops rolled away (they sit on a later day now). */
  rolled: string[]
  /** The newest roll: its words for the note ("Lot 14 rolled to Fri, Dec 11." / "… when it sends"). */
  lastRoll: { id: string; label: string | null; to: string | null } | null
  stopsDone: string[]
  /** Pallets used per STOP id (the page maps it to the stop's job). */
  pallets: Record<string, number>
  /** Pallets loaded on the truck (undefined = no tap). */
  loaded?: number | null
  /** Job checklist taps per JOB id, by item (any case): ticked / unticked, or signed by the named super. */
  jobChecklist: Record<string, Record<string, { done: boolean; signedBy?: string }>>
}

/** The prefix every crew day write of this link starts with. */
export function crewApiPrefix(token: string): string {
  return `/api/crew/day/${token}/`
}

/**
 * The taps that change this page: everything still waiting, plus taps sent AFTER the page's data was read (`renderedAt`),
 * in tap order. A tap sent before the render is already in the server's answer. `viewerId` (My day): another person's
 * waiting taps on this phone are never shown.
 */
export function overlayItems<T extends OutboxItem>(pending: readonly T[], sent: readonly T[], token: string, renderedAt: string, viewerId: string | null = null): T[] {
  const prefix = crewApiPrefix(token)
  const mine = (t: T) => !t.owner || t.owner === viewerId
  const rendered = Date.parse(renderedAt)
  const late = sent.filter((t) => t.endpoint.startsWith(prefix) && (!Number.isFinite(rendered) || Date.parse(t.sentAt ?? '') > rendered))
  return [...late, ...pending.filter((t) => t.endpoint.startsWith(prefix))].filter(mine)
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).trim())
  return Number.isFinite(n) ? n : null
}

/** Fold the taps (oldest first) into what the page should show on top of the server's day. */
export function crewDayOverlay(items: readonly OutboxItem[], token: string): CrewDayOverlay {
  const prefix = crewApiPrefix(token)
  const out: CrewDayOverlay = { visits: {}, rolled: [], lastRoll: null, stopsDone: [], pallets: {}, jobChecklist: {} }
  for (const t of items) {
    if (!t.endpoint.startsWith(prefix) || (t.method && t.method !== 'POST')) continue
    const path = t.endpoint.slice(prefix.length).split('?')[0]
    const parts = path.split('/')
    const b = t.body ?? {}
    if (parts[0] === 'visits' && parts[1] && parts.length === 2) {
      const v = (out.visits[parts[1]] ??= {})
      if (b.action === 'done') {
        v.status = 'completed'
        if (typeof b.result === 'string') v.result = b.result
      } else if (b.action === 'skip') {
        v.status = 'skipped'
        if (typeof b.reason === 'string') v.skipReason = b.reason
      }
    } else if (parts[0] === 'visits' && parts[1] && parts[2] === 'checklist' && typeof b.label === 'string' && typeof b.done === 'boolean') {
      const v = (out.visits[parts[1]] ??= {})
      v.checklist = { ...(v.checklist ?? {}), [b.label]: b.done }
    } else if (parts[0] === 'roll' && typeof b.id === 'string') {
      if (!out.rolled.includes(b.id)) out.rolled.push(b.id)
      const to = typeof t.result?.to === 'string' ? (t.result.to as string) : null
      out.lastRoll = { id: b.id, label: t.label ?? null, to }
    } else if (parts[0] === 'stops' && parts[1] && parts[2] === 'done') {
      if (!out.stopsDone.includes(parts[1])) out.stopsDone.push(parts[1])
    } else if (parts[0] === 'pallets' && typeof b.id === 'string') {
      const n = num(b.used)
      if (n !== null) out.pallets[b.id] = n
    } else if (parts[0] === 'load') {
      out.loaded = num(b.palletsLoaded)
    } else if (parts[0] === 'jobs' && parts[1] && parts[2] === 'checklist' && typeof b.label === 'string') {
      const key = b.label.trim().toLowerCase()
      const j = (out.jobChecklist[parts[1]] ??= {})
      if (b.action === 'tick' && typeof b.done === 'boolean') j[key] = { done: b.done }
      else if (b.action === 'signoff' && typeof b.name === 'string') j[key] = { done: true, signedBy: b.name }
    }
  }
  return out
}

/** A visit as the page shows it: the server's row with the waiting taps on top. */
export function applyVisitOverlay<V extends { status: string; skipReason: string | null; accessNotes: string | null; checklist: Array<{ label: string; done: boolean }> }>(v: V, o: VisitOverlay | undefined): V {
  if (!o) return v
  let next = v
  if (o.checklist) next = { ...next, checklist: next.checklist.map((c) => (c.label in o.checklist! ? { ...c, done: o.checklist![c.label] } : c)) }
  if (o.status && next.status === 'scheduled') next = { ...next, status: o.status, accessNotes: null, ...(o.status === 'skipped' ? { skipReason: o.skipReason ?? next.skipReason } : {}) }
  return next
}

/**
 * A job's checklist as the crew page shows it: the server's list with the waiting taps on top, and a photo item whose photo is still on
 * the phone (or uploaded since the page was read) counts as ticked ("sends later"). `waiting` marks what the server has not confirmed.
 */
export function applyJobChecklistOverlay<C extends { label: string; done: boolean; kind?: string; signoff?: { name: string; at: string } }>(
  items: readonly C[],
  taps: Record<string, { done: boolean; signedBy?: string }> | undefined,
  photoKeys: ReadonlySet<string>
): Array<C & { waiting?: boolean; signedBy?: string }> {
  return items.map((c) => {
    const key = c.label.trim().toLowerCase()
    const t = taps?.[key]
    if (t && t.done !== c.done) return { ...c, done: t.done, waiting: true, ...(t.signedBy ? { signedBy: t.signedBy } : {}) }
    if (!c.done && c.kind === 'photo' && photoKeys.has(key)) return { ...c, done: true, waiting: true }
    return c
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Lot items (the "+ Add item" list on a lot stop)
// ---------------------------------------------------------------------------------------------------------------------

export type LotLine = { id: string; description: string; unit: string | null; qty: number; note: string | null; fraction: boolean; canChange: boolean; waiting?: boolean }

/**
 * This crew's lines on one lot stop with the waiting / just-sent taps on top: an add still on the phone shows as a waiting
 * line (no change buttons until it has a server id); a sent add whose line isn't in the server's list yet appears with its id;
 * a change / remove applies to its line. Adds are matched by the server id, so a reload never shows a line twice.
 */
export function lotLinesOverlay(lines: readonly LotLine[], items: readonly OutboxItem[], stopId: string, catalog: ReadonlyArray<{ id: string; unit: string | null; fraction: boolean }>): LotLine[] {
  let out = [...lines]
  for (const t of items) {
    if (!t.endpoint.endsWith('/lot-items') || t.body?.id !== stopId) continue
    const b = t.body
    const method = t.method ?? 'POST'
    if (method === 'POST') {
      const id = typeof t.result?.id === 'string' ? (t.result.id as string) : null
      if (id && out.some((l) => l.id === id)) continue
      const item = catalog.find((c) => c.id === b.itemId)
      out = [...out, { id: id ?? `waiting:${t.id}`, description: t.label ?? 'Item', unit: item?.unit ?? null, qty: num(b.qty) ?? 0, note: typeof b.note === 'string' && b.note ? b.note : null, fraction: !!item?.fraction, canChange: !!id, waiting: !id }]
    } else if (method === 'PATCH') {
      const q = num(b.qty)
      if (q !== null) out = out.map((l) => (l.id === b.lineId ? { ...l, qty: q } : l))
    } else if (method === 'DELETE') {
      out = out.filter((l) => l.id !== b.lineId)
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// The day as of …
// ---------------------------------------------------------------------------------------------------------------------

/** A page older than this when it opened came from the phone's saved copy (the crew service worker), not the server. */
export const STALE_PAGE_MS = 2 * 60_000

/**
 * "Offline — showing the day as of 6:42 AM" (the time the server read the day, company time zone) while the phone has no
 * signal; "This page is from 6:42 AM" when there is signal but the page was already old when it opened (`openedAt`: the phone's
 * saved copy was shown). Null otherwise.
 */
export function offlineNote(renderedAt: string, timeZone: string, opts: { openedAt: number; online: boolean }): string | null {
  const t = Date.parse(renderedAt)
  if (!Number.isFinite(t)) return null
  if (opts.online && opts.openedAt - t < STALE_PAGE_MS) return null
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(t))
  // With signal back it is only an old page, not "Offline".
  return opts.online ? `This page is from ${time}` : `Offline — showing the day as of ${time}`
}
