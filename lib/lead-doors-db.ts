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
  KEEP_TURNED_AWAY_DAYS, QUIET_MIN_DAYS, QUIET_WINDOW_DAYS, REASON_RULES, canBeReached, currentTroubles, dayWords, goneQuiet, triesWords,
  type DoorSource, type HeldDetails, type Trouble, type TurnedAwayReason, type TurnedAwayRow,
} from '@/lib/lead-doors'
import { LEAD_FORM_HONEYPOT_FIELD } from '@/lib/lead-intake'
import { removeLeftoverTestLeads } from '@/lib/lead-intake-create'
import { requestPageSourceId } from '@/lib/request-page'
import { getMailTransport } from '@/lib/setter-email'
import { isOwnerProfile } from '@/lib/super-admin'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export const CONNECT_WEBSITE_LINK = '/admin/campaigns?tab=website'
const DAY = 86_400_000
/** Rows one door may add in a day, and one visitor address: past that a flood adds nothing (the screen then says "or more"). */
export const TURNED_AWAY_PER_DAY = 100
const TURNED_AWAY_PER_VISITOR = 20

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

/**
 * Write down a post that was turned away. Only one that looks like a person: a filled trap field is a bot, and a post with no phone
 * or email is nobody to call back (counted only as `missing`, when it at least says something). Never throws; `kept` = the owner
 * can still see this person.
 */
export async function recordTurnedAway(
  admin: SupabaseClient,
  input: { orgId: string; source: { id: string | null; name: string } | null; reason: TurnedAwayReason; body: unknown; mapping?: Record<string, string> | null; ip: string }
): Promise<{ kept: boolean }> {
  try {
    const b = input.body && typeof input.body === 'object' ? (input.body as Record<string, unknown>) : {}
    const trap = b[LEAD_FORM_HONEYPOT_FIELD]
    if (typeof trap === 'string' && trap.trim()) return { kept: false }
    const details = heldDetails(input.body, input.mapping)
    if (!canBeReached(details) && !(input.reason === 'missing' && (details.name || details.message))) return { kept: false }
    const door = input.source?.id ?? input.source?.name ?? 'unknown'
    const visitor = createHash('sha256').update(`${input.orgId}|${input.ip}`).digest('hex').slice(0, 32)
    for (const t of [
      { key: `leadaway-ip:${visitor}`, limit: TURNED_AWAY_PER_VISITOR, seconds: 86_400 },
      { key: `leadaway:${input.orgId}:${door}:${input.reason}`, limit: TURNED_AWAY_PER_DAY, seconds: 86_400 },
    ]) if (!(await takeSharedAttempt(admin, t, { label: 'turned-away limit' })).ok) return { kept: false }
    const { error } = await orgDb(admin, input.orgId).from('lead_turned_away').insert({
      lead_source_id: input.source?.id ?? null,
      source_name: input.source?.name ?? null,
      reason: input.reason,
      details,
    })
    if (!error) return { kept: true }
    // Never log what the person typed.
    if (!isMissingTable(error)) console.error('turned-away lead not kept', { orgId: input.orgId, reason: input.reason, code: error.code, message: error.message })
  } catch (e) {
    console.error('turned-away lead not kept', { orgId: input.orgId, reason: input.reason, message: e instanceof Error ? e.message : 'unknown' })
  }
  return { kept: false }
}

/** Remember a link that stops working (replaced, or its source deleted), as a one-way hash. Best effort: never stops the change. */
export async function rememberOldLink(admin: SupabaseClient, orgId: string, source: { id: string; name: string; webhook_token: string | null }): Promise<void> {
  if (!source.webhook_token) return
  const { error } = await orgDb(admin, orgId).from('lead_source_old_links').insert({ token_hash: hashLink(source.webhook_token), lead_source_id: source.id, source_name: source.name })
  if (error && error.code !== '23505' && !isMissingTable(error)) console.error('old lead link not remembered', { orgId, code: error.code, message: error.message })
}

/** Whose old link is this? Null for one nobody here ever had. */
export async function findOldLink(admin: SupabaseClient, token: string): Promise<{ orgId: string; source: { id: string | null; name: string } } | null> {
  // org-scope-ok: the hash of a secret link names its own company (same as lead_sources.webhook_token)
  const { data, error } = await admin.from('lead_source_old_links').select('org_id, lead_source_id, source_name').eq('token_hash', hashLink(token)).maybeSingle()
  const row = data as { org_id: string; lead_source_id: string | null; source_name: string } | null
  return error || !row ? null : { orgId: row.org_id, source: { id: row.lead_source_id, name: row.source_name } }
}

/* ---- Reading ---- */

export type Doors = {
  sources: DoorSource[]
  rows: TurnedAwayRow[]
  troubles: Trouble[]
  quiet: Map<string, NonNullable<ReturnType<typeof goneQuiet>>>
  /** False before the migration: nothing is counted or kept yet. */
  counting: boolean
}

