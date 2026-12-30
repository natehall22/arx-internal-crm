/**
 * Website leads that did not get in, and doors that went quiet: the rules (client-safe, pure).
 * A "door" is one way leads come in: a lead source's link or form, or the company's request page.
 * Reads and writes: lib/lead-doors-db.ts. Screen: Admin → Campaigns → Connect your website.
 */
import { formatDateShortYear } from '@/lib/format'
import { ymdInZone } from '@/lib/timezone'

export const TURNED_AWAY_REASONS = ['off', 'old_link', 'unknown_link', 'no_trap', 'bad_format', 'missing', 'same_id', 'visitor_limit', 'daily_cap', 'save_failed'] as const
export type TurnedAwayReason = (typeof TURNED_AWAY_REASONS)[number]

type ReasonRule = {
  /** Tries before the owner is told. null = never told (likely spam, or the person saw why and fixed it); still listed. */
  tellAfter: number | null
  /** Does a lead getting in through the same door show this is over? Not when another form or an old link is the broken part. */
  overWhenLeadArrives: boolean
  /** Why, in an owner's words. */
  why: string
  /** What to do about it. */
  fix: string
}
export const REASON_RULES: Readonly<Record<TurnedAwayReason, ReasonRule>> = Object.freeze({
  off: { tellAfter: 1, overWhenLeadArrives: true, why: 'This lead source is turned off, but your website still sends to it.', fix: 'Turn it back on under Lead Sources.' },
  old_link: { tellAfter: 1, overWhenLeadArrives: false, why: 'Your website still uses an old link that was replaced or deleted.', fix: 'Put the new link or form code on your website.' },
  // Nothing secret came with these, so one alone proves little.
  unknown_link: { tellAfter: 2, overWhenLeadArrives: false, why: 'A form sent requests without a link we know.', fix: 'Put the link or form code from Lead Sources on your website.' },
  no_trap: { tellAfter: 3, overWhenLeadArrives: false, why: 'The form on your website is not the form code from here.', fix: 'Copy the form code again under Lead Sources, or make a separate source for the other tool.' },
  bad_format: { tellAfter: 1, overWhenLeadArrives: false, why: 'Your website sends the form in a way we can’t read.', fix: 'Use the form code from Lead Sources, or ask your website person to send JSON.' },
  missing: { tellAfter: 3, overWhenLeadArrives: true, why: 'Requests came without a name, or without a phone or email.', fix: 'Check that your form asks for them.' },
  same_id: { tellAfter: 1, overWhenLeadArrives: false, why: 'Your website sends the same id for everyone, so only the first person gets through.', fix: 'Ask your website person to leave out the id, or to send a different one each time.' },
  visitor_limit: { tellAfter: null, overWhenLeadArrives: true, why: 'Many requests came from one place in a few minutes.', fix: 'This is usually spam.' },
  daily_cap: { tellAfter: 1, overWhenLeadArrives: true, why: 'The most requests for one day was reached.', fix: 'Look for spam, or raise the limit.' },
  save_failed: { tellAfter: 1, overWhenLeadArrives: true, why: 'Requests came in but could not be saved.', fix: 'Add the people below as leads.' },
})
export const isTurnedAwayReason = (v: unknown): v is TurnedAwayReason => (TURNED_AWAY_REASONS as readonly unknown[]).includes(v)

/** What a person typed, kept so the owner can still reach them. Nothing else from the post is kept. */
export type HeldDetails = Partial<Record<'name' | 'phone' | 'email' | 'address' | 'service_requested' | 'message' | 'campaign' | 'from', string>>

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/
export const looksLikePhone = (v: unknown): boolean => typeof v === 'string' && v.replace(/\D/g, '').length >= 7 && v.length <= 40
export const looksLikeEmail = (v: unknown): boolean => typeof v === 'string' && v.length <= 200 && EMAIL_RE.test(v.trim())
export const canBeReached = (d: HeldDetails): boolean => looksLikePhone(d.phone) || looksLikeEmail(d.email)

/** The same person trying again: their email, else the last ten digits of their phone. */
export function samePersonKey(d: HeldDetails): string | null {
  if (looksLikeEmail(d.email)) return `e:${d.email!.trim().toLowerCase()}`
  if (looksLikePhone(d.phone)) return `p:${d.phone!.replace(/\D/g, '').slice(-10)}`
  return null
}

/** A phone or an email in common: the same person. Two people who share neither are different, also when there is little to go on. */
export function sharesContact(a: HeldDetails, b: HeldDetails): boolean {
  const phone = (d: HeldDetails) => (d.phone ?? '').replace(/\D/g, '').slice(-10)
  const email = (d: HeldDetails) => (d.email ?? '').trim().toLowerCase()
  return (!!phone(a) && phone(a) === phone(b)) || (!!email(a) && email(a) === email(b))
}

