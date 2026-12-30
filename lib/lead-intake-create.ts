/**
 * THE one way a lead from outside is made: the webhook (app/api/webhooks/leads), the company's request page
 * (lib/request-page-server.ts) and "Add as a lead" on a request that was turned away all call `createInboundLead`.
 * Who may post, and how often, is decided before this (`checkLeadForm` for anything a visitor fills in).
 * Moved out of the webhook route word for word; lib/__tests__/lead-intake-same-as-before.test.ts holds what it did before.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgCategories, matchLeadCategory } from '@/lib/categories-db'
import { orgAppUrl } from '@/lib/company-links'
import type { CompanyRecipient } from '@/lib/company-recipient'
import { getCrmEmailFrom } from '@/lib/crm-email-from'
import { escapeHtml } from '@/lib/html'
import { LEAD_FORM_HONEYPOT_FIELD, matchServiceChoice, readServiceOptions, type NextInRotation } from '@/lib/lead-intake'
import { insertNewLeadBell, loadCompanyServiceChoices, resolveLeadOwner, takeLeadFormAttempt } from '@/lib/lead-intake-db'
import { getMailTransport } from '@/lib/setter-email'

export type LeadSourceConfig = {
  id: string
  org_id: string
  name: string
  source_type: string | null
  default_campaign_id: string | null
  field_mapping: Record<string, string> | null
  auto_assign_user_id: string | null
  routing?: unknown
  public_form?: boolean | null
  form_daily_cap?: number | null
  service_options?: unknown
  default_category?: string | null
  webhook_enabled: boolean
  is_active: boolean
}

export type LeadFormCheck =
  | { ok: true }
  /** `robot` = the hidden field was filled: answer as if it worked, write nothing. */
  | { ok: false; why: 'no_trap' | 'robot' | 'missing' }
  | { ok: false; why: 'visitor_limit' | 'daily_cap'; retryAfterSec: number }

/** The checks on every post a visitor makes: the hidden field, a name and a way to reach them, and the limits per visitor and per day. */
export async function checkLeadForm(
  adminClient: SupabaseClient,
  input: { body: Record<string, unknown>; sourceId: string; dailyCap: number | null | undefined; needsTrap: boolean; ip: string }
): Promise<LeadFormCheck> {
  const { body } = input
  const has = (v: unknown) => typeof v === 'string' && v.trim() !== ''
  if (input.needsTrap && !(LEAD_FORM_HONEYPOT_FIELD in body)) return { ok: false, why: 'no_trap' }
  if (has(body[LEAD_FORM_HONEYPOT_FIELD])) return { ok: false, why: 'robot' }
  if (!has(body.name) || (!has(body.phone) && !has(body.email))) return { ok: false, why: 'missing' }
  const limit = await takeLeadFormAttempt(adminClient, { sourceId: input.sourceId, ip: input.ip, dailyCap: input.dailyCap })
  return limit.ok ? { ok: true } : { ok: false, why: limit.limit, retryAfterSec: limit.retryAfterSec }
}

function pickMappedField(body: Record<string, any>, mapping: Record<string, string> | null | undefined, target: string) {
  const mappedKey = mapping?.[target]
  if (mappedKey && body[mappedKey] != null) return body[mappedKey]
  return undefined
}

/**
 * Attach inbound leads to a CRM campaign when the payload names one.
 * - Prefer explicit campaign_id (must belong to this org)
 * - Else look up by campaign name (case-insensitive exact match)
 * - Else keep the lead source default_campaign_id
 * Existing callers that omit campaign* stay unchanged.
 */
