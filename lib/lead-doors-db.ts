/**
 * Website leads that were turned away, on the server: write one down, name an old link, tell the owner once, and hand the person
 * back to the owner. Rules and words: lib/lead-doors.ts. Tables: migration 202612300300 (server only). Before it runs every write
 * here is skipped and `kept: false` comes back, so forms work exactly as they did.
 */
import { createHash } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { orgAppUrl } from '@/lib/company-links'
import { resolveCompanyRecipient } from '@/lib/company-recipient'
import { getCrmEmailFrom } from '@/lib/crm-email-from'
import { takeSharedAttempt } from '@/lib/db-rate-limit'
import { escapeHtml } from '@/lib/html'
import {
  KEEP_TURNED_AWAY_DAYS, NOT_KEPT, REASON_RULES, STILL_HAPPENING_DAYS, canBeReached, canWatchForQuiet, currentTroubles, dayWords, goneQuiet, isOn, triesWords,
  rowToDrop, sameWebsite, sharesContact, triesToBeSeen, type DoorSource, type RoomRow, type HeldDetails, type HeldRow, type Trouble, type TurnedAwayReason, type TurnedAwayRow,
} from '@/lib/lead-doors'
import { LEAD_FORM_HONEYPOT_FIELD } from '@/lib/lead-intake'
import { HAND_ADDED_ID_PREFIX, removeLeftoverTestLeads } from '@/lib/lead-intake-create'
import { mapLimit } from '@/lib/map-limit'
import { requestPageSourceId } from '@/lib/request-page'
import { brandWebsiteHref, getOrgBrand } from '@/lib/org-brand'
import { getMailTransport } from '@/lib/setter-email'
import { isOwnerProfile } from '@/lib/super-admin'
import { chunks } from '@/lib/id-chunks'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export const CONNECT_WEBSITE_LINK = '/admin/campaigns?tab=website'
const DAY = 86_400_000
/** Rows one door may add in a day, and one visitor address through it: past that a flood adds nothing, and the screen says that not everyone was kept. */
export const TURNED_AWAY_PER_DAY = 100
const TURNED_AWAY_PER_VISITOR = 20
/** A post with no known link proves nothing about who sent it, so far fewer are kept: per visitor, per website it names, and in all. */
const UNKNOWN_PER_VISITOR = 10
const UNKNOWN_PER_WEBSITE = 20
const UNKNOWN_PER_DAY = 60
/** Of those, how many websites one visitor address may name for the first time in a day. */
const NEW_WEBSITES_PER_VISITOR = 20
/** Rows one company can hold (90 days), and how many of them may be posts with no known link. Full = room is made (`makeRoom`). */
export const MOST_KEPT = 2000
export const MOST_KEPT_UNKNOWN = 300

const hashLink = (token: string) => createHash('sha256').update(token).digest('hex')

/* ---- Writing one down ---- */

const LIMITS: Record<keyof HeldDetails, number> = { name: 120, phone: 40, email: 200, address: 300, service_requested: 120, message: 2000, campaign: 120, from: 40 }

/** What the person typed, under the names senders use for it. Reads anything, throws never. */
export function heldDetails(body: unknown, mapping?: Record<string, string> | null): HeldDetails {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const pick = (target: string, ...keys: string[]): string => {
    for (const k of [mapping?.[target], ...keys]) {
      const v = k ? b[k] : undefined
      if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) return String(v).trim()
    }
    return ''
  }
  const both = (...parts: string[]) => parts.filter(Boolean).join(' ')
  const found: Record<keyof HeldDetails, string> = {
    name: pick('name', 'name', 'full_name', 'fullName', 'homeowner_name', 'customer_name', 'your-name') || both(pick('first_name', 'first_name', 'firstName', 'firstname', 'fname'), pick('last_name', 'last_name', 'lastName', 'lastname', 'lname')),
    phone: pick('phone', 'phone', 'phone_number', 'phoneNumber', 'telephone', 'tel', 'mobile', 'cell', 'your-phone'),
    email: pick('email', 'email', 'email_address', 'emailAddress', 'e_mail', 'your-email'),
    address: pick('address', 'address', 'address_text', 'full_address', 'fullAddress') || [pick('', 'street', 'street_address', 'streetAddress'), pick('', 'city'), pick('', 'state'), pick('', 'zip', 'zipcode', 'zip_code', 'postal_code', 'postalCode')].filter(Boolean).join(', '),
    service_requested: pick('', 'service_requested', 'serviceRequested', 'service_type', 'serviceType', 'service'),
    message: pick('message', 'message', 'notes', 'comments', 'comment', 'inquiry', 'description', 'your-message'),
    campaign: pick('', 'campaign', 'campaign_name', 'campaignName'),
    from: pick('', 'from'),
  }
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v).map(([k, v]) => [k, v.slice(0, LIMITS[k as keyof HeldDetails])])) as HeldDetails
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Every company id a post names for itself. */
export function companiesNamed(body: unknown): string[] {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  return [b.org_id, b.orgId, b.organization_id].filter((v) => v != null && String(v).trim() !== '').map((v) => String(v).trim().toLowerCase())
}
/** "www.site.com" out of an Origin or Referer; anything odd is dropped. */
export function websiteOf(address: string | null): string | null {
  try {
    const host = new URL(address ?? '').hostname.toLowerCase()
    return /^[a-z0-9.-]{3,100}$/.test(host) ? host : null
  } catch {
    return null
  }
}

