import { NextRequest, NextResponse } from 'next/server'
import { DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { AGREEMENT_NAME_MAX, AGREEMENT_NAME_MIN, cleanAgreementName, COMPANY_TERMS_SETTINGS_KEY } from '@/lib/org-profile'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { settingsForBrowser } from '@/lib/org-settings-browser'
import { demoLockedFeatureIn, demoRefusalText, isDemoOrg } from '@/lib/demo-org'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { brandPatchFromGeneral, saveBrandSettings, staleDocumentSpellings } from '@/lib/org-brand'
import { isSuperAdmin } from '@/lib/super-admin'
import { reassignOpenCheckups } from '@/lib/checkups'
import { CHECKUPS_ASSIGNEE_KEY, canEditCheckupSettings, parseCheckupPatch } from '@/lib/checkups-settings'
import { canEditJobCatchUpSettings, parseJobCatchUpPatch } from '@/lib/job-catch-up-settings'
import { parseDailyWelcomePatch } from '@/lib/daily-welcome'
import { resolveReviewRedirectUrl } from '@/lib/review-requests'
import { mergeOrgSettings } from '@/lib/org-settings'
import { COLOR_SETTINGS_KEY, parseColorPatch } from '@/lib/color-code'
import { loadOrgEntitlements, ORG_FEATURE_DEFS, ORG_FEATURES_SETTINGS_KEY, parseOrgFeaturesPatch, type OrgFeature } from '@/lib/org-features'
import { MATERIALS_ORDER_SETTINGS_KEY, parseMaterialsOrderPatch } from '@/lib/materials-coverage-overrides'
import { saveSalesTaxSettings } from '@/lib/sales-tax-server'
import { LOOK_SETTINGS_KEY, parseCustomerButtonPatch, parseLookPatch } from '@/lib/company-look'
import { loadOrgTrades } from '@/lib/org-trades'
import { loadOrgCategories } from '@/lib/categories-db'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`
  
  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
    i++
  }
  
  if (chunks.length > 0) {
    try {
      const decoded = decodeURIComponent(chunks.join(''))
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  return null
}

function getAuthClient(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const sessionData = getSessionFromRequest(req)
  
  return {
    client: createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: sessionData?.access_token
        ? { headers: { Authorization: `Bearer ${sessionData.access_token}` } }
        : undefined,
    }),
    accessToken: sessionData?.access_token,
  }
}

// GET - Load settings
export async function GET(request: NextRequest) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile
    const { data: profile } = await adminClient
      .from('users')
      .select('org_id, role, is_super_admin, active')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    // Check admin access - allow admin, regional_manager, sales_manager, and operations
    if (!['admin', 'regional_manager', 'sales_manager', 'operations'].includes(profile.role)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    // Get org data
    const { data: org } = await adminClient
      .from('orgs')
      .select('*')
      .eq('id', profile.org_id)
      .single()

    return NextResponse.json({
      orgId: profile.org_id,
      role: profile.role,
      // brand fields (settings.brand) are editable only by super admins; the page shows them read-only otherwise
      canEditBrand: isSuperAdmin(profile),
      canEditSalesTax: isSuperAdmin(profile),
      org: org ? { ...org, settings: settingsForBrowser(org.settings) } : {},
      settings: settingsForBrowser(org?.settings),
    })
  } catch (error) {
    console.error('Settings API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to load settings' 
    }, { status: 500 })
  }
}

// PATCH - Update settings
export async function PATCH(request: NextRequest) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    const { data: profile } = await adminClient
      .from('users')
      .select('org_id, role, is_super_admin, active')
      .eq('id', user.id)
      .single()

    const body = await request.json()
    const { type, ...data } = body

    // Job catch-up switch + working days: admins / owners only (its own gate, not the managers' list below),
    // written per key so nothing else in settings is touched.
    if (type === 'job_catch_up') {
      if (!profile?.org_id || !canEditJobCatchUpSettings(profile)) return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      const parsed = parseJobCatchUpPatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set)
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true })
    }

    // The company look (lib/company-look.ts): owners (super admins) only, per key under settings.look. Colors only.
    if (type === 'look') {
      if (!profile?.org_id || !isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change the look' }, { status: 403 })
      const parsed = parseLookPatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set, { path: [LOOK_SETTINGS_KEY] })
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true })
    }

    // The button color on customer pages (lib/company-look.ts customerButton). Admins and owners.
    if (type === 'customer_button') {
      if (!profile?.org_id || profile.active === false || !(isSuperAdmin(profile) || profile.role === 'admin' || profile.role === 'owner')) {
        return NextResponse.json({ error: 'Only an admin or owner can change the customer color' }, { status: 403 })
      }
      const parsed = parseCustomerButtonPatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set, { path: [LOOK_SETTINGS_KEY] })
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true })
    }

    // Color coding (lib/color-code.ts): the color a trade or work category wears. Admins and owners, one key per item.
    if (type === 'color_coding') {
      if (!profile?.org_id || profile.active === false || !(isSuperAdmin(profile) || profile.role === 'admin' || profile.role === 'owner')) {
        return NextResponse.json({ error: 'Only an admin or owner can change colors' }, { status: 403 })
      }
      const parsed = parseColorPatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      for (const key of Object.keys(parsed.set)) {
        const [kind, slug] = key.split(':')
        const list: ReadonlyArray<{ slug: string }> = kind === 'trade' ? await loadOrgTrades(adminClient, profile.org_id) : await loadOrgCategories(adminClient, profile.org_id)
        if (!list.some((x) => x.slug === slug)) return NextResponse.json({ error: 'Your company does not have that one' }, { status: 400 })
      }
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set, { path: [COLOR_SETTINGS_KEY], remove: parsed.remove })
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true })
    }

    // Company feature switches (lib/org-features.ts): owners (super admins) only, written per key under settings.features.
    if (type === 'features') {
      if (!profile?.org_id || !isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can turn features on or off' }, { status: 403 })
      const parsed = parseOrgFeaturesPatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      // The plan is set outside the company (lib/org-features.ts, /support → Plans): an owner may switch OFF anything, but
      // can only switch ON what the plan includes. A plan that cannot be read refuses (fails closed).
      if (Object.values(parsed.set).some((v) => v === true)) {
        let plan: Awaited<ReturnType<typeof loadOrgEntitlements>>
        try {
          plan = await loadOrgEntitlements(adminClient, profile.org_id)
        } catch (e) {
          console.error('settings: plan not readable', e)
          return NextResponse.json({ error: 'Could not check your plan. Try again.' }, { status: 503 })
        }
        const notInPlan = (Object.entries(parsed.set) as Array<[OrgFeature, boolean]>).find(([k, v]) => v === true && !plan[k])
        if (notInPlan) return NextResponse.json({ error: `${ORG_FEATURE_DEFS[notInPlan[0]].label} is not in your plan. Contact us to add it.`, code: 'not_in_plan' }, { status: 403 })
      }
      // A demo company can never switch on QuickBooks or AI changes (lib/demo-org.ts).
      const locked = demoLockedFeatureIn(parsed.set)
      if (locked && (await isDemoOrg(adminClient, profile.org_id, { failClosed: true }))) {
        return NextResponse.json({ error: demoRefusalText(locked === 'quickbooks' ? 'quickbooks' : 'ai_writes') }, { status: 409 })
      }
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set, { path: [ORG_FEATURES_SETTINGS_KEY] })
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true })
    }

    // Daily welcome card on/off (lib/daily-welcome.ts): owners (super admins) only, one top-level key.
    if (type === 'daily_welcome') {
      if (!profile?.org_id || !isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change the daily welcome' }, { status: 403 })
      const parsed = parseDailyWelcomePatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set)
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true })
    }

    // The company's own Google review link (lib/review-requests.ts): owners (super admins) only, one top-level key.
    if (type === 'review_link') {
      if (!profile?.org_id || !isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change the review link' }, { status: 403 })
      const raw = typeof data.url === 'string' ? data.url.trim() : null
      const url = raw ? resolveReviewRedirectUrl(raw) : ''
      if (raw === null || url === null) return NextResponse.json({ error: 'Paste the https:// review link from your Google Business Profile' }, { status: 400 })
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, url ? { google_review_url: url } : {}, url ? {} : { remove: ['google_review_url'] })
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true, url })
    }

    // The company's name for its main signed agreement (lib/org-profile.ts cleanAgreementName): owners (super admins) only, one
    // flat key under settings.terms. Empty = back to the default ("Installation Agreement"). Only new documents use it.
    if (type === 'agreement_name') {
      if (!profile?.org_id || !isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can rename the agreement' }, { status: 403 })
      const raw = typeof data.name === 'string' ? data.name.replace(/\s+/g, ' ').trim() : null
      if (raw === null) return NextResponse.json({ error: 'Type a name for your agreement' }, { status: 400 })
      const name = raw && raw !== DEFAULT_AGREEMENT_NAME ? cleanAgreementName(raw) : ''
      if (name === null) {
        return NextResponse.json({ error: `Use ${AGREEMENT_NAME_MIN} to ${AGREEMENT_NAME_MAX} letters, numbers and spaces (& ' - . , ( ) are fine too)` }, { status: 400 })
      }
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, name ? { agreement: name } : {}, { path: [COMPANY_TERMS_SETTINGS_KEY], remove: name ? [] : ['agreement'] })
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true, name: name || DEFAULT_AGREEMENT_NAME })
    }

    // Sales tax rates / default / on-off (lib/sales-tax.ts): owners (super admins) only, written per key under settings.salesTax.
    if (type === 'salesTax') {
      if (!profile?.org_id || !isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change sales tax' }, { status: 403 })
      const { error, value } = await saveSalesTaxSettings(adminClient, profile.org_id, data.salesTax)
      if (error) return NextResponse.json({ error }, { status: 400 })
      return NextResponse.json({ success: true, salesTax: value })
    }

    // Customer checkup schedule + who it's assigned to: same gate and per-key write as job catch-up.
    if (type === 'checkups') {
      if (!profile?.org_id || !canEditCheckupSettings(profile)) return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      const parsed = parseCheckupPatch(data)
      if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
      const assignee = parsed.set[CHECKUPS_ASSIGNEE_KEY]
      if (typeof assignee === 'string') {
        const { data: u } = await adminClient.from('users').select('id').eq('id', assignee).eq('org_id', profile.org_id).eq('active', true).maybeSingle()
        if (!u) return NextResponse.json({ error: 'That person is not an active user in this company' }, { status: 400 })
      }
      const { error } = await mergeOrgSettings(adminClient, profile.org_id, parsed.set)
      if (error) return NextResponse.json({ error }, { status: 400 })
      if (CHECKUPS_ASSIGNEE_KEY in parsed.set) {
        await reassignOpenCheckups(adminClient, profile.org_id, (assignee as string | null) ?? null).catch((e) => console.error('checkups: reassign failed', e))
      }
      return NextResponse.json({ success: true })
    }

    if (!profile?.org_id || !['admin', 'regional_manager', 'sales_manager'].includes(profile.role)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    // Get current org data
    const { data: org } = await adminClient
      .from('orgs')
      .select('settings')
      .eq('id', profile.org_id)
      .single()

    const currentSettings = org?.settings || {}

    if (type === 'general') {
      // Brand fields (settings.brand, lib/org-brand): only super admins may change them; anyone else's brand_*
      // keys are ignored and the rest of the save goes ahead. Written after the columns, touching only the
      // keys sent (the page sends a brand field only when the user changed it).
      const sentBrand = isSuperAdmin(profile) ? brandPatchFromGeneral(data) : null
      // A changed legal name / address also clears its stored contract spelling (settings.brand.document*), whoever saves.
      const { data: addressRow } = await adminClient.from('orgs').select('address').eq('id', profile.org_id).maybeSingle()
      const stale = staleDocumentSpellings(sentBrand, data.company_address, addressRow?.address)
      const brandPatch = sentBrand || stale ? { ...stale, ...sentBrand } : null
      const saveBrand = async () => {
        if (!brandPatch) return NextResponse.json({ success: true })
        const { error: brandError } = await saveBrandSettings(adminClient, profile.org_id, brandPatch)
        if (brandError) return NextResponse.json({ error: brandError }, { status: 400 })
        return NextResponse.json({ success: true })
      }

      // Try to update org-level fields directly first
      // If columns don't exist, fall back to storing in settings JSONB
      const orgUpdate: Record<string, any> = {
        name: data.company_name,
      }
      
      // These columns may not exist in older schemas, so we try them
      // and fall back to settings if they fail
      // The company email is part of its identity (From address): only an owner (super admin) may change it.
      const optionalFields: Record<string, unknown> = {
        phone: data.company_phone,
        ...(isSuperAdmin(profile) ? { email: data.company_email } : {}),
        address: data.company_address,
        timezone: data.timezone,
        date_format: data.date_format,
        currency: data.currency,
      }

      // First try with all fields
      let { error } = await adminClient
        .from('orgs')
        .update({ ...orgUpdate, ...optionalFields })
        .eq('id', profile.org_id)

      if (error && error.message.includes('column')) {
        // Columns don't exist, store in settings JSONB instead
        console.log('Org columns not found, storing in settings JSONB')
        const { error: settingsError } = await adminClient
          .from('orgs')
          .update({
            name: data.company_name,
            settings: {
              ...currentSettings,
              company_phone: data.company_phone,
              ...(isSuperAdmin(profile) ? { company_email: data.company_email } : {}),
              company_address: data.company_address,
              timezone: data.timezone,
              date_format: data.date_format,
              currency: data.currency,
            }
          })
          .eq('id', profile.org_id)

        if (settingsError) {
          return NextResponse.json({ error: settingsError.message }, { status: 400 })
        }
        return saveBrand()
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return saveBrand()
    }

    // No generic `type: 'settings'` save (removed 2026-11-13, security sweep #5): it merged ANY key from managers and operations
    // into orgs.settings (a deny-list; e.g. customerPortal, notification_settings). No screen sent it. Every setting is saved by
    // its own named `type` above/below or by its owner route (mergeOrgSettings). An unknown type falls through to 400.

    if (type === 'canvass_dispositions') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            canvass_dispositions: data.dispositions,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'inspection_outcomes') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            inspection_outcomes: data.inspection_outcomes,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'close_outcomes') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            close_outcomes: data.close_outcomes,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'appointment_types') {
      // Sync to appointment_types table first (scheduling routes read the table).
      // Persist orgs.settings JSON only after a successful sync so we don't claim success when the table is empty.
      // Helpers (findInspectionRow / findCloseKindRow) use category 'inspection' vs 'close' only; name distinguishes close kinds.
      if (Array.isArray(data.appointment_types)) {
        if (data.appointment_types.length > 0) {
          const { error: deleteError } = await adminClient
            .from('appointment_types')
            .delete()
            .eq('org_id', profile.org_id)

          if (deleteError) {
            return NextResponse.json(
              { error: `Failed to clear appointment types: ${deleteError.message}` },
              { status: 500 }
            )
          }

          const rows = data.appointment_types.map((t: any, i: number) => {
            const bufferAfter =
              typeof t.buffer_after_minutes === 'number' ? t.buffer_after_minutes : 0
            const category = t.id === 'inspection' ? 'inspection' : 'close'
            return {
              org_id: profile.org_id,
              name: t.name || t.id,
              duration_minutes: typeof t.duration_minutes === 'number' ? t.duration_minutes : 60,
              buffer_after_minutes: bufferAfter,
              color: t.color || '#6366f1',
              description: t.description || null,
              category,
              active: t.active !== false,
              sort_order: i,
            }
          })

          const { error: tableError } = await adminClient.from('appointment_types').insert(rows)

          if (tableError) {
            console.error('appointment_types table sync failed:', tableError.message)
            return NextResponse.json(
              { error: `Failed to sync appointment types: ${tableError.message}` },
              { status: 500 }
            )
          }
        } else {
          const { error: clearError } = await adminClient
            .from('appointment_types')
            .delete()
            .eq('org_id', profile.org_id)

          if (clearError) {
            return NextResponse.json(
              { error: `Failed to clear appointment types: ${clearError.message}` },
              { status: 500 }
            )
          }
        }
      }

      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            appointment_types: data.appointment_types,
          },
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }

      return NextResponse.json({ success: true })
    }

    if (type === 'scheduling') {
      const inspectionFb =
        typeof data.inspection_feedback_buffer_minutes === 'number'
          ? data.inspection_feedback_buffer_minutes
          : 0
      const defaultGap =
        typeof data.default_scheduling_gap_minutes === 'number'
          ? data.default_scheduling_gap_minutes
          : 15

      const { error } = await adminClient
        .from('orgs')
        .update({
          inspection_feedback_buffer_minutes: Math.max(0, inspectionFb),
          default_scheduling_gap_minutes: Math.max(0, defaultGap),
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'commission') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            commission: data.commission,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'measurement_tools') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            external_integrations: data.external_integrations,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'materials_coverage') {
      // Checked first so a bad nail rate refuses the whole save, not half of it.
      const nails = parseMaterialsOrderPatch(data as Record<string, unknown>)
      if (!nails.ok) return NextResponse.json({ error: nails.error }, { status: 400 })
      const parseOptional = (value: unknown): number | null => {
        if (value == null || String(value).trim() === '') return null
        const n = Number(value)
        if (!Number.isFinite(n) || n <= 0) return null
        return n
      }

      const { error } = await adminClient
        .from('orgs')
        .update({
          starter_lf_per_bundle: parseOptional(data.starter_lf_per_bundle),
          cap_lf_per_bundle: parseOptional(data.cap_lf_per_bundle),
          underlayment_sq_per_roll: parseOptional(data.underlayment_sq_per_roll),
          ridge_vent_lf_per_piece: parseOptional(data.ridge_vent_lf_per_piece),
          ridge_vent_end_setback_ft: parseOptional(data.ridge_vent_end_setback_ft),
          ice_water_lf_per_roll: parseOptional(data.ice_water_lf_per_roll),
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      // Nail box rates live in orgs.settings.materialsOrder (per-key merge, never the whole settings object).
      if (Object.keys(nails.set).length > 0 || nails.remove.length > 0) {
        const { error: nailError } = await mergeOrgSettings(adminClient, profile.org_id, nails.set, {
          path: [MATERIALS_ORDER_SETTINGS_KEY],
          remove: nails.remove,
        })
        if (nailError) return NextResponse.json({ error: nailError }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'reports') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            reports: data.reports,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (type === 'external_integrations') {
      const { error } = await adminClient
        .from('orgs')
        .update({
          settings: {
            ...currentSettings,
            external_integrations_config: data.external_integrations_config,
          }
        })
        .eq('id', profile.org_id)

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  } catch (error) {
    console.error('Settings API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to update settings' 
    }, { status: 500 })
  }
}