export type TurnedAwayRow = {
  id: string
  lead_source_id: string | null
  source_name: string | null
  reason: string
  created_at: string
  sent_from: string | null
  told_at: string | null
  /** Someone said this door is fixed. Never set by adding or removing a person. */
  fixed_at: string | null
}
/** A row whose person has not been handled yet. */
export type HeldRow = Pick<TurnedAwayRow, 'id' | 'lead_source_id' | 'source_name' | 'reason' | 'created_at' | 'sent_from'> & { details: HeldDetails | null }
/** `last_lead_at` = the newest lead that came in through it (from the leads themselves, lib/lead-doors-db.ts), not the stored counter. */
export type DoorSource = { id: string; name: string; is_active: boolean; webhook_enabled: boolean; last_lead_at: string | null; request_page?: boolean }

/** Rows of one door and one reason (and, with no known link, one website): told and fixed together. */
export type Trouble = { doorId: string | null; name: string; reason: TurnedAwayReason; rows: TurnedAwayRow[]; since: string; /** Tell the owner now: for the first time, or again because it has gone on for another week. */ tell: 'first' | 'reminder' | null }

const DAY = 86_400_000
/** A try older than this says nothing about today. */
export const STILL_HAPPENING_DAYS = 30
/** Never tell the owner about the same door and reason twice within this many days, unless they said it was fixed. */
const TELL_AGAIN_DAYS = 7
/** After this the row, and the person in it, is deleted. */
export const KEEP_TURNED_AWAY_DAYS = 90

/**
 * Anyone can send posts with no known link, each naming a new website. Past this many told in a week the rest wait their turn, so a
 * stranger cannot ring the bell every hour.
 */
const UNKNOWN_TOLD_PER_WEEK = 3

export const isOn = (s: DoorSource) => s.is_active && (s.webhook_enabled || !!s.request_page)

/** "www.acme.com" and "acme.com" are one website. */
export const sameWebsite = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.replace(/^www\./, '') === b.replace(/^www\./, '')

/** One door and one reason. By website too when no link is known: junk must not hide a real website that breaks later. */
const troubleKey = (r: Pick<TurnedAwayRow, 'lead_source_id' | 'source_name' | 'reason' | 'sent_from'>) => `${r.lead_source_id ?? r.source_name ?? ''}|${r.reason}|${r.reason === 'unknown_link' ? r.sent_from ?? '' : ''}`