/** Leave a mark, once a day, that not everyone could be kept, so the screen can say so. */
async function noteNotKept(admin: SupabaseClient, orgId: string): Promise<void> {
  if (!(await takeSharedAttempt(admin, { key: `leadaway-not-kept:${orgId}`, limit: 1, seconds: 86_400 }, { label: 'not kept' })).ok) return
  const { error } = await orgDb(admin, orgId).from('lead_turned_away').insert({ reason: NOT_KEPT })
  if (error && !isMissingTable(error)) console.error('turned-away lead: not-kept mark not saved', { orgId, message: error.message })
}

/**
 * The list is full: the post that was just written takes the place of one other row. Written first, then one row out, and only by a post
 * whose own place is past the limit, so two at once take out two rows for two and never more. False = no room could be made and the post
 * itself was taken out again (never the first of a trouble: that one stays, over the limit).
 */
async function makeRoom(admin: SupabaseClient, orgId: string, ownId: string, unknown: boolean, mustStay: boolean): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const limit = unknown ? MOST_KEPT_UNKNOWN : MOST_KEPT
  const only = (q: ReturnType<ReturnType<ReturnType<typeof orgDb>['from']>['select']>) => (unknown ? q.eq('reason', 'unknown_link') : q.neq('reason', NOT_KEPT))
  const { count, error } = await only(db.from('lead_turned_away').select('id', { count: 'exact', head: true }))
  if (error) throw new Error(error.message)
  if ((count ?? 0) <= limit) return true
  for (let i = 0; i < 5; i++) {
    const rows = await fetchSupabaseAllPages<RoomRow>((from, to) =>
      only(db.from('lead_turned_away').select('id, lead_source_id, source_name, reason, created_at, sent_from, told_at, fixed_at, handled_at')).order('created_at').order('id').range(from, to))
    const place = rows.findIndex((r) => r.id === ownId) + 1
    if (place <= limit) return true
    const out = rowToDrop(rows, ownId, limit)
    if (!out) {
      if (mustStay) return true
      const { error: ownError } = await db.from('lead_turned_away').delete().eq('id', ownId)
      if (ownError) return true // still there
      await noteNotKept(admin, orgId)
      return false
    }
    const { data, error: outError } = await db.from('lead_turned_away').delete().eq('id', out.id).select('id')
    if (outError) throw new Error(outError.message)
    if (data?.length) {
      if (!out.handled_at) await noteNotKept(admin, orgId)
      return true
    }
    // Another post took that one out a moment ago: look again.
  }
  return true
}

/** The company's own website, as `sent_from` writes one. */
const ownWebsite = async (admin: SupabaseClient, orgId: string) => websiteOf(brandWebsiteHref(await getOrgBrand(admin, orgId)))

/**
 * Fewer rows than the alarm needs to see this door and reason: the post is written whatever today's limits say. Only rows the alarm
 * would count: not marked fixed, from the last 30 days, and since the last lead where a lead getting in ends the trouble.
 */