async function resolveCampaignId(
  adminClient: SupabaseClient,
  orgId: string,
  body: Record<string, any>,
  fallbackCampaignId: string | null
): Promise<string | null> {
  const campaignIdRaw = body.campaign_id || body.campaignId
  const campaignNameRaw = body.campaign || body.campaign_name || body.campaignName
  const campaignName =
    typeof campaignNameRaw === 'string' ? campaignNameRaw.trim() : ''

  if (typeof campaignIdRaw === 'string' && campaignIdRaw.trim()) {
    const { data, error } = await adminClient
      .from('campaigns')
      .select('id')
      .eq('org_id', orgId)
      .eq('id', campaignIdRaw.trim())
      .maybeSingle()

    if (error) {
      console.log('Lead webhook: campaign_id lookup failed:', error.message)
    } else if (data?.id) {
      return data.id
    } else {
      console.log('Lead webhook: campaign_id not found for org, using fallback')
    }
  }

  if (campaignName) {
    // Escape LIKE wildcards so payload names match literally (case-insensitive).
    const literalName = campaignName.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
    const { data, error } = await adminClient
      .from('campaigns')
      .select('id')
      .eq('org_id', orgId)
      .ilike('name', literalName)
      .limit(1)
      .maybeSingle()

    if (error) {
      console.log('Lead webhook: campaign name lookup failed:', error.message)
    } else if (data?.id) {
      return data.id
    } else {
      console.log(
        `Lead webhook: campaign "${campaignName}" not found for org, using fallback`
      )
    }
  }

  return fallbackCampaignId
}

async function insertLeadWithSchemaFallback(adminClient: SupabaseClient, leadData: Record<string, any>) {
  const insertData: Record<string, any> = { ...leadData, channel: 'inbound' }
  let lastError: any = null

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { data, error } = await adminClient
      .from('leads')
      .insert(insertData)
      .select('id')
      .single()

    if (!error) return { lead: data as { id: string }, error: null }

    lastError = error
    const missingColumn = error.message?.match(/Could not find the '([^']+)' column/)?.[1]
    if (missingColumn && missingColumn in insertData) {
      console.log(`Lead webhook insert: dropping unavailable optional column "${missingColumn}"`)
      delete insertData[missingColumn]
      continue
    }

    if ((error.message?.includes('channel') || error.code === '42703') && 'channel' in insertData) {
      console.log('Lead webhook insert: channel column not found, inserting without it')
      delete insertData.channel
      continue
    }

    break
  }

  return { lead: null, error: lastError }
}

async function syncCampaignLeadTotal(adminClient: SupabaseClient, orgId: string, campaignId: string | null | undefined) {
  if (!campaignId) return

  const { count, error: countError } = await adminClient
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .eq('campaign_id', campaignId)

  if (countError) {
    console.log('Could not count campaign leads:', countError)
    return
  }

  const { error: updateError } = await adminClient
    .from('campaigns')
    .update({ total_leads: count || 0 })
    .eq('org_id', orgId)
    .eq('id', campaignId)

  if (updateError) {
    console.log('Could not update campaign lead total:', updateError)
  }
}

