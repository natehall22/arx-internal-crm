import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { profileAllowedOnThisDeployment } from '@/lib/auth'
import { deploymentOrgId } from '@/lib/company-host'
import { getRequestHostFence } from '@/lib/company-host-server'
import { createServiceClient } from '@/lib/supabase/service'
import type { TurnedAwayReason } from '@/lib/lead-doors'
import { companiesNamed, findOldLink, idBelongsToSomeoneElse, recordTurnedAway, websiteOf } from '@/lib/lead-doors-db'
import { LEAD_FORM_HONEYPOT_FIELD } from '@/lib/lead-intake'
import { LeadSavedError, checkLeadForm, createInboundLead, type LeadSourceConfig } from '@/lib/lead-intake-create'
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A post with no link we know. Whose is it? In order: a link that was replaced or deleted, the company address it was sent to, the
 * company it names itself (`org_id`: how a website set up before 2026-11-07 posts, and how one company's forms failed for weeks
 * unseen). Two answers that disagree, or a lookup that failed, is nobody's: a company must never see another company's customer.
 * None of these lets the post in.
 */
async function recordUnknownLink(request: NextRequest, token: string | null, body: any): Promise<void> {
  try {
    const admin = createServiceClient()
    const ip = clientIpFromRequest(request)
    const fence = await getRequestHostFence()
    if (fence.kind === 'closed') return
    const named = companiesNamed(body)
    const old = token ? await findOldLink(admin, token) : null
    if (old) {
      if (profileAllowedOnThisDeployment(old.orgId) && (fence.kind === 'open' || fence.orgId === old.orgId)) await recordTurnedAway(admin, { ...old, reason: 'old_link', body, ip })
      return
    }
    const claimed = fence.kind === 'org' ? fence.orgId : named[0]
    if (!claimed || !UUID_RE.test(claimed) || named.some((c) => c !== claimed.toLowerCase())) return
    const { data, error } = await admin.from('orgs').select('id').eq('id', claimed).maybeSingle()
    if (error || !data) return
    const sentFrom = websiteOf(request.headers.get('origin')) ?? websiteOf(request.headers.get('referer'))
    await recordTurnedAway(admin, { orgId: (data as { id: string }).id, source: null, reason: 'unknown_link', body, ip, sentFrom })
  } catch (e) {
    console.error('Lead webhook: could not note an unknown link:', e instanceof Error ? e.message : 'unknown')
  }
}

/** A post that is not JSON: many website tools send ordinary form fields. Still refused, but the person is not lost. */
async function recordUnreadable(copy: Request, token: string | null): Promise<void> {
  try {
    if (!token || !(copy.headers.get('content-type') ?? '').includes('form') || Number(copy.headers.get('content-length') ?? 0) > 100_000) return
    const admin = createServiceClient()
    const { data } = await admin.from('lead_sources').select(LEAD_SOURCE_COLUMNS).eq('webhook_token', token).maybeSingle()
    const source = data as LeadSourceConfig | null
    if (!source || !profileAllowedOnThisDeployment(source.org_id)) return
    const fields = Object.fromEntries(Array.from((await copy.formData()).entries()).filter(([, v]) => typeof v === 'string'))
    await recordTurnedAway(admin, { orgId: source.org_id, source, reason: 'bad_format', body: fields, mapping: source.field_mapping, ip: clientIpFromRequest(copy) })
  } catch (e) {
    console.error('Lead webhook: could not note an unreadable post:', e instanceof Error ? e.message : 'unknown')
  }
}