async function alarmNeedsIt(admin: SupabaseClient, input: { orgId: string; source: { id: string | null; name: string } | null; reason: TurnedAwayReason; sentFrom?: string | null }): Promise<boolean> {
  let q = orgDb(admin, input.orgId).from('lead_turned_away').select('created_at').eq('reason', input.reason).is('fixed_at', null).gt('created_at', new Date(Date.now() - STILL_HAPPENING_DAYS * DAY).toISOString())
  if (input.source?.id) q = q.eq('lead_source_id', input.source.id)
  else {
    q = q.is('lead_source_id', null)
    q = input.source ? q.eq('source_name', input.source.name) : q.is('source_name', null)
  }
  if (input.reason === 'unknown_link') q = input.sentFrom ? q.eq('sent_from', input.sentFrom) : q.is('sent_from', null)
  const need = triesToBeSeen(input.reason)
  const { data, error } = await q.order('created_at', { ascending: false }).limit(need)
  if (error) throw error
  const rows = (data ?? []) as Array<{ created_at: string }>
  if (rows.length < need) return true
  if (!input.source?.id || !REASON_RULES[input.reason].overWhenLeadArrives) return false
  const last = (await arrivals(admin, input.orgId, input.source.id, 25)).times[0]
  return !!last && rows.filter((r) => Date.parse(r.created_at) > Date.parse(last)).length < need
}

/**
 * Write down a post that was turned away. Only one that looks like a person: a filled trap field is a bot, and a post with no phone
 * or email is nobody to call back (counted only as `missing`, when it at least says something). Never throws; `kept` = the owner
 * can still see this person.
 */
export async function recordTurnedAway(
  admin: SupabaseClient,
  input: { orgId: string; source: { id: string | null; name: string } | null; reason: TurnedAwayReason; body: unknown; mapping?: Record<string, string> | null; ip: string; /** The website a post with no known link came from. */ sentFrom?: string | null }
): Promise<{ kept: boolean }> {
  try {
    const b = input.body && typeof input.body === 'object' ? (input.body as Record<string, unknown>) : {}
    const trap = b[LEAD_FORM_HONEYPOT_FIELD]
    if (typeof trap === 'string' && trap.trim()) return { kept: false }
    // No company ever sees another company's customer: a post that names a different company is written down nowhere.
    if (companiesNamed(input.body).some((c) => UUID_RE.test(c) && c !== input.orgId.toLowerCase())) return { kept: false }
    const details = heldDetails(input.body, input.mapping)
    if (!canBeReached(details) && !(input.reason === 'missing' && (details.name || details.message))) return { kept: false }
    const door = input.source?.id ?? input.source?.name ?? 'unknown'
    const visitor = createHash('sha256').update(`${input.orgId}|${input.ip}`).digest('hex').slice(0, 32)
    const unknown = input.reason === 'unknown_link'
    const mustStay = await alarmNeedsIt(admin, input)
    const limits = unknown
      ? mustStay
        ? [{ key: `leadaway-ip:new-site:${visitor}`, limit: NEW_WEBSITES_PER_VISITOR, seconds: 86_400 }]
        : [
            { key: `leadaway-ip:unknown:${visitor}`, limit: UNKNOWN_PER_VISITOR, seconds: 86_400 },
            { key: `leadaway:${input.orgId}:unknown:${input.sentFrom ?? ''}`, limit: UNKNOWN_PER_WEBSITE, seconds: 86_400 },
            // Strangers may not use up the company's own website's share.
            ...(sameWebsite(input.sentFrom, await ownWebsite(admin, input.orgId)) ? [] : [{ key: `leadaway:${input.orgId}:unknown-all`, limit: UNKNOWN_PER_DAY, seconds: 86_400 }]),
          ]
      : [
          { key: `leadaway-ip:${visitor}:${door}:${input.reason}`, limit: TURNED_AWAY_PER_VISITOR, seconds: 86_400 },
          { key: `leadaway:${input.orgId}:${door}:${input.reason}`, limit: TURNED_AWAY_PER_DAY, seconds: 86_400 },
        ]
    for (const t of limits) {
      if ((await takeSharedAttempt(admin, t, { label: 'turned-away limit' })).ok || (mustStay && !unknown)) continue
      await noteNotKept(admin, input.orgId)
      return { kept: false }
    }
    const { data: written, error } = await orgDb(admin, input.orgId).from('lead_turned_away').insert({
      lead_source_id: input.source?.id ?? null,
      source_name: input.source?.name ?? null,
      reason: input.reason,
      details,
      ...(unknown && input.sentFrom ? { sent_from: input.sentFrom } : {}),
    }).select('id').single()
    if (!error) {
      try {
        return { kept: await makeRoom(admin, input.orgId, written.id as string, unknown, mustStay) }
      } catch (e) {
        // The person is written down; only the tidying failed, and the next post tries again.
        console.error('turned-away list: no room made', { orgId: input.orgId, message: e instanceof Error ? e.message : 'unknown' })
        return { kept: true }
      }
    }
    // Never log what the person typed.
    if (!isMissingTable(error)) console.error('turned-away lead not kept', { orgId: input.orgId, reason: input.reason, code: error.code, message: error.message })
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) console.error('turned-away lead not kept', { orgId: input.orgId, reason: input.reason, message: (e as { message?: string } | null)?.message ?? 'unknown' })
  }
  return { kept: false }
}

