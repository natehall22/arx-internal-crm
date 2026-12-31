/**
 * HQ's own records (server only): the customer cards, notes and requests. The ONE reader and writer of the hq_* tables; every caller has
 * passed lib/hq/access.ts first (the website's request form only adds a request). Nothing here writes a company's tables: HQ cannot
 * change, pause or delete a company.
 *
 * The tables come with migration 202612300900. Until it is applied every read answers `ready: false` and every write says so.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'

import type { HqPerson } from '@/lib/hq/access'
import { listCompanyFacts, type CompanyFacts } from '@/lib/hq/facts'
import { dayLabel, flagsFor, isDay, nextCallOn, parsePrice, priceLabel, SETUP_STEPS, setupLabel, type Flag, type SetupDays } from '@/lib/hq/rules'
import { isMissingTable } from '@/lib/supabase/errors'
import { DEFAULT_TIMEZONE, todayYmd, ymdInZone } from '@/lib/timezone'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

export type HqAccount = SetupDays & {
  id: string
  org_id: string | null
  name: string
  start_date: string | null
  price_cents: number | null
  contact_name: string | null
  contact_email: string | null
  contact_phone: string | null
  created_at: string
}
export type HqNote = { id: string; account_id: string; kind: 'call' | 'note' | 'ask' | 'change'; body: string; happened_on: string; created_at: string; created_by: string; done_at: string | null; done_by: string | null }
export type HqRequest = { id: string; source: 'website' | 'by_hand'; name: string; company: string; email: string | null; phone: string | null; details: string | null; created_at: string }

const ACCOUNT_COLUMNS = 'id, org_id, name, start_date, price_cents, contact_name, contact_email, contact_phone, moved_on, set_up_on, trained_on, first_bill_on, created_at'

export type Refused = { ok: false; status: number; error: string }
type Done<T = object> = ({ ok: true } & T) | Refused
type DbError = { code?: string; message?: string }

const no = (status: number, error: string): Refused => ({ ok: false, status, error })
function dbRefusal(what: string, e: DbError): Refused {
  if (isMissingTable(e)) return no(503, 'HQ is not set up yet: its lists have not been made.')
  console.error(`[hq] ${what}`, e.code, e.message)
  return no(500, 'Could not save. Try again.')
}

export const hqToday = (now: Date = new Date()) => todayYmd(DEFAULT_TIMEZONE, now)

/* ------------------------------- reading ------------------------------- */

export type HqCustomer = {
  /** In the address of its page: the company's id, or the card's while there is no CRM yet. */
  key: string
  name: string
  facts: CompanyFacts | null
  account: HqAccount | null
  setup: string
  lastCallOn: string | null
  nextCallOn: string | null
  openAsks: number
  flags: Flag[]
}

