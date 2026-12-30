import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { randomBytes } from 'crypto'
import { createServiceClient } from '@/lib/supabase/service'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { canEditLeadIntake, parseServiceOptions } from '@/lib/lead-intake'
import { dayWords } from '@/lib/lead-doors'
import { doorLeads, rememberOldLink } from '@/lib/lead-doors-db'
import { mapLimit } from '@/lib/map-limit'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { requestPageSourceId } from '@/lib/request-page'

/**
 * Lead sources are written and read with the SERVICE client in this route only (security batch S3, migration 202612220237 drops every
 * member write policy and leaves the table readable through the API by owners / admins only). This route is the gate:
 *   - who may manage them: admins, owners (canEditLeadIntake) and regional managers (the route's old role list);
 *   - the webhook token (anyone holding it can post leads) is returned and regenerated only for admins / owners.
 * Every query is pinned to the caller's company.
 */
type Profile = { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null }
function mayManageLeadSources(profile: Profile): boolean {
  return canEditLeadIntake(profile) || String(profile.role || '').toLowerCase() === 'regional_manager'
}
function maySeeWebhookToken(profile: Profile): boolean {
  return canEditLeadIntake(profile)
}

/** The lead source behind the company's request page: its switch is the page's switch, and its link is never used or shown. */
async function requestPageSource(orgId: string): Promise<string | null> {
  const { data } = await createServiceClient().from('orgs').select('settings').eq('id', orgId).maybeSingle()
  return requestPageSourceId((data as { settings?: unknown } | null)?.settings)
}

/** Webhook leads go to the source's campaign and auto-assignee: both must be this company's. */
function foreignLeadSourceRef(orgId: string, campaignId: unknown, assigneeId: unknown) {
  return firstForeignRef(createServiceClient(), orgId, {
    default_campaign_id: ['campaigns', campaignId],
    auto_assign_user_id: ['users', assigneeId],
  })
}

// GET - List all lead sources
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!mayManageLeadSources(profile)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const supabase = createServiceClient()

  const { data: leadSources, error } = await supabase
    .from('lead_sources')
    .select(`
      *,
      campaigns (id, name),
      auto_assign_user:users!lead_sources_auto_assign_user_id_fkey (id, full_name, email)
    `)
    .eq('org_id', profile.org_id)
    .order('name')

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const showToken = maySeeWebhookToken(profile)
  const pageSource = await requestPageSource(profile.org_id)
  // How many and when, from the leads themselves: the same answer as Connect your website. Null = could not be read, never 0.
  const zone = await loadOrgTimeZone(supabase, profile.org_id)
  const withLeads = await mapLimit((leadSources ?? []) as Array<Record<string, unknown>>, 4, async (s) => {
    const leads = await doorLeads(supabase, profile.org_id, String(s.id)).catch((e) => {
      console.error('lead sources: leads not counted', { orgId: profile.org_id, message: (e as { message?: string })?.message })
      return null
    })
    return { ...s, leads_count: leads?.count ?? null, last_lead_day: leads?.times[0] ? dayWords(leads.times[0], zone) : null }
  })
  return NextResponse.json({
    leadSources: withLeads.map((s: Record<string, unknown>) => (s.id === pageSource ? { ...s, webhook_token: null, request_page: true } : showToken ? s : { ...s, webhook_token: null })),
  })
}

// POST - Create a new lead source
export async function POST(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!mayManageLeadSources(profile)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const supabase = createServiceClient()

  const body = await request.json()
  const {
    name,
    source_type,
    default_campaign_id,
    field_mapping,
    auto_assign_user_id,
  } = body

  if (!name?.trim()) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  }

  if (!source_type) {
    return NextResponse.json({ error: 'Source type is required' }, { status: 400 })
  }
  if (await foreignLeadSourceRef(profile.org_id, default_campaign_id, auto_assign_user_id)) {
    return NextResponse.json({ error: 'Campaign or assignee not found' }, { status: 400 })
  }
  const services = body.service_options === undefined ? null : parseServiceOptions(body.service_options)
  if (services && 'error' in services) return NextResponse.json({ error: services.error }, { status: 400 })

  const { data: leadSource, error } = await supabase
    .from('lead_sources')
    .insert({
      org_id: profile.org_id,
      name: name.trim(),
      source_type,
      default_campaign_id: default_campaign_id || null,
      field_mapping: field_mapping || null,
      auto_assign_user_id: auto_assign_user_id || null,
      ...(services ? { service_options: services.options.length ? services.options : null } : {}),
      ...(body.public_form === true ? { public_form: true } : {}),
    })
    .select()
    .single()

  if (error) {
    if (error.message.includes('duplicate')) {
      return NextResponse.json({ error: 'A lead source with this name already exists' }, { status: 400 })
    }
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ leadSource: maySeeWebhookToken(profile) ? leadSource : { ...leadSource, webhook_token: null } })
}