/**
 * A post was refused because its id is already on a saved lead. Is that lead somebody else? Then the website gives everyone the same
 * id, and this person would be lost. A phone or email in common, nothing to compare, or a lead we could not read = a sender trying again.
 * Compared with what the lead was first sent with too, because the office may have corrected its phone since.
 */
export async function idBelongsToSomeoneElse(admin: SupabaseClient, input: { orgId: string; externalId: string; body: unknown; mapping?: Record<string, string> | null }): Promise<boolean> {
  const mine = heldDetails(input.body, input.mapping)
  if (!mine.phone && !mine.email) return false
  const { data, error } = await orgDb(admin, input.orgId).from('leads').select('phone, email, raw_payload').eq('external_lead_id', input.externalId).maybeSingle()
  if (error || !data) return false
  const saved = data as { phone: string | null; email: string | null; raw_payload: unknown }
  return ![{ phone: saved.phone ?? undefined, email: saved.email ?? undefined }, heldDetails(saved.raw_payload, input.mapping)].some((d) => sharesContact(mine, d))
}

/** Remember a link that stops working (replaced, or its source deleted), as a one-way hash. Best effort: never stops the change. */
export async function rememberOldLink(admin: SupabaseClient, orgId: string, source: { id: string; name: string; webhook_token: string | null }): Promise<void> {
  if (!source.webhook_token) return
  const { error } = await orgDb(admin, orgId).from('lead_source_old_links').insert({ token_hash: hashLink(source.webhook_token), lead_source_id: source.id, source_name: source.name })
  if (error && error.code !== '23505' && !isMissingTable(error)) console.error('old lead link not remembered', { orgId, code: error.code, message: error.message })
}

/** Whose old link is this? Null for one nobody here ever had. Throws when it can't be read: "not found" must never be a guess. */
export async function findOldLink(admin: SupabaseClient, token: string): Promise<{ orgId: string; source: { id: string | null; name: string } } | null> {
  // org-scope-ok: the hash of a secret link names its own company (same as lead_sources.webhook_token)
  const { data, error } = await admin.from('lead_source_old_links').select('org_id, lead_source_id, source_name').eq('token_hash', hashLink(token)).maybeSingle()
  const row = data as { org_id: string; lead_source_id: string | null; source_name: string } | null
  if (error) throw new Error(error.message)
  return !row ? null : { orgId: row.org_id, source: { id: row.lead_source_id, name: row.source_name } }
}

/* ---- Reading ---- */

export type Doors = {
  sources: DoorSource[]
  rows: TurnedAwayRow[]
  troubles: Trouble[]
  quiet: Map<string, NonNullable<ReturnType<typeof goneQuiet>>>
  /** Doors with enough leads to notice a silence. */
  watched: Set<string>
  /** False before the migration: nothing is counted or kept yet. */
  counting: boolean
}

/** The newest leads that came in through a door by themselves; `read` = rows read, `all` = how many there are, hand-added ones in both. */
async function arrivals(admin: SupabaseClient, orgId: string, sourceId: string, limit: number): Promise<{ times: string[]; read: number; all: number }> {
  const { data, count, error } = await orgDb(admin, orgId).from('leads').select('created_at, external_lead_id', { count: 'exact' }).eq('lead_source_id', sourceId).eq('channel', 'inbound').order('created_at', { ascending: false }).limit(limit)
  if (error) throw error
  const rows = (data ?? []) as Array<{ created_at: string; external_lead_id: string | null }>
  const times = rows.filter((l) => !String(l.external_lead_id ?? '').startsWith(HAND_ADDED_ID_PREFIX)).map((l) => l.created_at)
  return { times, read: rows.length, all: count ?? rows.length }
}

/**
 * When leads came in through a door, newest first, and how many in all: THE one answer to "last lead" and "how many", for the Connect
 * your website tab and the Lead Sources tab. Read from the leads (the stored counters miss the website estimate and are not
 * proof). Left out: a lead typed in by hand, and a turned-away person added by hand, neither of which shows the door works.
 */
