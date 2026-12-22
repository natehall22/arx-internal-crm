import { NextRequest, NextResponse } from 'next/server'
import { getMailTransport } from '@/lib/setter-email'
import { orgAppUrl } from '@/lib/company-links'
import { timingSafeEqual } from 'node:crypto'
import { profileAllowedOnThisDeployment } from '@/lib/auth'
import { deploymentOrgId } from '@/lib/company-host'
import { escapeHtml } from '@/lib/html'
import { getCrmEmailFrom } from '@/lib/crm-email-from'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgCategories, matchLeadCategory } from '@/lib/categories-db'
import { insertNewLeadBell, loadCompanyServiceChoices, resolveLeadOwner, takeLeadFormAttempt } from '@/lib/lead-intake-db'
import { LEAD_FORM_HONEYPOT_FIELD, matchServiceChoice, readServiceOptions } from '@/lib/lead-intake'
import { LEAD_FORM_TEXT } from '@/lib/lead-form-snippet'
import { clientIpFromRequest } from '@/lib/public-estimate-rate-limit'

export const dynamic = 'force-dynamic'

const ALLOWED_ORIGINS = [
  'https://arxroofing.com',
  'https://www.arxroofing.com',
  'http://localhost:3000',
  'http://localhost:3001',
]

/**
 * Any company's own website may post here from the browser: the request is authorised by the lead source token
 * (or the shared key), never by cookies, and no `Allow-Credentials` is sent — so the browser origin is not a
 * security boundary and an allow-list of one company's domains only blocked every other company's site.
 */