/** Every customer: each real company, plus each card whose CRM is not made yet. The ones that need us come first. */
export async function loadCustomers(admin: SupabaseClient, now: Date = new Date()): Promise<{ ready: boolean; customers: HqCustomer[] }> {
  const today = hqToday(now)
  const [facts, accountRead, callRead, askRead] = await Promise.all([
    listCompanyFacts(admin, now),
    // org-scope-ok: HQ's own cards, one per customer company; no company's data
    admin.from('hq_accounts').select(ACCOUNT_COLUMNS).limit(1000),
    admin.from('hq_notes').select('account_id, happened_on').eq('kind', 'call').order('happened_on', { ascending: false }).limit(1000),
    admin.from('hq_notes').select('account_id').eq('kind', 'ask').is('done_at', null).limit(1000),
  ])
  const failed = [accountRead.error, callRead.error, askRead.error].find((e) => e && !isMissingTable(e))
  if (failed) throw new Error(`hq cards: ${failed.message}`)
  const ready = !accountRead.error && !callRead.error && !askRead.error
  const accounts = ready ? ((accountRead.data as HqAccount[] | null) ?? []) : []
  const lastCall = new Map<string, string>()
  for (const c of ready ? ((callRead.data as Array<{ account_id: string; happened_on: string }> | null) ?? []) : []) if (!lastCall.has(c.account_id)) lastCall.set(c.account_id, c.happened_on)
  const asks = new Map<string, number>()
  for (const a of ready ? ((askRead.data as Array<{ account_id: string }> | null) ?? []) : []) asks.set(a.account_id, (asks.get(a.account_id) ?? 0) + 1)

  const one = (f: CompanyFacts | null, a: HqAccount | null): HqCustomer => {
    const lastCallOn = a ? lastCall.get(a.id) ?? null : null
    const state = {
      card: a ? { startDate: a.start_date, steps: a, madeOn: ymdInZone(new Date(a.created_at), DEFAULT_TIMEZONE), lastCallOn } : null,
      usage: f ? { people: f.people, lastUsedOn: f.lastUsedAt ? ymdInZone(new Date(f.lastUsedAt), DEFAULT_TIMEZONE) : null } : null,
    }
    return { key: f?.orgId ?? a!.id, name: f?.name ?? a!.name, facts: f, account: a, setup: ready ? setupLabel(state) : 'Not set up yet', lastCallOn, nextCallOn: a ? nextCallOn(a.start_date, lastCallOn) : null, openAsks: a ? asks.get(a.id) ?? 0 : 0, flags: flagsFor(state, today) }
  }
  const byOrg = new Map(accounts.filter((a) => a.org_id).map((a) => [a.org_id as string, a]))
  const known = new Set(facts.map((f) => f.orgId))
  const customers = [...facts.map((f) => one(f, byOrg.get(f.orgId) ?? null)), ...accounts.filter((a) => !a.org_id || !known.has(a.org_id)).map((a) => one(null, a))]
  customers.sort((x, y) => Number(y.flags.length > 0) - Number(x.flags.length > 0) || x.name.localeCompare(y.name))
  return { ready, customers }
}

export async function loadNotes(admin: SupabaseClient, accountId: string): Promise<HqNote[]> {
  const { data, error } = await admin.from('hq_notes').select('id, account_id, kind, body, happened_on, created_at, created_by, done_at, done_by').eq('account_id', accountId).order('happened_on', { ascending: false }).order('created_at', { ascending: false }).limit(300)
  if (error && !isMissingTable(error)) throw new Error(`hq notes: ${error.message}`)
  return (data as HqNote[] | null) ?? []
}

export async function loadRequests(admin: SupabaseClient): Promise<{ ready: boolean; requests: HqRequest[] }> {
  const { data, error } = await admin.from('hq_people_requests').select('id, source, name, company, email, phone, details, created_at').is('closed_at', null).order('created_at', { ascending: false }).limit(200)
  if (error && !isMissingTable(error)) throw new Error(`hq requests: ${error.message}`)
  return { ready: !error, requests: (data as HqRequest[] | null) ?? [] }
}

/* ------------------------------- writing ------------------------------- */

/** The card behind a page's key: its own id, or the company's. A real company with no card yet gets one here. */
async function cardFor(admin: SupabaseClient, by: HqPerson, key: unknown): Promise<Done<{ account: HqAccount }>> {
  if (!isId(key)) return no(404, 'No such customer')
  const find = async () => {
    // org-scope-ok: HQ's own cards (see the top of this file)
    const byOrg = await admin.from('hq_accounts').select(ACCOUNT_COLUMNS).eq('org_id', key).maybeSingle()
    if (byOrg.error || byOrg.data) return byOrg
    // org-scope-ok: HQ's own cards
    return admin.from('hq_accounts').select(ACCOUNT_COLUMNS).eq('id', key).maybeSingle()
  }
  const found = await find()
  if (found.error) return dbRefusal('card not readable', found.error)
  if (found.data) return { ok: true, account: found.data as HqAccount }
  const company = (await listCompanyFacts(admin)).find((f) => f.orgId === key)
  if (!company) return no(404, 'No such customer')
  const made = await admin.from('hq_accounts').insert({ org_id: company.orgId, name: company.name.slice(0, 160), created_by: by.name })
  // 23505: the other owner made it a moment ago; theirs is the card.
  if (made.error && made.error.code !== '23505') return dbRefusal('card not made', made.error)
  const again = await find()
  if (again.error || !again.data) return dbRefusal('card not readable', again.error ?? { message: 'missing after insert' })
  return { ok: true, account: again.data as HqAccount }
}

const text = (v: unknown, max: number): string | null | undefined => (v === null ? null : typeof v !== 'string' || v.trim().length > max ? undefined : v.trim() || null)

