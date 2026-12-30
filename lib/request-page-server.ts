/**
 * The request page on the server: which company, is it on, and what a sent form does. The company comes from the web address only
 * (the existing fence, `getRequestHostFence`). A lead is made by the ONE intake, `createInboundLead`. Page and rules: lib/request-page.ts.
 */
import { createHash, randomUUID } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { companyAppUrl, deploymentOrgId } from '@/lib/company-host'
import { getRequestHostFence } from '@/lib/company-host-server'
import { loadOrgForLinks, tryOrgAppUrl } from '@/lib/company-links'
import { readCustomerButton } from '@/lib/company-look'
import { takeSharedAttempt } from '@/lib/db-rate-limit'
import { orgLogoHref } from '@/lib/files/files-object'
import { canBeReached } from '@/lib/lead-doors'
import { recordTurnedAway } from '@/lib/lead-doors-db'
import { LEAD_FORM_TEXT } from '@/lib/lead-form-snippet'
import { LEAD_FORM_HONEYPOT_FIELD, readServiceOptions } from '@/lib/lead-intake'
import { LeadSavedError, checkLeadForm, createInboundLead, type LeadSourceConfig } from '@/lib/lead-intake-create'
import { loadCompanyServiceChoices } from '@/lib/lead-intake-db'
import { ORG_BRAND_COLUMNS, resolveOrgBrand } from '@/lib/org-brand'
import { mergeOrgSettings } from '@/lib/org-settings'
import {
  REQUEST_FIELDS, REQUEST_MAX, REQUEST_PAGE_DAILY_CAP, REQUEST_PAGE_PATH, REQUEST_PAGE_SETTINGS_KEY, REQUEST_PAGE_SOURCE_NAME, cleanFrom, fromLabel, requestPageSourceId, requestProblem,
  type RequestCompany, type RequestField, type RequestValues,
} from '@/lib/request-page'
import { orgDb } from '@/lib/supabase/org-db'

export type RequestPage = { orgId: string; settings: unknown; company: RequestCompany; source: LeadSourceConfig | null; /** The page is off, or nobody can sign in: its source, to write down a form that was still open. */ offSource: { id: string; name: string } | null }

/**
 * The company's OWN privacy page, when it gave us one (Settings → Texting asks for it). Only that one field is read: the same row holds
 * its tax details. None, not https, or not readable = no link; we never point at our own or write one for them.
 */