// PUT - Update a lead source
export async function PUT(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!mayManageLeadSources(profile)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const supabase = createServiceClient()

  const body = await request.json()
  const { id } = body

  if (!id) {
    return NextResponse.json({ error: 'Lead source ID is required' }, { status: 400 })
  }

  // Verify lead source belongs to org
  const { data: existing } = await supabase
    .from('lead_sources')
    .select('id')
    .eq('id', id)
    .eq('org_id', profile.org_id)
    .single()

  if (!existing) {
    return NextResponse.json({ error: 'Lead source not found' }, { status: 404 })
  }

  if (await foreignLeadSourceRef(profile.org_id, body.default_campaign_id, body.auto_assign_user_id)) {
    return NextResponse.json({ error: 'Campaign or assignee not found' }, { status: 400 })
  }

  // Turning the request page on or off is for admins and owners, from here too; it never takes webhook posts.
  const isRequestPage = (await requestPageSource(profile.org_id)) === id
  if (isRequestPage && body.is_active !== undefined && !canEditLeadIntake(profile)) {
    return NextResponse.json({ error: 'Only admins and owners can turn the request page on or off' }, { status: 403 })
  }

  const services = body.service_options === undefined ? null : parseServiceOptions(body.service_options)
  if (services && 'error' in services) return NextResponse.json({ error: services.error }, { status: 400 })

  const { error } = await supabase
    .from('lead_sources')
    .update({
      ...(services ? { service_options: services.options.length ? services.options : null } : {}),
      name: typeof body.name === 'string' ? body.name.trim() : undefined,
      source_type: body.source_type,
      // Only what the request names: "Disable" sends just the switch, and used to wipe the campaign, the person and the field names.
      default_campaign_id: 'default_campaign_id' in body ? body.default_campaign_id || null : undefined,
      field_mapping: 'field_mapping' in body ? body.field_mapping || null : undefined,
      auto_assign_user_id: 'auto_assign_user_id' in body ? body.auto_assign_user_id || null : undefined,
      webhook_enabled: isRequestPage ? undefined : body.webhook_enabled,
      is_active: body.is_active,
    })
    .eq('id', id)
    .eq('org_id', profile.org_id)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}

// PATCH - the website-form switch and its daily cap (a partial update: PUT replaces every field)
export async function PATCH(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!mayManageLeadSources(profile)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const body = await request.json().catch(() => ({}))
  if (typeof body.id !== 'string' || !body.id) return NextResponse.json({ error: 'Lead source ID is required' }, { status: 400 })
  const patch: { public_form?: boolean; form_daily_cap?: number | null; webhook_token?: string } = {}
  // A new webhook token (the old one stops working at once): admins / owners only, made here, never sent by the browser.
  if (body.regenerate_token === true) {
    if (!maySeeWebhookToken(profile)) return NextResponse.json({ error: 'Only admins and owners can change the webhook link' }, { status: 403 })
    patch.webhook_token = randomBytes(32).toString('hex')
  }
  if (body.public_form !== undefined) {
    if (typeof body.public_form !== 'boolean') return NextResponse.json({ error: 'public_form must be true or false' }, { status: 400 })
    patch.public_form = body.public_form
  }
  if (body.form_daily_cap !== undefined) {
    const cap = body.form_daily_cap === null || body.form_daily_cap === '' ? null : Number(body.form_daily_cap)
    if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > 100000)) {
      return NextResponse.json({ error: 'The daily limit must be a whole number from 1 to 100000' }, { status: 400 })
    }
    patch.form_daily_cap = cap
  }
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const admin = createServiceClient()
  if (patch.webhook_token) {
    // So a website still using the old link can be named (hash only).
    const { data: before } = await admin.from('lead_sources').select('id, name, webhook_token').eq('id', body.id).eq('org_id', profile.org_id).maybeSingle()
    if (before) await rememberOldLink(admin, profile.org_id, before as { id: string; name: string; webhook_token: string | null })
  }
  const { data, error } = await admin.from('lead_sources').update(patch).eq('id', body.id).eq('org_id', profile.org_id).select('id')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data?.length) return NextResponse.json({ error: 'Lead source not found' }, { status: 404 })
  return NextResponse.json({ success: true })
}

// DELETE - Delete a lead source
export async function DELETE(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!mayManageLeadSources(profile)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const supabase = createServiceClient()

  const sourceId = request.nextUrl.searchParams.get('id')
  if (!sourceId) {
    return NextResponse.json({ error: 'Lead source ID is required' }, { status: 400 })
  }

  // Verify lead source belongs to org
  const { data: existing } = await supabase
    .from('lead_sources')
    .select('id, name, webhook_token')
    .eq('id', sourceId)
    .eq('org_id', profile.org_id)
    .single()

  if (!existing) {
    return NextResponse.json({ error: 'Lead source not found' }, { status: 404 })
  }

  if ((await requestPageSource(profile.org_id)) === sourceId && !canEditLeadIntake(profile)) {
    return NextResponse.json({ error: 'Only admins and owners can turn the request page on or off' }, { status: 403 })
  }

  await rememberOldLink(supabase, profile.org_id, existing as { id: string; name: string; webhook_token: string | null })
  const { error } = await supabase
    .from('lead_sources')
    .delete()
    .eq('id', sourceId)
    .eq('org_id', profile.org_id)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
