/**
 * "Connect your website" on the server: what the screen shows, and the few things an admin or owner does there. Each action is one
 * function; the route (app/api/lead-sources/connect) checks who is asking.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgAppUrl } from '@/lib/company-links'
import type { CompanyRecipient } from '@/lib/company-recipient'
import { readCustomerButton } from '@/lib/company-look'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { takeSharedAttempt } from '@/lib/db-rate-limit'
import { REASON_RULES, dayWords, doorStatus, heldPeople, lastNotKept, triesWords, type DoorStatus, type HeldDetails } from '@/lib/lead-doors'
import { loadDoors, loadHeldRows } from '@/lib/lead-doors-db'
import { chunks } from '@/lib/id-chunks'
import { parseServiceOptions, readServiceOptions } from '@/lib/lead-intake'
import { HAND_ADDED_ID_PREFIX, LeadSavedError, createInboundLead, runLeadTest, type LeadSourceConfig, type LeadTest } from '@/lib/lead-intake-create'
import { REQUEST_LINKS, REQUEST_PAGE_DAILY_CAP, cleanFrom, fromLabel, requestPageSourceId, websiteButtonHtml } from '@/lib/request-page'
import { requestPageUrl } from '@/lib/request-page-server'
import { orgDb } from '@/lib/supabase/org-db'

export type ConnectWebsite = {
  page: {
    /** Null = the company has no web address of its own yet, so there is no page to turn on. */
    url: string | null
    on: boolean
    links: Array<{ from: string; label: string; url: string; requests: number }>
    buttonHtml: string
    services: string[]
    dailyCap: number
    status: DoorStatus | null
    sourceId: string | null
  }
  doors: Array<{ id: string; name: string; status: DoorStatus; canTest: boolean }>
  /** Trouble that belongs to no lead source we still have. */
  others: Array<{ name: string; words: string; why: string; fix: string }>
  /** Something is being turned away now: "It's fixed" clears it. */
  hasTrouble: boolean
  people: Array<{ id: string; details: HeldDetails; day: string; tries: number; door: string; why: string }>
  /** People on the pages after this one. */
  morePeople: number
  /** Set when so many came that not everyone could be kept: what the list shows is not everyone. */
  notEveryone: string | null
  /** When this was read: "It's fixed" covers what the person saw, never something that came in since. */
  asOf: string
  /** False until the database update has run: nothing is counted or kept yet. */
  counting: boolean
}

export const PEOPLE_SHOWN = 50

async function orgSettings(admin: SupabaseClient, orgId: string): Promise<unknown> {
  const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (error) throw error
  return (data as { settings?: unknown } | null)?.settings
}

async function sourceRow(admin: SupabaseClient, orgId: string, id: string): Promise<LeadSourceConfig | null> {
  const { data, error } = await orgDb(admin, orgId).from('lead_sources').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return (data as LeadSourceConfig | null) ?? null
}