/** Name, phone, email, address, notes and the rest out of a post, whatever the sender calls them. Throws on a value that is not text (as it always did). */
function readLeadFields(body: Record<string, any>, fieldMapping: Record<string, string> | null | undefined, sourceName: string | null | undefined) {
  // Extract contact info - handle many common field name variations
  const firstName = pickMappedField(body, fieldMapping, 'first_name') || body.first_name || body.firstName || body.firstname || body.fname || body.given_name || ''
  const lastName = pickMappedField(body, fieldMapping, 'last_name') || body.last_name || body.lastName || body.lastname || body.lname || body.family_name || body.surname || ''
  const fullNameDirect = pickMappedField(body, fieldMapping, 'name') || body.name || body.full_name || body.fullName || body.homeowner_name || body.homeownerName || body.customer_name || body.customerName || ''
  
  // Build the full name - prefer direct full name, otherwise combine first + last
  let fullName = fullNameDirect.trim()
  if (!fullName && (firstName || lastName)) {
    fullName = [firstName, lastName].filter(Boolean).join(' ').trim()
  }
  

  // Extract phone - handle variations
  const phone = pickMappedField(body, fieldMapping, 'phone') || body.phone || body.phone_number || body.phoneNumber || body.telephone || body.tel || body.mobile || body.cell || ''

  // Extract email - handle variations  
  const email = pickMappedField(body, fieldMapping, 'email') || body.email || body.email_address || body.emailAddress || body.e_mail || ''

  // Extract address - handle variations
  const street = body.street || body.street_address || body.streetAddress || body.address1 || body.address_line_1 || ''
  const city = body.city || ''
  const state = body.state || body.province || body.region || ''
  const zip = body.zip || body.zipcode || body.zip_code || body.postal_code || body.postalCode || ''
  const addressDirect = pickMappedField(body, fieldMapping, 'address') || body.address || body.address_text || body.full_address || body.fullAddress || ''

  // Build the full address
  let fullAddress = addressDirect.trim()
  if (!fullAddress && (street || city || state || zip)) {
    fullAddress = [street, city, state, zip].filter(Boolean).join(', ').trim()
  }

  // Extract optional fields
  const source = sourceName || body.source || body.lead_source || body.leadSource || 'web'
  const notes = pickMappedField(body, fieldMapping, 'notes') || body.notes || body.note || ''
  const message = pickMappedField(body, fieldMapping, 'message') || body.message || body.comments || body.comment || body.inquiry || body.description || ''
  const service_type = body.service_requested || body.serviceRequested || body.service_type || body.serviceType || body.service || ''
  const project_type = body.project_type || body.projectType || body.project || ''
  const custom_fields = body.custom_fields || body.customFields || body.custom || body.metadata || null

  // Build notes from message and any custom fields
  let leadNotes = notes || message || ''
  if (service_type) {
    leadNotes = `Service requested: ${service_type}\n${leadNotes}`
  }
  if (project_type) {
    leadNotes = `Project type: ${project_type}\n${leadNotes}`
  }
  if (custom_fields && typeof custom_fields === 'object') {
    const customFieldsText = Object.entries(custom_fields)
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n')
    if (customFieldsText) {
      leadNotes = `${leadNotes}\n\nAdditional Info:\n${customFieldsText}`
    }
  }

  return { fullName, phone, email, fullAddress, source, service_type, leadNotes }
}

type InboundLead = { orgId: string; /** The company settings that pick who gets the lead. Server only: never part of an answer. */ routingSettings: unknown; leadSource: LeadSourceConfig | null; body: Record<string, any> }
type LeadOptions = {
  /** Which link the person came from (request page `?from=`), kept on the lead. */
  utmSource?: string | null
  externalLeadId?: string | null
  /** A person the office adds from the turned-away list: it says nothing about the door, so the source's own counters stay. */
  addedByHand?: boolean
  /** Asked just before the email: a flood on a public page sends one summary instead of one email per request. */
  mayEmail?: () => Promise<'each' | 'summary' | 'none'>
}