/** What is going wrong right now, oldest first. `rows` = every row kept (fixed ones too: they say what was already told). */
export function currentTroubles(rows: readonly TurnedAwayRow[], sources: readonly DoorSource[], now: Date, /** The company's own website: always told, however many strangers rang first. */ ownSite: string | null = null): Trouble[] {
  const byId = new Map(sources.map((s) => [s.id, s]))
  const daysSince = (iso: string) => (now.getTime() - Date.parse(iso)) / DAY
  const groups = new Map<string, TurnedAwayRow[]>()
  for (const r of rows) {
    if (!isTurnedAwayReason(r.reason)) continue
    const key = troubleKey(r)
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  let unknownTold = Array.from(groups.values()).filter((g) => g[0].reason === 'unknown_link' && g.some((r) => r.told_at && daysSince(r.told_at) < 7)).length
  const out: Trouble[] = []
  for (const all of Array.from(groups.values())) {
    const reason = all[0].reason as TurnedAwayReason
    const rule = REASON_RULES[reason]
    if (rule.tellAfter == null) continue
    const source = all[0].lead_source_id ? byId.get(all[0].lead_source_id) : undefined
    if (reason === 'off' && source && isOn(source)) continue // turned back on
    const over = rule.overWhenLeadArrives && source?.last_lead_at ? Date.parse(source.last_lead_at) : 0
    const open = all
      .filter((r) => !r.fixed_at && Date.parse(r.created_at) > over)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    // Said to be fixed and it happens again: one try is enough.
    const enough = all.some((r) => r.fixed_at) ? 1 : rule.tellAfter
    if (open.length < enough || daysSince(open[open.length - 1].created_at) > STILL_HAPPENING_DAYS) continue
    const lastTold = Math.max(0, ...open.map((r) => (r.told_at ? Date.parse(r.told_at) : 0)))
    let tell: Trouble['tell'] = null
    if (lastTold) {
      // Told, and it still goes on: once more after a week, only when someone was turned away since.
      if (now.getTime() - lastTold >= TELL_AGAIN_DAYS * DAY && open.some((r) => !r.told_at && Date.parse(r.created_at) > lastTold)) tell = 'reminder'
    } else if (!all.some((r) => r.told_at && !r.fixed_at && daysSince(r.told_at) < TELL_AGAIN_DAYS)) tell = 'first'
    const own = sameWebsite(all[0].sent_from, ownSite)
    if (tell === 'first' && reason === 'unknown_link' && !own && unknownTold++ >= UNKNOWN_TOLD_PER_WEEK) tell = null
    out.push({ doorId: source ? source.id : null, name: source?.name || all[0].source_name || all[0].sent_from || 'Your website', reason, rows: open, since: open[0].created_at, tell })
  }
  return out.sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
}

/* ---- Making room when the list is full ---- */

/** A row that only says "some people could not be kept", one a day at most. Not a reason a lead was refused: no trouble, no person. */
export const NOT_KEPT = 'not_kept'
/** How long the screen says so. */
const NOT_KEPT_SHOWN_DAYS = 7
/** When people were last left out, if lately. */
export function lastNotKept(rows: readonly Pick<TurnedAwayRow, 'reason' | 'created_at'>[], now: Date): string | null {
  const times = rows.filter((r) => r.reason === NOT_KEPT && now.getTime() - Date.parse(r.created_at) <= NOT_KEPT_SHOWN_DAYS * DAY).map((r) => r.created_at)
  return times.sort().pop() ?? null
}

/** Tries of one door and reason that must be there for the alarm to see it. */
export const triesToBeSeen = (reason: TurnedAwayReason): number => REASON_RULES[reason].tellAfter ?? 1

export type RoomRow = Omit<TurnedAwayRow, 'created_at'> & { created_at: string; handled_at: string | null }
/**
 * The one row to delete when the list is full, for the post that made it so (`ownId`). In order: rows already dealt with, then the
 * oldest post with no known link from the website that has the most. Never a real person nobody has handled: null = no room can be made.
 * Kept back so the alarm still works: the first tries of a trouble the owner has not heard of, and the last one they were told about.
 * Only when strangers have filled the list twice over are those of posts with no known link given up too.
 */
export function rowToDrop(rows: readonly RoomRow[], ownId: string, limit: number): RoomRow | null {
  const oldestFirst = [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1))
  const groups = new Map<string, RoomRow[]>()
  for (const r of oldestFirst) groups.set(troubleKey(r), [...(groups.get(troubleKey(r)) ?? []), r])
  const needed = new Set<string>([ownId])
  for (const all of Array.from(groups.values())) {
    const open = all.filter((r) => !r.fixed_at)
    const told = open.filter((r) => r.told_at)
    const keep = told.length ? told.slice(-1) : isTurnedAwayReason(all[0].reason) ? open.slice(0, triesToBeSeen(all[0].reason)) : []
    keep.forEach((r) => needed.add(r.id))
  }
  const free = oldestFirst.filter((r) => !needed.has(r.id))
  const unknown = (r: RoomRow) => r.reason === 'unknown_link'
  const done = free.find((r) => r.fixed_at && r.handled_at) ?? free.find((r) => r.handled_at)
  if (done) return done
  const size = (r: RoomRow) => groups.get(troubleKey(r))!.length
  const junk = free.filter(unknown).reduce<RoomRow | null>((best, r) => (!best || size(r) > size(best) ? r : best), null)
  if (junk) return junk
  return rows.length > limit * 2 ? oldestFirst.find((r) => unknown(r) && r.id !== ownId) ?? null : null
}

/* ---- Gone quiet ---- */

/** Too few leads to know what is normal: fewer than this in the window and nothing is ever said. */
export const QUIET_MIN_LEADS = 8
export const QUIET_WINDOW_DAYS = 180
const QUIET_MIN_SPAN_DAYS = 28
export const QUIET_MIN_DAYS = 7
/** An old silence is not news: only said within this long of starting. */
const QUIET_NEWS_DAYS = 14

const inWindow = (leadTimes: readonly string[], now: Date) => leadTimes.map((x) => Date.parse(x)).filter((x) => Number.isFinite(x) && now.getTime() - x <= QUIET_WINDOW_DAYS * DAY).sort((a, b) => a - b)
/** Are there enough leads to know what is normal here? */
const enoughLeads = (t: readonly number[]) => t.length >= QUIET_MIN_LEADS && t[t.length - 1] - t[0] >= QUIET_MIN_SPAN_DAYS * DAY
export const canWatchForQuiet = (leadTimes: readonly string[], now: Date): boolean => enoughLeads(inWindow(leadTimes, now))

/**
 * Has a door been quiet for far longer than it ever was before? Twice the longest gap between its leads in the last 180 days,
 * and never under a week. Null = no, or not enough leads to say.
 */