export async function loadConnectWebsite(admin: SupabaseClient, orgId: string, opts: { people?: number } = {}, now = new Date()): Promise<ConnectWebsite> {
  const settings = await orgSettings(admin, orgId)
  const [doors, held, zone, url] = await Promise.all([loadDoors(admin, orgId, settings, now), loadHeldRows(admin, orgId), loadOrgTimeZone(admin, orgId), requestPageUrl(orgId)])
  const status = (id: string) => {
    const s = doors.sources.find((x) => x.id === id)
    return s ? doorStatus(s, doors.troubles, doors.quiet.get(id) ?? null, zone, doors.watched.has(id)) : null
  }
  const pageId = requestPageSourceId(settings)
  const pageRow = pageId ? await sourceRow(admin, orgId, pageId) : null

  const counts = new Map<string, number>()
  if (pageRow) {
    const { data, error } = await orgDb(admin, orgId).from('leads').select('utm_source').eq('lead_source_id', pageRow.id).order('created_at', { ascending: false }).limit(1000)
    if (error) throw error
    for (const r of (data ?? []) as Array<{ utm_source: string | null }>) {
      const from = cleanFrom(r.utm_source)
      if (from) counts.set(from, (counts.get(from) ?? 0) + 1)
    }
  }
  const known = REQUEST_LINKS.map((l) => l.from as string)
  const own = Array.from(counts.keys()).filter((f) => !known.includes(f)).slice(0, 12)
  const people = heldPeople(held, doors.sources)
  const notKept = lastNotKept(doors.rows, now)
  const shown = Math.max(PEOPLE_SHOWN, opts.people ?? 0)
  return {
    page: {
      url,
      on: pageRow?.is_active === true,
      links: url ? [...known, ...own].map((from) => ({ from, label: fromLabel(from), url: `${url}?from=${from}`, requests: counts.get(from) ?? 0 })) : [],
      buttonHtml: url ? websiteButtonHtml(`${url}?from=website`, readCustomerButton(settings)) : '',
      services: readServiceOptions(pageRow?.service_options),
      dailyCap: pageRow?.form_daily_cap ?? REQUEST_PAGE_DAILY_CAP,
      status: pageRow ? status(pageRow.id) : null,
      sourceId: pageRow?.id ?? null,
    },
    doors: doors.sources.filter((s) => s.id !== pageId).map((s) => ({ id: s.id, name: s.name, status: status(s.id)!, canTest: s.is_active && s.webhook_enabled })),
    others: doors.troubles.filter((t) => !t.doorId).map((t) => ({ name: t.name, words: `Turning leads away since ${dayWords(t.since, zone)} (${triesWords(t.rows.length)})`, why: REASON_RULES[t.reason].why, fix: REASON_RULES[t.reason].fix })),
    hasTrouble: doors.troubles.length > 0,
    people: people.slice(0, shown).map((p) => ({ id: p.id, details: p.details, day: dayWords(p.at, zone), tries: p.tries, door: p.door, why: REASON_RULES[p.reason].why })),
    morePeople: Math.max(0, people.length - shown),
    notEveryone: notKept ? `So many requests were turned away around ${dayWords(notKept, zone)} that we could not keep every person’s details. This list is not everyone. It is usually spam, but check that your website form works.` : null,
    asOf: now.toISOString(),
    counting: doors.counting,
  }
}

type Done<T = object> = ({ ok: true } & T) | { ok: false; status: number; error: string }
const no = (status: number, error: string) => ({ ok: false as const, status, error })

/** The services people can pick on the request page, and the most requests a day. */
export async function saveRequestPageChoices(admin: SupabaseClient, orgId: string, input: { services?: unknown; dailyCap?: unknown }): Promise<Done> {
  const patch: Record<string, unknown> = {}
  if (input.services !== undefined) {
    const parsed = parseServiceOptions(input.services)
    if ('error' in parsed) return no(400, parsed.error)
    patch.service_options = parsed.options.length ? parsed.options : null
  }
  if (input.dailyCap !== undefined) {
    const cap = Number(input.dailyCap)
    if (!Number.isInteger(cap) || cap < 1 || cap > 1000) return no(400, 'The most requests a day must be a whole number from 1 to 1000')
    patch.form_daily_cap = cap
  }
  if (!Object.keys(patch).length) return no(400, 'Nothing to save')
  const id = requestPageSourceId(await orgSettings(admin, orgId))
  if (!id) return no(409, 'Turn on your request page first')
  const { data, error } = await orgDb(admin, orgId).from('lead_sources').update(patch).eq('id', id).select('id')
  if (error) return no(500, 'Could not save. Please try again.')
  return data?.length ? { ok: true } : no(409, 'Turn on your request page first')
}

/** Does this address open from outside? */
async function opens(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(6000) })).status === 200
  } catch {
    return false
  }
}

/**
 * "Send a test": opens the door's real address from outside, then runs the one intake with a test request that names no source, takes
 * nobody's turn and is deleted at once (lib/lead-intake-create.ts runLeadTest). It cannot check the form on the company's own website.
 */
export async function testDoor(admin: SupabaseClient, orgId: string, sourceId: string, tester: CompanyRecipient): Promise<Done<{ test: LeadTest & { addressOpens: boolean } }>> {
  const settings = await orgSettings(admin, orgId)
  const source = await sourceRow(admin, orgId, sourceId)
  if (!source) return no(404, 'That lead source is gone. Reload the page.')
  const isPage = requestPageSourceId(settings) === source.id
  if (!source.is_active || (!isPage && !source.webhook_enabled)) return no(409, 'This is off. Turn it on, then test it.')
  if (!(await takeSharedAttempt(admin, { key: `lead-test:${orgId}`, limit: 10, seconds: 600 }, { label: 'lead test' })).ok) return no(429, 'That is a lot of tests. Try again in a few minutes.')
  const address = isPage ? await requestPageUrl(orgId) : await orgAppUrl(orgId).then((base) => `${base}/api/webhooks/leads`, () => null)
  const addressOpens = address ? await opens(address) : false
  return { ok: true, test: { ...(await runLeadTest(admin, { orgId, routingSettings: settings, leadSource: source }, tester)), addressOpens } }
}