/** Every way leads come in and how each is doing. Throws on a failed read: never "all fine" by accident. */
export async function loadDoors(admin: SupabaseClient, orgId: string, settings: unknown, now: Date): Promise<Doors> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('lead_sources').select('id, name, is_active, webhook_enabled, last_lead_at').order('name')
  if (error) throw error
  const pageId = requestPageSourceId(settings)
  const sources = ((data ?? []) as DoorSource[]).map((s) => (s.id === pageId ? { ...s, request_page: true } : s))

  let rows: TurnedAwayRow[] = []
  let counting = true
  try {
    rows = await fetchSupabaseAllPages<TurnedAwayRow>((from, to) =>
      db.from('lead_turned_away').select('id, lead_source_id, source_name, reason, details, created_at, told_at, cleared_at').order('created_at', { ascending: false }).order('id').range(from, to))
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
    counting = false
  }
  const troubles = currentTroubles(rows, sources, now)

  // Only a door that is on, not already in trouble, and silent for a week can be "quiet": usually none, so usually no read.
  const quiet: Doors['quiet'] = new Map()
  const silent = sources.filter((s) => s.is_active && s.last_lead_at && now.getTime() - Date.parse(s.last_lead_at) >= QUIET_MIN_DAYS * DAY && now.getTime() - Date.parse(s.last_lead_at) <= QUIET_WINDOW_DAYS * DAY && !troubles.some((t) => t.doorId === s.id))
  for (const s of silent) {
    const { data: leads, error: leadsError } = await db.from('leads').select('created_at').eq('lead_source_id', s.id).gte('created_at', new Date(now.getTime() - QUIET_WINDOW_DAYS * DAY).toISOString()).order('created_at', { ascending: false }).limit(1000)
    if (leadsError) throw leadsError
    const q = goneQuiet(((leads ?? []) as Array<{ created_at: string }>).map((l) => l.created_at), now)
    if (q) quiet.set(s.id, q)
  }
  return { sources, rows, troubles, quiet, counting }
}

/* ---- Telling the owner (hourly cron) ---- */

const NOTICE_TYPE = 'lead_door_alert'

/** The company's owners, else its longest-standing admin. */
async function whoToTell(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; email: string | null }>> {
  const { data, error } = await orgDb(admin, orgId).from('users').select('id, email, role, is_super_admin, active').eq('active', true)
  if (error) throw error
  const owners = ((data ?? []) as Array<{ id: string; email: string | null; role: string | null; is_super_admin: boolean | null; active: boolean | null }>).filter((p) => isOwnerProfile(p))
  if (owners.length) return owners.map((p) => ({ id: p.id, email: p.email?.includes('@') ? p.email.trim() : null }))
  const one = await resolveCompanyRecipient(admin, orgId, [], 'lead_door_alert')
  return one ? [one] : []
}

/** Hourly, one company: remove what is too old, then one message for everything new: leads being turned away, and doors gone quiet. */
export async function runLeadDoorWatch(admin: SupabaseClient, org: { id: string; settings: unknown; timezone: string }, now: Date): Promise<{ orgId: string; told: number }> {
  const db = orgDb(admin, org.id)
  await removeLeftoverTestLeads(admin, org.id)
  const { error: oldError } = await db.from('lead_turned_away').delete().lt('created_at', new Date(now.getTime() - KEEP_TURNED_AWAY_DAYS * DAY).toISOString())
  if (oldError && !isMissingTable(oldError)) throw oldError

  const doors = await loadDoors(admin, org.id, org.settings, now)
  const people = await whoToTell(admin, org.id)
  if (!people.length) return { orgId: org.id, told: 0 }

  const lines: string[] = []
  const claimed: string[] = []
  for (const t of doors.troubles.filter((x) => x.tell)) {
    // The mark is the claim: of two runs at once only one gets rows back, so the owner hears once.
    const { data, error } = await db.from('lead_turned_away').update({ told_at: now.toISOString() }).in('id', t.rows.slice(0, 200).map((r) => r.id)).is('told_at', null).select('id')
    if (error) throw error
    if (!data?.length) continue
    claimed.push(...(data as Array<{ id: string }>).map((r) => r.id))
    lines.push(`${t.name}: turning leads away since ${dayWords(t.since, org.timezone)} (${triesWords(t.rows.length)}). ${REASON_RULES[t.reason].why} ${REASON_RULES[t.reason].fix}`)
  }
  const quietMarks: Record<string, string> = {}
  for (const s of doors.sources) {
    const q = doors.quiet.get(s.id)
    if (!q?.isNews) continue
    // Told once per silence: the bell itself remembers which door and since which lead.
    const mark = { [`quiet_${s.id}`]: q.lastLeadAt }
    const { data, error } = await db.from('notifications').select('id').eq('type', NOTICE_TYPE).contains('data', mark).limit(1)
    if (error) throw error
    if (data?.length) continue
    Object.assign(quietMarks, mark)
    lines.push(`${s.name}: no leads for ${q.days} days. The longest wait before was ${q.longestDays}. It may be a slow time, or the form may be broken.`)
  }
  if (!lines.length) return { orgId: org.id, told: 0 }

  const title = claimed.length ? 'Your website leads are being turned away' : 'A lead source has gone quiet'
  const { error: bellError } = await db.from('notifications').insert(people.map((p) => ({ recipient_user_id: p.id, type: NOTICE_TYPE, title, body: lines.join(' ').slice(0, 500), link_url: CONNECT_WEBSITE_LINK, data: quietMarks })))
  if (bellError) console.error('lead door bell failed', { orgId: org.id, message: bellError.message })
  // The bell is what remembers a quiet door: without it an email would go out every hour.
  if (bellError && !claimed.length) throw new Error('lead door alert not saved')
  let emailed = false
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
      emailed = true
    } catch (e) {
      console.error('lead door email failed', { orgId: org.id, message: e instanceof Error ? e.message : 'unknown' })
    }
  }
  if (bellError && !emailed) {
    // Nobody heard: take the mark back so the next hour tries again.
    await db.from('lead_turned_away').update({ told_at: null }).in('id', claimed)
    throw new Error('lead door alert reached nobody')
  }
  return { orgId: org.id, told: lines.length }
}