export function goneQuiet(leadTimes: readonly string[], now: Date): { lastLeadAt: string; days: number; longestDays: number; isNews: boolean } | null {
  const t = inWindow(leadTimes, now)
  if (!enoughLeads(t)) return null
  let longest = 0
  for (let i = 1; i < t.length; i++) longest = Math.max(longest, t[i] - t[i - 1])
  const limit = Math.max(QUIET_MIN_DAYS * DAY, longest * 2)
  const quiet = now.getTime() - t[t.length - 1]
  if (quiet < limit) return null
  return { lastLeadAt: new Date(t[t.length - 1]).toISOString(), days: Math.floor(quiet / DAY), longestDays: Math.max(1, Math.ceil(longest / DAY)), isNews: quiet - limit < QUIET_NEWS_DAYS * DAY }
}

/* ---- Words ---- */

export const dayWords = (iso: string, timeZone: string): string => formatDateShortYear(ymdInZone(new Date(iso), timeZone))
export const triesWords = (n: number): string => `${n} ${n === 1 ? 'try' : 'tries'}`

export type DoorState = 'turning_away' | 'quiet' | 'working' | 'never' | 'off'
export type DoorStatus = { state: DoorState; words: string; why?: string; fix?: string; /** Said when we could not notice this door going quiet. */ note?: string }
export const TOO_FEW_TO_WATCH = 'Too few leads so far for us to notice if it goes quiet. We still tell you if leads are turned away.'

/** One line per door: "Working. Last lead Dec 3", "Never used", "Turning leads away since Nov 7 (12 tries)". */
export function doorStatus(source: DoorSource, troubles: readonly Trouble[], quiet: ReturnType<typeof goneQuiet>, timeZone: string, watched = true): DoorStatus {
  const mine = troubles.filter((t) => t.doorId === source.id)
  if (mine.length) {
    const n = mine.reduce((sum, t) => sum + t.rows.length, 0)
    const rule = REASON_RULES[mine[0].reason]
    return { state: 'turning_away', words: `Turning leads away since ${dayWords(mine[0].since, timeZone)} (${triesWords(n)})`, why: rule.why, fix: rule.fix }
  }
  const last = source.last_lead_at ? `Last lead ${dayWords(source.last_lead_at, timeZone)}` : null
  if (!isOn(source)) return { state: 'off', words: last ? `Off. ${last}` : 'Off' }
  if (!last) return { state: 'never', words: 'Never used' }
  if (quiet) return { state: 'quiet', words: `Quiet. ${last}`, why: `The longest wait before was ${quiet.longestDays} ${quiet.longestDays === 1 ? 'day' : 'days'}; now it is ${quiet.days}. It may be a slow time, or the form may be broken.`, fix: 'Fill in the form on your website once to check.' }
  return { state: 'working', words: `Working. ${last}`, ...(watched ? {} : { note: TOO_FEW_TO_WATCH }) }
}

/* ---- The people who were turned away ---- */

export type HeldPerson = { /** The newest try; the server finds the rest of this person's by it. */ id: string; details: HeldDetails; at: string; tries: number; sourceId: string | null; door: string; reason: TurnedAwayReason }

/**
 * One line per person, newest first: someone who tried three times is one person, and says everything they wrote. Posts with no known
 * link come last and never mix with the others: anyone can send those, also under a real person's email.
 */
export function heldPeople(rows: readonly HeldRow[], sources: readonly DoorSource[]): Array<HeldPerson & { rowIds: string[] }> {
  const byKey = new Map<string, HeldRow[]>()
  for (const r of rows) {
    const key = r.details && canBeReached(r.details) ? samePersonKey(r.details) : null
    if (!key || !isTurnedAwayReason(r.reason)) continue
    const mine = `${r.reason === 'unknown_link' ? 'unknown' : 'known'}|${key}`
    byKey.set(mine, [...(byKey.get(mine) ?? []), r])
  }
  const names = new Map(sources.map((s) => [s.id, s.name]))
  const last = (p: HeldPerson) => (p.reason === 'unknown_link' ? 1 : 0)
  return Array.from(byKey.values())
    .map((mine) => {
      const newestFirst = [...mine].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      const [newest] = newestFirst
      const details: HeldDetails = {}
      for (const r of [...newestFirst].reverse()) Object.assign(details, r.details)
      const messages = Array.from(new Set(newestFirst.map((r) => r.details?.message).filter((m): m is string => !!m)))
      if (messages.length) details.message = messages.join('\n\n').slice(0, 4000)
      return { id: newest.id, details, at: newest.created_at, tries: mine.length, sourceId: newest.lead_source_id, door: (newest.lead_source_id && names.get(newest.lead_source_id)) || newest.source_name || newest.sent_from || 'Your website', reason: newest.reason as TurnedAwayReason, rowIds: mine.map((r) => r.id) }
    })
    .sort((a, b) => last(a) - last(b) || Date.parse(b.at) - Date.parse(a.at))
}