/** Everything still kept about the person in this row, however many times they tried. */
async function personOf(admin: SupabaseClient, orgId: string, rowId: string) {
  const [held, { data, error }] = await Promise.all([loadHeldRows(admin, orgId), orgDb(admin, orgId).from('lead_sources').select('id, name')])
  if (error) throw error
  return heldPeople(held, (data ?? []) as Parameters<typeof heldPeople>[1]).find((p) => p.rowIds.includes(rowId)) ?? null
}
/** The person is dealt with: what they typed is deleted. The door they came to is not: it goes on being reported until it works. */
async function forget(admin: SupabaseClient, orgId: string, rowIds: string[], byUserId: string) {
  for (const part of chunks(rowIds, 200)) {
    const { error } = await orgDb(admin, orgId).from('lead_turned_away').update({ details: null, handled_at: new Date().toISOString(), handled_by: byUserId }).in('id', part)
    if (error) return error as { message: string }
  }
  return null
}

/** Someone who was turned away becomes a lead, through the one intake. Safe to tap twice: the lead is found by the row it came from. */
export async function addTurnedAwayPerson(admin: SupabaseClient, orgId: string, rowId: string, byUserId: string): Promise<Done<{ leadId: string }>> {
  const person = await personOf(admin, orgId, rowId)
  if (!person) return no(404, 'This person was already added or removed.')
  const externalLeadId = `${HAND_ADDED_ID_PREFIX}${person.id}`
  const find = async () => {
    const { data, error } = await orgDb(admin, orgId).from('leads').select('id').eq('external_lead_id', externalLeadId).limit(1)
    if (error) throw error
    return (data?.[0]?.id as string | undefined) ?? null
  }
  let leadId = await find()
  if (!leadId) {
    if (!(await takeSharedAttempt(admin, { key: `turned-away-add:${person.id}`, limit: 1, seconds: 15 }, { label: 'add turned-away person' })).ok) return no(409, 'This person is being added. Reload in a moment.')
    const { from, ...body } = person.details
    try {
      const made = await createInboundLead(
        admin,
        { orgId, routingSettings: await orgSettings(admin, orgId), leadSource: person.sourceId ? await sourceRow(admin, orgId, person.sourceId) : null, body: { ...body, source: person.door, ...(from ? { custom_fields: { 'Came from': fromLabel(from) } } : {}) } },
        { externalLeadId, utmSource: cleanFrom(from), addedByHand: true }
      )
      leadId = made.ok ? made.leadId : made.alreadyHere ? await find() : null
    } catch (e) {
      if (!(e instanceof LeadSavedError)) throw e
      leadId = e.leadId
    }
    if (!leadId) return no(500, 'Could not add this person. Please try again.')
  }
  const error = await forget(admin, orgId, person.rowIds, byUserId)
  if (error) console.error('turned-away person not cleared', { orgId, message: error.message })
  return { ok: true, leadId }
}

export async function removeTurnedAwayPerson(admin: SupabaseClient, orgId: string, rowId: string, byUserId: string): Promise<Done> {
  const person = await personOf(admin, orgId, rowId)
  if (!person) return { ok: true } // already gone
  return (await forget(admin, orgId, person.rowIds, byUserId)) ? no(500, 'Could not remove this person. Please try again.') : { ok: true }
}

/** "It's fixed": stop saying leads are being turned away, for what was on the screen. The people stay; the next refusal is told again. */
export async function markDoorsFixed(admin: SupabaseClient, orgId: string, byUserId: string, seenAt?: unknown): Promise<Done> {
  const now = new Date()
  const seen = typeof seenAt === 'string' && Date.parse(seenAt) <= now.getTime() ? new Date(seenAt) : now
  const { error } = await orgDb(admin, orgId).from('lead_turned_away').update({ fixed_at: now.toISOString(), fixed_by: byUserId }).is('fixed_at', null).lte('created_at', seen.toISOString())
  return error ? no(500, 'Could not save. Please try again.') : { ok: true }
}