export async function doorLeads(admin: SupabaseClient, orgId: string, sourceId: string): Promise<{ times: string[]; count: number }> {
  const { times, read, all } = await arrivals(admin, orgId, sourceId, 1000)
  if (all <= read) return { times, count: times.length }
  // More than one answer holds: count the hand-added ones apart.
  const { count: byHand, error: countError } = await orgDb(admin, orgId).from('leads').select('id', { count: 'exact', head: true }).eq('lead_source_id', sourceId).eq('channel', 'inbound').like('external_lead_id', `${HAND_ADDED_ID_PREFIX}%`)
  if (countError) throw countError
  return { times, count: all - (byHand ?? 0) }
}

/** Every way leads come in and how each is doing. Throws on a failed read: never "all fine" by accident. Reads nobody's details. */
export async function loadDoors(admin: SupabaseClient, orgId: string, settings: unknown, now: Date): Promise<Doors> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('lead_sources').select('id, name, is_active, webhook_enabled').order('name')
  if (error) throw error
  const pageId = requestPageSourceId(settings)
  const found = (data ?? []) as Array<Omit<DoorSource, 'last_lead_at' | 'request_page'>>
  const times = new Map(await mapLimit(found, 4, async (s) => [s.id, (await doorLeads(admin, orgId, s.id)).times] as const))
  const sources: DoorSource[] = found.map((s) => ({ ...s, last_lead_at: times.get(s.id)?.[0] ?? null, ...(s.id === pageId ? { request_page: true } : {}) }))

  let rows: TurnedAwayRow[] = []
  let counting = true
  try {
    rows = await fetchSupabaseAllPages<TurnedAwayRow>((from, to) =>
      db.from('lead_turned_away').select('id, lead_source_id, source_name, reason, created_at, sent_from, told_at, fixed_at').order('created_at', { ascending: false }).order('id').range(from, to))
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
    counting = false
  }
  const ownSite = rows.some((r) => r.reason === 'unknown_link') ? await ownWebsite(admin, orgId) : null
  const troubles = currentTroubles(rows, sources, now, ownSite)

  const quiet: Doors['quiet'] = new Map()
  const watched: Doors['watched'] = new Set()
  for (const s of sources.filter(isOn)) {
    const mine = times.get(s.id) ?? []
    if (canWatchForQuiet(mine, now)) watched.add(s.id)
    const q = troubles.some((t) => t.doorId === s.id) ? null : goneQuiet(mine, now)
    if (q) quiet.set(s.id, q)
  }
  return { sources, rows, troubles, quiet, watched, counting }
}

/** The people nobody has handled yet, with what they typed: for the owner's screen only, never the hourly job. */
export async function loadHeldRows(admin: SupabaseClient, orgId: string): Promise<HeldRow[]> {
  const db = orgDb(admin, orgId)
  try {
    return await fetchSupabaseAllPages<HeldRow>((from, to) =>
      db.from('lead_turned_away').select('id, lead_source_id, source_name, reason, created_at, sent_from, details').not('details', 'is', null).order('created_at', { ascending: false }).order('id').range(from, to))
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
    return []
  }
}

/* ---- Telling the owner (hourly cron) ---- */

const NOTICE_TYPE = 'lead_door_alert'

/** The 90-day limit, for every company at once: also one nobody can sign in to any more, which the per-company job skips. */
export async function deleteOldTurnedAway(admin: SupabaseClient, now: Date): Promise<void> {
  // org-scope-ok: a time limit that holds for every company; it deletes by age and reads nothing
  const { error } = await admin.from('lead_turned_away').delete().lt('created_at', new Date(now.getTime() - KEEP_TURNED_AWAY_DAYS * DAY).toISOString())
  if (error && !isMissingTable(error)) throw new Error(error.message)
}

/** The company's owners, else its longest-standing admin. */
async function whoToTell(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; email: string | null }>> {
  const { data, error } = await orgDb(admin, orgId).from('users').select('id, email, role, is_super_admin, active').eq('active', true)
  if (error) throw error
  const owners = ((data ?? []) as Array<{ id: string; email: string | null; role: string | null; is_super_admin: boolean | null; active: boolean | null }>).filter((p) => isOwnerProfile(p))
  if (owners.length) return owners.map((p) => ({ id: p.id, email: p.email?.includes('@') ? p.email.trim() : null }))
  const one = await resolveCompanyRecipient(admin, orgId, [], 'lead_door_alert')
  return one ? [one] : []
}