/** Everything about the lead before it is saved. `nextTurn` replaces the real turn pointer (a test must not use up anyone's turn). */
async function prepareLead(adminClient: SupabaseClient, { orgId: org_id, routingSettings, leadSource, body }: InboundLead, opts: LeadOptions, nextTurn?: NextInRotation) {
  const fields = readLeadFields(body, leadSource?.field_mapping, leadSource?.name)
  const { fullName, phone, email, fullAddress, source, service_type, leadNotes } = fields

  // Owner = the company's routing (one person, take turns, or by service; the source may have its own), then the source's
  // person, the company's lead owner and its longest-standing active admin — each only if an ACTIVE user of THIS company.
  // The same person gets the bell and the email.
  // The structured service is stored only when it is one of the source's choices (else the company's); the free text stays
  // in the notes line and raw_payload.
  const sourceChoices = readServiceOptions(leadSource?.service_options)
  const serviceChoices = sourceChoices.length ? sourceChoices : await loadCompanyServiceChoices(adminClient, org_id).catch(() => [] as string[])
  const serviceRequested = matchServiceChoice(service_type, serviceChoices)
  // The work category: what the form sent when it is one of the company's turned-on categories (slug or label), else the
  // source's default. Free text never lands in the column. Category routing reads it.
  const categoryList = await loadOrgCategories(adminClient, org_id).catch(() => [])
  const category = matchLeadCategory(categoryList, body.category ?? body.work_category ?? body.workCategory) ?? matchLeadCategory(categoryList, leadSource?.default_category)
  const owner = await resolveLeadOwner(adminClient, org_id, routingSettings, leadSource, serviceRequested, category, undefined, nextTurn)
  const ownerUserId: string | null = owner?.id ?? null

  const campaignId = await resolveCampaignId(
    adminClient,
    org_id,
    body,
    leadSource?.default_campaign_id || null
  )

  // Build lead data - only include fields that exist
  const leadData: Record<string, any> = {
    org_id,
    owner_user_id: ownerUserId,
    homeowner_name: fullName || null,
    phone: phone || null,
    email: email || null,
    address_text: fullAddress || null,
    source: source || 'web',
    status: 'new',
    notes: leadNotes.trim() || null,
    service_requested: serviceRequested,
    ...(category ? { category } : {}),
    lead_source_id: leadSource?.id || null,
    campaign_id: campaignId,
    source_type: leadSource?.source_type || null,
    external_lead_id: body.external_lead_id || body.externalLeadId || body.id || null,
    raw_payload: body,
    ...(opts.utmSource ? { utm_source: opts.utmSource } : {}),
    ...(opts.externalLeadId ? { external_lead_id: opts.externalLeadId } : {}),
  }
  return { fields, leadData, owner }
}

/** On `leads.external_lead_id` of a turned-away person added by hand. */
export const HAND_ADDED_ID_PREFIX = 'turned-away:'

/** The lead IS saved, and something after it failed: never "could not be saved", and never a reason to make it again. */
export class LeadSavedError extends Error {
  constructor(readonly leadId: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : 'failed after the lead was saved')
  }
}

/** One lead per company and sender's id (idx_leads_org_external_lead_id_unique): this one is already here, usually a sender trying again. */
const isSameLeadAgain = (error: { code?: string; message?: string }) => error.code === '23505' && /external_lead_id/.test(error.message ?? '')