function corsHeaders(origin: string | null) {
  const allowed = origin && (ALLOWED_ORIGINS.includes(origin) || /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key, x-webhook-token',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

// Handle CORS preflight
export async function OPTIONS(request: NextRequest) {
  const origin = request.headers.get('origin')
  return new NextResponse(null, { status: 204, headers: corsHeaders(origin) })
}

// This endpoint receives leads from external sources (websites, forms, etc.)
// It can be called with an API key for authentication


type LeadSourceConfig = {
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

// `*` on purpose: the routing column only exists after migration 202611230020, and a named column that is missing
// would make every token look invalid.
const LEAD_SOURCE_COLUMNS = '*'

function secretMatches(given: string | null | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Which org a request may write to (security audit C5, 2026-11-07). Fails closed:
 * - A lead source token (`?token=` / `x-webhook-token`, `lead_sources.webhook_token`) is the normal way; the org is
 *   the token's org and the body cannot change it.
 * - Without a token, the shared key (`WEBHOOK_SECRET` / `LEADS_WEBHOOK_SECRET`, Bearer or x-api-key) only works on a
 *   copy that sets `DEPLOYMENT_ORG_ID`, and only writes to that org. No key configured → 503; never open.
 */
function resolveSharedKeyOrg(
  providedKey: string | null | undefined,
  bodyOrgId: unknown
): { orgId: string } | { status: 401 | 403 | 503; error: string } {
  const webhookSecret = process.env.WEBHOOK_SECRET || process.env.LEADS_WEBHOOK_SECRET
  const pinnedOrgId = deploymentOrgId()
  if (!webhookSecret || !pinnedOrgId) {
    return { status: 503, error: 'Use a lead source webhook URL (with ?token=) for this endpoint.' }
  }
  if (!secretMatches(providedKey, webhookSecret)) return { status: 401, error: 'Unauthorized' }
  if (bodyOrgId != null && bodyOrgId !== '' && bodyOrgId !== pinnedOrgId) {
    return { status: 403, error: 'org_id does not match this deployment' }
  }
  return { orgId: pinnedOrgId }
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
  adminClient: ReturnType<typeof createServiceClient>,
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

async function insertLeadWithSchemaFallback(adminClient: ReturnType<typeof createServiceClient>, leadData: Record<string, any>) {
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

async function syncCampaignLeadTotal(adminClient: ReturnType<typeof createServiceClient>, orgId: string, campaignId: string | null | undefined) {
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

// POST - Create a new lead from external source
export async function POST(request: NextRequest) {
  console.log('=== Webhook Lead Request ===')
  const origin = request.headers.get('origin')
  const cors = corsHeaders(origin)

  try {
    let body: any
    try {
      body = await request.json()
      // Never log the payload itself: it carries names, phones, emails and addresses (security audit M2).
      console.log('Lead webhook payload received, field count:', body && typeof body === 'object' ? Object.keys(body).length : 0)
    } catch (parseError) {
      console.error('Failed to parse JSON body:', parseError instanceof Error ? parseError.message : 'unknown')
      return NextResponse.json({
        error: 'Invalid JSON in request body'
      }, { status: 400, headers: cors })
    }

    const adminClient = createServiceClient()

    // Check for API key authentication
    const authHeader = request.headers.get('authorization')
    const apiKey = request.headers.get('x-api-key')
    // Header first. `?token=` stays for senders already set up with the URL form, but a token in the URL lands in request
    // logs, so senders should move to the `x-webhook-token` header (security audit M2). The token is never logged here.
    const sourceToken = request.headers.get('x-webhook-token') || request.nextUrl.searchParams.get('token')

    let leadSource: LeadSourceConfig | null = null
    if (sourceToken) {
      const { data, error } = await adminClient
        .from('lead_sources')
        .select(LEAD_SOURCE_COLUMNS)
        .eq('webhook_token', sourceToken)
        .single()

      if (error || !data) {
        console.error('Invalid lead source token:', error?.code ?? 'not found')
        return NextResponse.json({ error: 'Invalid webhook token' }, { status: 401, headers: cors })
      }

      if (!data.webhook_enabled || !data.is_active) {
        console.error('Lead source webhook is disabled:', data.id)
        return NextResponse.json({ error: 'Webhook is disabled for this lead source' }, { status: 403, headers: cors })
      }

      if (!profileAllowedOnThisDeployment(data.org_id)) {
        return NextResponse.json({ error: 'Invalid webhook token' }, { status: 401, headers: cors })
      }

      leadSource = data as LeadSourceConfig
    }

    let org_id: string
    if (leadSource) {
      org_id = leadSource.org_id
    } else {
      const providedKey = authHeader?.replace(/^Bearer\s+/i, '') || apiKey
      const shared = resolveSharedKeyOrg(providedKey, body.org_id ?? body.orgId ?? body.organization_id)
      if ('status' in shared) {
        console.error('Lead webhook rejected:', shared.status)
        return NextResponse.json({ error: shared.error }, { status: shared.status, headers: cors })
      }
      org_id = shared.orgId
    }

    // Verify org exists
    const { data: org, error: orgError } = await adminClient
      .from('orgs')
      .select('id, settings')
      .eq('id', org_id)
      .single()

    if (orgError || !org) {
      console.error('Org lookup error:', org_id, orgError)
      return NextResponse.json({ error: 'Failed to verify organization' }, { status: 500, headers: cors })
    }

    console.log('Found org:', org.id)

    if (!leadSource) {
      const { data: defaultSource, error: defaultSourceError } = await adminClient
        .from('lead_sources')
        .select(LEAD_SOURCE_COLUMNS)
        .eq('org_id', org_id)
        .eq('source_type', 'website')
        .eq('is_active', true)
        .eq('webhook_enabled', true)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()

      if (defaultSourceError) {
        console.log('Could not load default website lead source:', defaultSourceError)
      } else if (defaultSource) {
        leadSource = defaultSource as LeadSourceConfig
      }
    }

    // Website form posts. A source marked `public_form` (its token sits in a public web page) ALWAYS gets the honeypot, the
    // required fields and the database-backed rate limit; the copy-paste snippet sends the hidden honeypot even when empty,
    // so a post without it is not from the snippet. Server-to-server sources (no `public_form`, no honeypot field) are
    // not limited or changed.
    const isPublicSource = leadSource?.public_form === true
    const isFormPost = isPublicSource || LEAD_FORM_HONEYPOT_FIELD in body
    if (isFormPost) {
      const has = (v: unknown) => typeof v === 'string' && v.trim() !== ''
      if (isPublicSource && !(LEAD_FORM_HONEYPOT_FIELD in body)) {
        return NextResponse.json({ error: LEAD_FORM_TEXT.error }, { status: 400, headers: cors })
      }
      if (has(body[LEAD_FORM_HONEYPOT_FIELD])) {
        // A bot filled the hidden field: look like success, write nothing.
        return NextResponse.json({ success: true, message: LEAD_FORM_TEXT.success }, { headers: cors })
      }
      if (!has(body.name) || (!has(body.phone) && !has(body.email))) {
        return NextResponse.json({ error: LEAD_FORM_TEXT.missing }, { status: 400, headers: cors })
      }
      const limit = await takeLeadFormAttempt(adminClient, {
        sourceId: leadSource?.id ?? org_id,
        ip: clientIpFromRequest(request),
        dailyCap: leadSource?.form_daily_cap,
      })
      if (!limit.ok) {
        return NextResponse.json({ error: LEAD_FORM_TEXT.tooMany }, { status: 429, headers: { ...cors, 'Retry-After': String(limit.retryAfterSec) } })
      }
    }

    // Extract contact info - handle many common field name variations
    const fieldMapping = leadSource?.field_mapping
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
    const source = leadSource?.name || body.source || body.lead_source || body.leadSource || 'web'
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
    const owner = await resolveLeadOwner(adminClient, org_id, org.settings, leadSource, serviceRequested, category)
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
    }

    const { lead, error: leadError } = await insertLeadWithSchemaFallback(adminClient, leadData)

    if (leadError) {
      console.error('Lead creation error:', leadError?.code, leadError?.message)
      return NextResponse.json({ error: 'Failed to create lead' }, { status: 500, headers: cors })
    }

    if (!lead) {
      return NextResponse.json({
        error: 'Failed to create lead: Unknown error'
      }, { status: 500, headers: cors })
    }

    if (leadSource) {
      try {
        const { data: sourceStats } = await adminClient
          .from('lead_sources')
          .select('total_leads_received')
          .eq('id', leadSource.id)
          .single()

        await adminClient
          .from('lead_sources')
          .update({
            total_leads_received: Number(sourceStats?.total_leads_received || 0) + 1,
            last_lead_at: new Date().toISOString(),
          })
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
      const appUrl = await orgAppUrl(org_id)
      const leadUrl = `${appUrl}/leads/${lead.id}`
      const sourceLabel = String(source || 'web')
      const h = (v: unknown, fallback: string) => escapeHtml(String(v || fallback))

      const transporter = getMailTransport(org_id)
      await transporter.sendMail({
        from: await getCrmEmailFrom(org_id),
        to: owner.email,
        subject: `${sourceLabel} (inbound lead)`,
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
    } catch (emailError) {
      // Non-blocking: lead intake should still succeed if email fails.
      console.error('Failed to send inbound lead notification email:', emailError)
    }
    
    return NextResponse.json({
      success: true,
      lead_id: lead.id,
      message: 'Lead created successfully'
    }, { headers: cors })
  } catch (error) {
    console.error('Webhook error:', error)
    return NextResponse.json({ error: 'Failed to process lead' }, { status: 500, headers: cors })
  }
}

// GET - Return webhook info and test endpoint
export async function GET(request: NextRequest) {
  return NextResponse.json({
    status: 'active',
    endpoint: '/api/webhooks/leads',
    method: 'POST',
    description: 'Webhook endpoint for receiving leads from external sources',
    authentication: 'Send the lead source token in the x-webhook-token header (Settings > Campaigns & lead sources). The older ?token=... URL form still works but puts the token in request logs; move to the header. A shared Bearer/x-api-key works only on a single-company copy (DEPLOYMENT_ORG_ID) and writes to that company.',
    field_mappings: {
      name: ['name', 'full_name', 'fullName', 'homeowner_name', 'customer_name', 'first_name + last_name'],
      first_name: ['first_name', 'firstName', 'firstname', 'fname', 'given_name'],
      last_name: ['last_name', 'lastName', 'lastname', 'lname', 'family_name', 'surname'],
      phone: ['phone', 'phone_number', 'phoneNumber', 'telephone', 'tel', 'mobile', 'cell'],
      email: ['email', 'email_address', 'emailAddress', 'e_mail'],
      address: ['address', 'address_text', 'full_address', 'street + city + state + zip'],
      street: ['street', 'street_address', 'streetAddress', 'address1', 'address_line_1'],
      city: ['city'],
      state: ['state', 'province', 'region'],
      zip: ['zip', 'zipcode', 'zip_code', 'postal_code', 'postalCode'],
      source: ['source', 'lead_source', 'leadSource'],
      message: ['message', 'comments', 'comment', 'inquiry', 'description', 'notes'],
    },
    example_payloads: {
      with_full_name: {
        name: 'John Smith',
        phone: '555-123-4567',
        email: 'john@example.com',
        address: '123 Main St, City, ST 12345',
        message: 'I need a roof inspection',
      },
      with_separate_names: {
        first_name: 'John',
        last_name: 'Smith',
        phone: '555-123-4567',
        email: 'john@example.com',
        street: '123 Main St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        message: 'I need a roof inspection',
      },
      camelCase_format: {
        firstName: 'John',
        lastName: 'Smith',
        phoneNumber: '555-123-4567',
        emailAddress: 'john@example.com',
        streetAddress: '123 Main St',
        city: 'Springfield',
        state: 'IL',
        postalCode: '62701',
        comments: 'I need a roof inspection',
      }
    }
  })
}