/** Hourly, one company: one message for everything new: leads being turned away (again after a week if it goes on), and doors gone quiet. */
export async function runLeadDoorWatch(admin: SupabaseClient, org: { id: string; settings: unknown; timezone: string }, now: Date): Promise<{ orgId: string; told: number }> {
  const db = orgDb(admin, org.id)
  const nothing = { orgId: org.id, told: 0 }
  await removeLeftoverTestLeads(admin, org.id)

  const doors = await loadDoors(admin, org.id, org.settings, now)
  const telling = doors.troubles.filter((t) => t.tell)
  const silent = doors.sources.flatMap((s) => { const q = doors.quiet.get(s.id); return q?.isNews ? [{ s, q }] : [] })
  if (!telling.length && !silent.length) return nothing
  const people = await whoToTell(admin, org.id)
  if (!people.length) return nothing
  // Of two runs in the same hour only one tells.
  if (!(await takeSharedAttempt(admin, { key: `lead-door-watch:${org.id}:${Math.floor(now.getTime() / 3_600_000)}`, limit: 1, seconds: 3600 }, { label: 'lead door watch' })).ok) return nothing

  /** The bell itself remembers what it said (`data`), so a run cut off after it never says it again. */
  const saidAlready = async (mark: Record<string, string>) => {
    const { data, error } = await db.from('notifications').select('id').in('recipient_user_id', people.map((p) => p.id)).eq('type', NOTICE_TYPE).contains('data', mark).limit(1)
    if (error) throw new Error(error.message)
    return !!data?.length
  }
  const marks: Record<string, string> = {}
  const lines: string[] = []
  let first = 0
  for (const t of telling) {
    const mark = { [`away_${t.rows.find((r) => !r.told_at)!.id}`]: t.reason }
    if (await saidAlready(mark)) continue
    Object.assign(marks, mark)
    if (t.tell === 'first') first += 1
    const rule = REASON_RULES[t.reason]
    lines.push(`${t.name}: ${t.tell === 'reminder' ? 'still ' : ''}turning leads away since ${dayWords(t.since, org.timezone)} (${triesWords(t.rows.length)}). ${rule.why} ${rule.fix}`)
  }
  const away = lines.length
  for (const { s, q } of silent) {
    const mark = { [`quiet_${s.id}`]: q.lastLeadAt }
    if (await saidAlready(mark)) continue
    Object.assign(marks, mark)
    lines.push(`${s.name}: no leads for ${q.days} days. The longest wait before was ${q.longestDays}. It may be a slow time, or the form may be broken.`)
  }

  const title = first ? 'Your website leads are being turned away' : away ? 'Reminder: your website leads are still being turned away' : 'A lead source has gone quiet'
  if (lines.length) {
    const { error } = await db.from('notifications').insert(people.map((p) => ({ recipient_user_id: p.id, type: NOTICE_TYPE, title, body: lines.join(' ').slice(0, 500), link_url: CONNECT_WEBSITE_LINK, data: marks })))
    // No bell, no email, no mark: the next hour tries again.
    if (error) throw new Error(`lead door alert not saved: ${error.message}`)
  }
  // Told only now that the bell is there.
  for (const part of chunks(telling.flatMap((t) => t.rows.filter((r) => !r.told_at).map((r) => r.id)), 200)) {
    const { error } = await db.from('lead_turned_away').update({ told_at: now.toISOString() }).in('id', part)
    if (error) throw new Error(error.message)
  }
  if (!lines.length) return nothing

  for (const p of people) {
    if (!p.email) continue
    try {
      const url = `${await orgAppUrl(org.id)}${CONNECT_WEBSITE_LINK}`
      await getMailTransport(org.id).sendMail({
        from: await getCrmEmailFrom(org.id),
        to: p.email,
        subject: title,
        text: `${lines.join('\n\n')}\n\nSee it and fix it: ${url}`,
        html: `<div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 20px; color: #111827;"><h2 style="margin: 0 0 12px;">${escapeHtml(title)}</h2>${lines.map((l) => `<p style="margin: 0 0 12px; line-height: 1.5;">${escapeHtml(l)}</p>`).join('')}<p style="margin: 0;"><a href="${escapeHtml(url)}" style="color: #4f46e5;">See it and fix it</a></p></div>`,
      })
    } catch (e) {
      console.error('lead door email failed', { orgId: org.id, message: e instanceof Error ? e.message : 'unknown' })
    }
  }
  return { orgId: org.id, told: lines.length }
}