/** Save a lead from outside, hand it to its owner, and tell them (bell and email). */
export async function createInboundLead(adminClient: SupabaseClient, input: InboundLead, opts: LeadOptions = {}): Promise<{ ok: true; leadId: string } | { ok: false; error: string; /** Refused because a lead with this id (the value) is already saved. */ alreadyHere?: string }> {
  const { orgId: org_id, leadSource } = input
  const { fields, leadData, owner } = await prepareLead(adminClient, input, opts)
  const { fullName, phone, email } = fields
  const ownerUserId: string | null = owner?.id ?? null

  const { lead, error: leadError } = await insertLeadWithSchemaFallback(adminClient, leadData)

  if (leadError) {
    console.error('Lead creation error:', leadError?.code, leadError?.message)
    return { ok: false, error: 'Failed to create lead', ...(isSameLeadAgain(leadError) ? { alreadyHere: String(leadData.external_lead_id) } : {}) }
  }

  if (!lead) {
    return { ok: false, error: 'Failed to create lead: Unknown error' }
  }

  try {
    if (leadSource && !opts.addedByHand) {
      try {
        const { data: sourceStats } = await adminClient
          .from('lead_sources')
          .select('total_leads_received')
          .eq('org_id', org_id)
          .eq('id', leadSource.id)
          .single()

        await adminClient
          .from('lead_sources')
          .update({
            total_leads_received: Number(sourceStats?.total_leads_received || 0) + 1,
            last_lead_at: new Date().toISOString(),
          })
          .eq('org_id', org_id)
          .eq('id', leadSource.id)
      } catch (sourceUpdateError) {
        console.log('Could not update lead source stats:', sourceUpdateError)
      }
    }

    await syncCampaignLeadTotal(adminClient, org_id, leadData.campaign_id)

    // Create an activity for the new lead (use 'note' type which is valid in the enum)
    try {
      await adminClient.from('activities').insert({
        org_id,
        lead_id: lead.id,
        user_id: ownerUserId,
        type: 'note',
        body: `New web lead received: ${fullName || 'Unknown'}`,
      })
    } catch (activityError) {
      console.log('Could not create activity:', activityError)
      // Non-critical, continue
    }

    // Bell notification for the assigned user (non-blocking). It used to write
    // non-existent `user_id`/`read` columns, so it never landed.
    if (ownerUserId) {
      const { error: notifyError } = await insertNewLeadBell(adminClient, {
        orgId: org_id,
        userId: ownerUserId,
        leadId: lead.id,
        title: 'New Web Lead',
        body: `New lead from website: ${fullName || 'Unknown'} - ${phone || email || 'No contact info'}`,
      })
      if (notifyError) {
        console.error('Web lead notification insert failed:', notifyError)
      }
    }

    console.log('Lead created successfully:', lead.id)

    // Email the lead's owner (same company, active). It used to go to one hardcoded ARX inbox for every company.
    if (owner?.email) try {
      const how = opts.mayEmail ? await opts.mayEmail() : 'each'
      if (how === 'each') await sendNewLeadEmail(org_id, owner.email, fields, `/leads/${lead.id}`)
      if (how === 'summary') await sendManyLeadsEmail(org_id, owner.email, String(fields.source))
    } catch (emailError) {
      // Non-blocking: lead intake should still succeed if email fails.
      console.error('Failed to send inbound lead notification email:', emailError)
    }
  } catch (e) {
    throw new LeadSavedError(lead.id, e)
  }

  return { ok: true, leadId: lead.id }
}

async function sendNewLeadEmail(org_id: string, to: string, fields: ReturnType<typeof readLeadFields>, path: string, subjectPrefix = '') {
  const { fullName, phone, fullAddress, source } = fields
  const appUrl = await orgAppUrl(org_id)
  const leadUrl = `${appUrl}${path}`
  const sourceLabel = String(source || 'web')
  const h = (v: unknown, fallback: string) => escapeHtml(String(v || fallback))

  const transporter = getMailTransport(org_id)
  await transporter.sendMail({
    from: await getCrmEmailFrom(org_id),
    to,
    subject: `${subjectPrefix}${sourceLabel} (inbound lead)`,
    text: `A new inbound lead was created.\n\nSource: ${sourceLabel}\nLead Name: ${fullName || 'Unknown'}\nAddress: ${fullAddress || 'TBD'}\nPhone: ${phone || 'N/A'}\nLead URL: ${leadUrl}`,
    html: `
          <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 20px;">
            <h2 style="margin: 0 0 12px; color: #111827;">New Inbound Lead</h2>
            <p style="color: #374151; margin: 0 0 10px;"><strong>Source:</strong> ${h(sourceLabel, 'web')}</p>
            <p style="color: #374151; margin: 0 0 6px;"><strong>Lead Name:</strong> ${h(fullName, 'Unknown')}</p>
            <p style="color: #374151; margin: 0 0 6px;"><strong>Address:</strong> ${h(fullAddress, 'TBD')}</p>
            <p style="color: #374151; margin: 0 0 10px;"><strong>Phone:</strong> ${h(phone, 'N/A')}</p>
            <p style="margin: 0;">
              <a href="${escapeHtml(leadUrl)}" style="color: #4f46e5; text-decoration: none;">Open lead in CRM</a>
            </p>
          </div>
        `,
  })
}