const TEXT_FIELDS = { contact_name: ['Contact', 160], contact_email: ['Email', 254], contact_phone: ['Phone', 40] } as const

/** Change a card. Only what is named changes; each change is written in the card's history. */
export async function saveCard(admin: SupabaseClient, by: HqPerson, key: unknown, input: Record<string, unknown>, now: Date = new Date()): Promise<Done> {
  const patch: Record<string, unknown> = {}
  const said: string[] = []
  for (const [k, [label, max]] of Object.entries(TEXT_FIELDS)) {
    if (!(k in input)) continue
    const v = text(input[k], max)
    if (v === undefined) return no(400, `${label} is too long`)
    patch[k] = v
    said.push(v ? `${label}: ${v}` : `${label} cleared`)
  }
  for (const [k, label] of [['start_date', 'Start date'], ...SETUP_STEPS.map((s) => [s.key, s.label])]) {
    if (!(k in input)) continue
    const v = input[k] === '' ? null : input[k]
    if (v !== null && !isDay(v)) return no(400, `${label}: pick a day`)
    patch[k] = v
    said.push(v ? `${label}: ${dayLabel(v)}` : `${label} cleared`)
  }
  if ('price' in input) {
    const cents = parsePrice(input.price)
    if (cents === undefined) return no(400, 'Type the price as a number, like 399')
    patch.price_cents = cents
    said.push(`Price: ${priceLabel(cents)}`)
  }
  if ('orgId' in input) {
    const company = isId(input.orgId) ? (await listCompanyFacts(admin, now)).find((f) => f.orgId === input.orgId) : null
    if (!company) return no(400, 'Pick their CRM from the list')
    patch.org_id = company.orgId
    said.push(`Tied to its CRM: ${company.name}`)
  }
  if (said.length === 0) return no(400, 'Nothing to save')

  const card = await cardFor(admin, by, key)
  if (!card.ok) return card
  if (patch.org_id && card.account.org_id && card.account.org_id !== patch.org_id) return no(409, 'This customer is already tied to a CRM')
  // org-scope-ok: HQ's own card, by its id
  const { data, error } = await admin.from('hq_accounts').update(patch).eq('id', card.account.id).select('id')
  if (error?.code === '23505') return no(409, 'That CRM already has its own customer page')
  if (error) return dbRefusal('card not saved', error)
  if (!data?.length) return no(404, 'No such customer')
  const log = await admin.from('hq_notes').insert({ id: randomUUID(), account_id: card.account.id, kind: 'change', body: said.join('. ').slice(0, 4000), happened_on: hqToday(now), created_by: by.name })
  if (log.error) console.error('[hq] change saved but not written in the history', log.error.message)
  return { ok: true }
}

/** A check-in call, a note, or something they asked for. `id` comes from the form: a second tap finds the first one saved. */
export async function addNote(admin: SupabaseClient, by: HqPerson, key: unknown, input: Record<string, unknown>, now: Date = new Date()): Promise<Done> {
  const { id, kind, happened_on: on } = input
  if (!isId(id)) return no(400, 'Invalid request')
  if (kind !== 'call' && kind !== 'note' && kind !== 'ask') return no(400, 'Pick what it is')
  const body = text(input.body, 4000)
  if (!body) return no(400, body === undefined ? 'That is too long' : 'Write something first')
  const today = hqToday(now)
  if (!isDay(on)) return no(400, 'Pick a day')
  if (on > today) return no(400, 'That day has not come yet')
  const card = await cardFor(admin, by, key)
  if (!card.ok) return card
  const { error } = await admin.from('hq_notes').insert({ id, account_id: card.account.id, kind, body, happened_on: on, created_by: by.name })
  if (!error) return { ok: true }
  if (error.code !== '23505') return dbRefusal('note not saved', error)
  // The first try did save (its answer was lost). The same words = fine; other words = say so, never drop them in silence.
  const first = await admin.from('hq_notes').select('account_id, kind, body, happened_on').eq('id', id).maybeSingle()
  const f = first.data as Pick<HqNote, 'account_id' | 'kind' | 'body' | 'happened_on'> | null
  if (first.error || !f) return dbRefusal('note not readable', first.error ?? { message: 'missing after insert' })
  return f.account_id === card.account.id && f.kind === kind && f.body === body && f.happened_on === on ? { ok: true } : no(409, 'Your first version was already saved. Open the page again to see it.')
}