async function companyPrivacyUrl(admin: SupabaseClient, orgId: string): Promise<string | null> {
  try {
    const { data } = await orgDb(admin, orgId).from('org_sms').select('privacy_url:registration->>privacyUrl').maybeSingle()
    const url = new URL(String((data as { privacy_url?: unknown } | null)?.privacy_url ?? ''))
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/** The company at this web address and its page's lead source (null = off). Null = no company here. Throws when it can't be read. */
export async function loadRequestPage(admin: SupabaseClient): Promise<RequestPage | null> {
  const fence = await getRequestHostFence()
  if (fence.kind === 'closed' && fence.reason === 'lookup_error') throw new Error('company lookup failed')
  if (fence.kind !== 'org') return null
  const orgId = fence.orgId
  const { data: org, error } = await admin.from('orgs').select(`id, logo_url, settings, ${ORG_BRAND_COLUMNS}`).eq('id', orgId).maybeSingle()
  if (error) throw error
  if (!org) return null
  const row = org as unknown as Parameters<typeof resolveOrgBrand>[0] & Parameters<typeof orgLogoHref>[1] & { settings?: unknown }
  const brand = resolveOrgBrand(row)
  const logo = orgLogoHref(orgId, row)

  const sourceId = requestPageSourceId(row?.settings)
  let source: LeadSourceConfig | null = null
  let offSource: RequestPage['offSource'] = null
  if (sourceId) {
    const db = orgDb(admin, orgId)
    // `*`: this row is what the intake reads (routing, service choices, caps).
    const [{ data, error: sourceError }, { data: people, error: peopleError }] = await Promise.all([
      db.from('lead_sources').select('*').eq('id', sourceId).maybeSingle(),
      db.from('users').select('id').eq('active', true).limit(1),
    ])
    if (sourceError || peopleError) throw sourceError ?? peopleError
    // A company nobody can sign in to any more takes no requests: nobody would ever read them.
    if (data?.is_active === true && people?.length) source = data as LeadSourceConfig
    else if (data) offSource = { id: data.id as string, name: data.name as string }
  }
  const own = source ? readServiceOptions(source.service_options) : []
  const [services, privacyUrl] = source ? await Promise.all([own.length ? own : loadCompanyServiceChoices(admin, orgId), companyPrivacyUrl(admin, orgId)]) : [[], null]
  return {
    orgId,
    settings: row?.settings,
    source,
    offSource,
    company: { name: brand.name, phone: brand.phone, hasLogo: !!logo, logoVersion: logo ? new URL(logo, 'http://x').searchParams.get('v') : null, color: readCustomerButton(row?.settings), services, privacyUrl },
  }
}

/** The form's fields, trimmed and cut to size. Files and unknown fields are dropped. */
export function readRequestForm(form: FormData): { values: RequestValues; trap: string } {
  const text = (k: string) => {
    const v = form.get(k)
    return typeof v === 'string' ? v.replace(/\u0000/g, '').trim() : ''
  }
  const values: RequestValues = {}
  for (const f of REQUEST_FIELDS) {
    const v = (f === 'message' ? text(f) : text(f).replace(/\s+/g, ' ')).slice(0, REQUEST_MAX[f])
    if (v) values[f] = v
  }
  const from = cleanFrom(text('from'))
  if (from) values.from = from
  return { values, trap: text(LEAD_FORM_HONEYPOT_FIELD) }
}

export type RequestSent = { ok: true } | { ok: false; status: 400 | 429 | 500; problem: { field?: RequestField; text: string } }

const EMAILS_PER_HOUR = 10
const DAY_MS = 86_400_000
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A sent form. Saved, or honestly refused; a person whose request could not be saved is kept for the owner instead. */
export async function submitRequest(admin: SupabaseClient, page: RequestPage & { source: LeadSourceConfig }, form: { values: RequestValues; trap: string }, ip: string): Promise<RequestSent> {
  const { orgId, source } = page
  const { from, ...fields } = form.values
  const body = { ...fields, [LEAD_FORM_HONEYPOT_FIELD]: form.trap, ...(from ? { from, custom_fields: { 'Came from': fromLabel(from) } } : {}) }
  if (form.trap) return { ok: true } // a bot: looks like it worked, nothing written
  const problem = requestProblem(form.values, canBeReached(fields))
  if (problem) return { ok: false, status: 400, problem }

  const door = { orgId, source: { id: source.id, name: source.name }, body, ip }
  const check = await checkLeadForm(admin, { body, sourceId: source.id, dailyCap: source.form_daily_cap ?? REQUEST_PAGE_DAILY_CAP, needsTrap: true, ip })
  if (!check.ok) {
    if (check.why === 'robot') return { ok: true }
    if (check.why === 'missing' || check.why === 'no_trap') return { ok: false, status: 400, problem: { text: LEAD_FORM_TEXT.missing } }
    // Over the day's limit the owner is told and has the person's details, so the person is not sent away.
    const { kept } = await recordTurnedAway(admin, { ...door, reason: check.why })
    if (check.why === 'daily_cap' && kept) return { ok: true }
    return { ok: false, status: 429, problem: { text: page.company.phone ? `Too many requests right now. Please call ${page.company.phone}, or try again in a few minutes.` : LEAD_FORM_TEXT.tooMany } }
  }

  // The very same request again (a double tap, Back and Send): one lead. The first may still be saving, or may have failed: only a lead
  // that is really there, from the last day, counts as sent. The id carries the day, because a company can hold each id only once and
  // the same words months later are a new request; yesterday's id is looked for too, for two taps around midnight.
  const same = createHash('sha256').update(JSON.stringify(REQUEST_FIELDS.map((f) => (fields[f] ?? '').toLowerCase()))).digest('hex').slice(0, 40)
  const dayId = (msAgo: number) => `request:${Math.floor((Date.now() - msAgo) / DAY_MS)}:${same}`
  const sentLately = async (): Promise<boolean> => {
    const { data } = await orgDb(admin, orgId).from('leads').select('id').eq('lead_source_id', source.id).in('external_lead_id', [dayId(0), dayId(DAY_MS)]).gte('created_at', new Date(Date.now() - DAY_MS).toISOString()).limit(1)
    return !!data?.length
  }
  const first = await takeSharedAttempt(admin, { key: `request-same:${source.id}:${same}`, limit: 1, seconds: DAY_MS / 1000 }, { label: 'same request' })
  if (!first.ok) {
    for (let i = 0; i < 5; i++) {
      if (await sentLately()) return { ok: true }
      if (i < 4) await wait(400)
    }
  }

  const make = (externalLeadId: string) =>
    createInboundLead(admin, { orgId, routingSettings: page.settings, leadSource: source, body }, {
      utmSource: from ?? null,
      externalLeadId,
      mayEmail: async () => {
        if ((await takeSharedAttempt(admin, { key: `request-mail:${source.id}`, limit: EMAILS_PER_HOUR, seconds: 3600 }, { label: 'request emails' })).ok) return 'each'
        return (await takeSharedAttempt(admin, { key: `request-mail-more:${source.id}`, limit: 1, seconds: 3600 }, { label: 'request emails' })).ok ? 'summary' : 'none'
      },
    })
  let saved = false
  try {
    let made = await make(dayId(0))
    if (!made.ok && made.alreadyHere) {
      if (await sentLately()) return { ok: true }
      made = await make(`${dayId(0)}:${randomUUID().slice(0, 8)}`)
    }
    saved = made.ok
  } catch (e) {
    console.error('request page: lead not saved', { orgId, message: e instanceof Error ? e.message : 'unknown' })
    saved = e instanceof LeadSavedError
  }
  if (saved) return { ok: true }
  const { kept } = await recordTurnedAway(admin, { ...door, reason: 'save_failed' })
  if (kept) return { ok: true }
  return { ok: false, status: 500, problem: { text: page.company.phone ? `Something went wrong and your request was not sent. Please try again, or call ${page.company.phone}.` : 'Something went wrong and your request was not sent. Please try again.' } }
}

/* ---- Turning it on ---- */

/** Where the page lives, or null when this company has no web address of its own yet. */
export async function requestPageUrl(orgId: string): Promise<string | null> {
  const { subdomain } = await loadOrgForLinks(orgId)
  const base = companyAppUrl(subdomain) ?? (deploymentOrgId() === orgId ? await tryOrgAppUrl(orgId, 'request page') : null)
  return base ? `${base}${REQUEST_PAGE_PATH}` : null
}

/**
 * Turn the page on or off (the caller has checked: admins and owners). On = its lead source is active; made the first time.
 * The source takes no webhook posts, so the link in the database is never a second way in.
 */
export async function setRequestPage(admin: SupabaseClient, orgId: string, on: boolean, byUserId: string): Promise<{ error: string | null }> {
  const db = orgDb(admin, orgId)
  const { data: org, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (error || !org) return { error: 'Could not read your settings. Please try again.' }
  const id = requestPageSourceId((org as { settings?: unknown }).settings)
  if (id) {
    const { data, error: updateError } = await db.from('lead_sources').update({ is_active: on }).eq('id', id).select('id')
    if (updateError) return { error: 'Could not save. Please try again.' }
    if (data?.length) return { error: null }
    // Its source was deleted: make a new one below.
  }
  if (!on) return { error: null }
  const row = { source_type: 'website', webhook_enabled: false, public_form: true, form_daily_cap: REQUEST_PAGE_DAILY_CAP, is_active: true }
  let sourceId: string | null = null
  for (const name of [REQUEST_PAGE_SOURCE_NAME, `${REQUEST_PAGE_SOURCE_NAME} (2)`]) {
    const { data, error: insertError } = await db.from('lead_sources').insert({ ...row, name }).select('id').single()
    if (!insertError && data) { sourceId = data.id as string; break }
    if (insertError?.code !== '23505') return { error: 'Could not turn on the page. Please try again.' }
    // The name is taken: by the other half of a double tap (then use that one), or by the company's own source.
    const { data: taken } = await db.from('lead_sources').select('id, webhook_enabled, public_form, is_active').eq('name', name).maybeSingle()
    if (taken && taken.webhook_enabled === false && taken.public_form === true) {
      const { error: updateError } = await db.from('lead_sources').update({ is_active: true }).eq('id', taken.id)
      if (updateError) return { error: 'Could not turn on the page. Please try again.' }
      sourceId = taken.id as string
      break
    }
  }
  if (!sourceId) return { error: `Rename your lead source called “${REQUEST_PAGE_SOURCE_NAME}”, then try again.` }
  const saved = await mergeOrgSettings(admin, orgId, { sourceId, madeBy: byUserId, madeAt: new Date().toISOString() }, { path: [REQUEST_PAGE_SETTINGS_KEY] })
  return { error: saved.error ? 'Could not turn on the page. Please try again.' : null }
}