/** Many requests in one hour: this one email instead of one each. */
async function sendManyLeadsEmail(org_id: string, to: string, sourceLabel: string) {
  const url = `${await orgAppUrl(org_id)}/leads`
  const line = 'Many requests are coming in this hour, so we stopped emailing you about each one. They are all saved in Leads.'
  await getMailTransport(org_id).sendMail({
    from: await getCrmEmailFrom(org_id),
    to,
    subject: `${sourceLabel}: many new requests`,
    text: `${line}\n\n${url}`,
    html: `<div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 20px; color: #111827;"><p style="margin: 0 0 12px;">${line}</p><p style="margin: 0;"><a href="${escapeHtml(url)}" style="color: #4f46e5;">Open Leads</a></p></div>`,
  })
}

/* ---- "Send a test" ---- */

export const TEST_LEAD_NAME = 'Test request (removes itself)'
export const TEST_LEAD_ID_PREFIX = 'capitol-test:'

export type LeadTest = {
  saved: boolean
  removed: boolean
  email: 'sent' | 'failed' | 'no_address'
  /** Who a real lead goes to; `turns` = how many people take turns. */
  goesTo: { name: string | null; turns: number }
}

/**
 * The same steps as a real lead (fields, service, owner, save, email), with what counts left out: it names no lead source or
 * campaign (so it is in none of their numbers), moves nobody's turn, rings no bell, writes no history, emails only the
 * person testing, and the row is deleted at once. `removeLeftoverTestLeads` takes away one whose delete failed.
 */
export async function runLeadTest(adminClient: SupabaseClient, input: Omit<InboundLead, 'body'>, tester: CompanyRecipient): Promise<LeadTest> {
  let turns = 0
  const body = { name: TEST_LEAD_NAME, message: 'This is a test. It is not a customer.' }
  const { fields, leadData, owner } = await prepareLead(adminClient, { ...input, body }, { externalLeadId: `${TEST_LEAD_ID_PREFIX}${crypto.randomUUID()}` }, async (_scope, ids) => {
    turns = ids.length
    return ids[0] ?? null
  })
  const row = { ...leadData, owner_user_id: tester.id, lead_source_id: null, campaign_id: null }
  const { lead, error } = await insertLeadWithSchemaFallback(adminClient, row)
  if (error || !lead) {
    console.error('Lead test did not save:', error?.code, error?.message)
    return { saved: false, removed: true, email: 'no_address', goesTo: { name: null, turns } }
  }
  const { data: gone, error: deleteError } = await adminClient.from('leads').delete().eq('org_id', input.orgId).eq('id', lead.id).select('id')
  if (deleteError) console.error('Lead test was not removed (the hourly job will):', deleteError.code, deleteError.message)
  let email: LeadTest['email'] = 'no_address'
  if (tester.email) {
    email = await sendNewLeadEmail(input.orgId, tester.email, fields, '/admin/campaigns?tab=website', 'Test: ').then(() => 'sent' as const, (e) => {
      console.error('Lead test email failed:', e)
      return 'failed' as const
    })
  }
  const { data: person } = owner ? await adminClient.from('users').select('full_name').eq('org_id', input.orgId).eq('id', owner.id).maybeSingle() : { data: null }
  return { saved: true, removed: !deleteError && (gone?.length ?? 0) > 0, email, goesTo: { name: ((person as { full_name?: string | null } | null)?.full_name ?? '').trim() || null, turns } }
}

/** Hourly: a test whose delete failed. Both the name and the id must be ours, so a real lead can never match. */
export async function removeLeftoverTestLeads(adminClient: SupabaseClient, orgId: string): Promise<void> {
  const { error } = await adminClient.from('leads').delete().eq('org_id', orgId).eq('homeowner_name', TEST_LEAD_NAME).like('external_lead_id', `${TEST_LEAD_ID_PREFIX}%`).is('lead_source_id', null)
  if (error) console.error('Lead test clean-up failed:', orgId, error.code, error.message)
}