/** "They asked for" done, or open again. */
export async function setAskDone(admin: SupabaseClient, by: HqPerson, key: unknown, noteId: unknown, done: unknown, now: Date = new Date()): Promise<Done> {
  if (!isId(noteId) || typeof done !== 'boolean') return no(400, 'Invalid request')
  const card = await cardFor(admin, by, key)
  if (!card.ok) return card
  const { data, error } = await admin.from('hq_notes').update({ done_at: done ? now.toISOString() : null, done_by: done ? by.name : null }).eq('id', noteId).eq('account_id', card.account.id).eq('kind', 'ask').select('id')
  if (error) return dbRefusal('ask not saved', error)
  return data?.length ? { ok: true } : no(404, 'Not found')
}

export type NewRequest = { id?: unknown; name: unknown; company: unknown; email?: unknown; phone?: unknown; details?: unknown }

/** Put someone on the New people list: by hand here, or from the website form (app/api/trial-signup). */
export async function addRequest(admin: SupabaseClient, source: 'website' | 'by_hand', input: NewRequest): Promise<Done> {
  const [name, company, email, phone, details] = [text(input.name, 160), text(input.company, 160), text(input.email ?? null, 254), text(input.phone ?? null, 40), text(input.details ?? null, 600)]
  if (!name || !company) return no(400, 'Name and company are needed')
  if (email === undefined || phone === undefined || details === undefined) return no(400, 'That is too long')
  if (source === 'by_hand' && !email && !phone) return no(400, 'Add an email or a phone number')
  const { error } = await admin.from('hq_people_requests').insert({ ...(isId(input.id) ? { id: input.id } : {}), source, name, company, email, phone, details })
  if (error && error.code !== '23505') return dbRefusal('request not saved', error)
  return { ok: true }
}

/** One tap: the request becomes a customer card with its contact filled in. Tapped again, or by both owners, it is still one customer. */
export async function requestToCustomer(admin: SupabaseClient, by: HqPerson, requestId: unknown, now: Date = new Date()): Promise<Done<{ key: string }>> {
  if (!isId(requestId)) return no(404, 'Not found')
  const { data: r, error } = await admin.from('hq_people_requests').select('id, name, company, email, phone, outcome').eq('id', requestId).maybeSingle()
  if (error) return dbRefusal('request not readable', error)
  if (!r) return no(404, 'Not found')
  if (r.outcome === 'no') return no(409, 'This one was marked not going ahead')
  const made = await admin.from('hq_accounts').insert({ request_id: r.id, name: r.company, contact_name: r.name, contact_email: r.email, contact_phone: r.phone, created_by: by.name })
  if (made.error && made.error.code !== '23505') return dbRefusal('customer not made', made.error)
  // org-scope-ok: HQ's own card, by the request it came from
  const card = await admin.from('hq_accounts').select('id, org_id').eq('request_id', r.id).maybeSingle()
  if (card.error || !card.data) return dbRefusal('customer not readable', card.error ?? { message: 'missing after insert' })
  // Last, so a save cut off half way leaves the request on the list to be tapped again.
  const closed = await admin.from('hq_people_requests').update({ closed_at: now.toISOString(), closed_by: by.name, outcome: 'customer' }).eq('id', r.id).is('closed_at', null)
  if (closed.error) return dbRefusal('request not closed', closed.error)
  const row = card.data as { id: string; org_id: string | null }
  return { ok: true, key: row.org_id ?? row.id }
}

/** Not going ahead: off the list, kept in the records. */
export async function closeRequest(admin: SupabaseClient, by: HqPerson, requestId: unknown, now: Date = new Date()): Promise<Done> {
  if (!isId(requestId)) return no(404, 'Not found')
  const { data, error } = await admin.from('hq_people_requests').update({ closed_at: now.toISOString(), closed_by: by.name, outcome: 'no' }).eq('id', requestId).is('closed_at', null).select('id')
  if (error) return dbRefusal('request not closed', error)
  return data?.length ? { ok: true } : no(409, 'Somebody already dealt with this one')
}