// POST - Create a new lead from external source
export async function POST(request: NextRequest) {
  console.log('=== Webhook Lead Request ===')
  const origin = request.headers.get('origin')
  const cors = corsHeaders(origin)
  const sourceToken = request.headers.get('x-webhook-token') || request.nextUrl.searchParams.get('token')
  // What is known so far, for writing down a post that does not get in (lib/lead-doors-db.ts). It never changes the answer.
  let body: any
  let door: { orgId: string; source: LeadSourceConfig | null } | null = null
  const turnedAway = (reason: TurnedAwayReason) =>
    door
      ? recordTurnedAway(createServiceClient(), { orgId: door.orgId, source: door.source, reason, body, mapping: door.source?.field_mapping, ip: clientIpFromRequest(request) })
      : Promise.resolve({ kept: false })

  try {
    const copy = request.clone()
    try {
      body = await request.json()
      // Never log the payload itself: it carries names, phones, emails and addresses (security audit M2).
      console.log('Lead webhook payload received, field count:', body && typeof body === 'object' ? Object.keys(body).length : 0)
    } catch (parseError) {
      console.error('Failed to parse JSON body:', parseError instanceof Error ? parseError.message : 'unknown')
      await recordUnreadable(copy, sourceToken)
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
    let leadSource: LeadSourceConfig | null = null
    if (sourceToken) {
      const { data, error } = await adminClient
        .from('lead_sources')
        .select(LEAD_SOURCE_COLUMNS)
        .eq('webhook_token', sourceToken)
        .single()

      if (error || !data) {
        console.error('Invalid lead source token:', error?.code ?? 'not found')
        if (!error || error.code === 'PGRST116') await recordUnknownLink(request, sourceToken, body)
        return NextResponse.json({ error: 'Invalid webhook token' }, { status: 401, headers: cors })
      }

      if (!data.webhook_enabled || !data.is_active) {
        console.error('Lead source webhook is disabled:', data.id)
        if (profileAllowedOnThisDeployment(data.org_id)) {
          door = { orgId: data.org_id, source: data as LeadSourceConfig }
          await turnedAway('off')
        }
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
        await recordUnknownLink(request, null, body)
        return NextResponse.json({ error: shared.error }, { status: shared.status, headers: cors })
      }
      org_id = shared.orgId
    }

    door = { orgId: org_id, source: leadSource }

    // Verify org exists
    const { data: org, error: orgError } = await adminClient
      .from('orgs')
      .select('id, settings')
      .eq('id', org_id)
      .single()

    if (orgError || !org) {
      console.error('Org lookup error:', org_id, orgError)
      await turnedAway('save_failed')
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
        door = { orgId: org_id, source: leadSource }
      }
    }

    // Website form posts. A source marked `public_form` (its token sits in a public web page) ALWAYS gets the honeypot, the
    // required fields and the database-backed rate limit; the copy-paste snippet sends the hidden honeypot even when empty,
    // so a post without it is not from the snippet. Server-to-server sources (no `public_form`, no honeypot field) are
    // not limited or changed.
    const isPublicSource = leadSource?.public_form === true
    const isFormPost = isPublicSource || LEAD_FORM_HONEYPOT_FIELD in body
    if (isFormPost) {
      const check = await checkLeadForm(adminClient, {
        body,
        sourceId: leadSource?.id ?? org_id,
        dailyCap: leadSource?.form_daily_cap,
        needsTrap: isPublicSource,
        ip: clientIpFromRequest(request),
      })
      if (!check.ok) {
        // A bot filled the hidden field: look like success, write nothing.
        if (check.why === 'robot') return NextResponse.json({ success: true, message: LEAD_FORM_TEXT.success }, { headers: cors })
        await turnedAway(check.why)
        if (check.why === 'no_trap') return NextResponse.json({ error: LEAD_FORM_TEXT.error }, { status: 400, headers: cors })
        if (!('retryAfterSec' in check)) return NextResponse.json({ error: LEAD_FORM_TEXT.missing }, { status: 400, headers: cors })
        return NextResponse.json({ error: LEAD_FORM_TEXT.tooMany }, { status: 429, headers: { ...cors, 'Retry-After': String(check.retryAfterSec) } })
      }
    }

    const made = await createInboundLead(adminClient, { orgId: org_id, routingSettings: org.settings, leadSource, body })
    if (!made.ok) {
      // The same id again is a sender trying again, unless the lead with that id is somebody else.
      if (!made.alreadyHere) await turnedAway('save_failed')
      else if (await idBelongsToSomeoneElse(adminClient, { orgId: org_id, externalId: made.alreadyHere, body, mapping: leadSource?.field_mapping })) await turnedAway('same_id')
      return NextResponse.json({ error: made.error }, { status: 500, headers: cors })
    }

    return NextResponse.json({
      success: true,
      lead_id: made.leadId,
      message: 'Lead created successfully'
    }, { headers: cors })
  } catch (error) {
    console.error('Webhook error:', error)
    if (!(error instanceof LeadSavedError)) await turnedAway('save_failed')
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
