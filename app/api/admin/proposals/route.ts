import { canEditProposalSettings, canViewProposalSettings } from '@/lib/price-list-access'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { stripPricebookCosts } from '@/lib/pricebook-costs'
import { canSeeFinancials } from '@/lib/financials-access'
import { loadPriceLists, pricingRulesColumnsReady } from '@/lib/price-list-server'
import { loadSupplierOptions } from '@/lib/pricebook-default-vendor'
import { resolveMaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'
import { createPricebookItem, updatePricebookItem } from '@/lib/pricebook-item-save'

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
      .select('org_id, role, custom_role_id')
      .eq('id', user.id)
      .single()

    if (!profile || !canViewProposalSettings(profile.role)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    // Load pricebook items
    const { data: items } = await adminClient
      .from('pricebook_items')
      .select('*')
      .eq('org_id', profile.org_id)
      .order('category')
      .order('name')

    // Load templates
    const { data: templates } = await adminClient
      .from('proposal_templates')
      .select('*')
      .eq('org_id', profile.org_id)
      .order('name')

    const canSeeCosts = await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id })
    return NextResponse.json({
      pricebookItems: stripPricebookCosts(items, canSeeCosts),
      /** reports:financials: the editor shows the cost-side rules (crew hours, kit parts) only to these people. */
      canSeeCosts,
      templates: templates || [],
      priceLists: await loadPriceLists(adminClient, profile.org_id, { includeRetired: true }),
      /** "Usually ordered from" choices (lib/material-sourcing.ts item default supplier). */
      suppliers: await loadSupplierOptions(adminClient, profile.org_id),
      /** "Replaces this order line": price book item id → computed line key (orgs.settings.materialsOrder). */
      addOnReplaces: resolveMaterialsCoverageOverrides(
        ((await adminClient.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()).data as { settings?: unknown } | null) ?? null
      ).addOnReplaces,
      /** Migration 202612030010: the editor shows the pricing rules (quantity breaks, small order, coverage, kit) only once it is applied. */
      pricingRulesReady: await pricingRulesColumnsReady(adminClient, profile.org_id),
      orgId: profile.org_id,
      role: profile.role,
    })
  } catch (err) {
    console.error('Admin proposals GET error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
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
      .select('org_id, role, custom_role_id')
      .eq('id', user.id)
      .single()

    if (!profile || !canEditProposalSettings(profile.role)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    const body = await request.json()
    const { type, data } = body

    if (type === 'adder') {
      // The one writer (lib/pricebook-item-save.ts), shared with the AI connector's price-book tools.
      const r = await createPricebookItem(adminClient, profile.org_id, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id }, data ?? {})
      if (!r.ok) return NextResponse.json({ error: r.error, ...(r.code ? { code: r.code } : {}) }, { status: r.status })
      return NextResponse.json({ adder: r.item, ...(r.warning ? { warning: r.warning } : {}) })
    }

    if (type === 'template') {
      const templateData = {
        org_id: profile.org_id,
        name: data.name,
        description: data.description,
        accent_color: data.accent_color,
        default_scope_of_work: data.default_scope_of_work,
        default_warranty_info: data.default_warranty_info,
        default_terms_conditions: data.default_terms_conditions,
        is_default: data.is_default,
        active: true,
      }

      if (data.id) {
        // Update existing
        const { data: updated, error: updateError } = await adminClient
          .from('proposal_templates')
          .update(templateData)
          .eq('id', data.id)
          .eq('org_id', profile.org_id)
          .select()
          .single()

        if (updateError) {
          console.error('Error updating template:', updateError)
          return NextResponse.json({ error: 'Failed to update template' }, { status: 500 })
        }

        // If setting as default, unset others
        if (data.is_default) {
          await adminClient
            .from('proposal_templates')
            .update({ is_default: false })
            .eq('org_id', profile.org_id)
            .neq('id', data.id)
        }

        return NextResponse.json({ template: updated })
      } else {
        // Create new
        const { data: newTemplate, error: createError } = await adminClient
          .from('proposal_templates')
          .insert(templateData)
          .select()
          .single()

        if (createError) {
          console.error('Error creating template:', createError)
          return NextResponse.json({ error: 'Failed to create template' }, { status: 500 })
        }

        // If setting as default, unset others
        if (data.is_default && newTemplate) {
          await adminClient
            .from('proposal_templates')
            .update({ is_default: false })
            .eq('org_id', profile.org_id)
            .neq('id', newTemplate.id)
        }

        return NextResponse.json({ template: newTemplate })
      }
    }

    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  } catch (err) {
    console.error('Admin proposals POST error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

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
      .select('org_id, role, custom_role_id')
      .eq('id', user.id)
      .single()

    if (!profile || !canEditProposalSettings(profile.role)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    const body = await request.json()
    const { type, id, data } = body

    if (type === 'visibility') {
      const { error: updateError } = await adminClient
        .from('pricebook_items')
        .update({ visibility: data.visibility })
        .eq('id', id)
        .eq('org_id', profile.org_id)

      if (updateError) {
        console.error('Error updating visibility:', updateError)
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 })
      }

      return NextResponse.json({ success: true })
    }

    if (type === 'toggle_adder') {
      const { error: updateError } = await adminClient
        .from('pricebook_items')
        .update({ is_adder: data.is_adder })
        .eq('id', id)
        .eq('org_id', profile.org_id)

      if (updateError) {
        console.error('Error toggling adder:', updateError)
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 })
      }

      return NextResponse.json({ success: true })
    }

    if (type === 'adder') {
      const r = await updatePricebookItem(adminClient, profile.org_id, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id }, data ?? {})
      if (!r.ok) return NextResponse.json({ error: r.error, ...(r.code ? { code: r.code } : {}) }, { status: r.status })
      return NextResponse.json({ adder: r.item, ...(r.warning ? { warning: r.warning } : {}) })
    }

    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  } catch (err) {
    console.error('Admin proposals PATCH error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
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
      .select('org_id, role')
      .eq('id', user.id)
      .single()

    if (!profile || !canEditProposalSettings(profile.role)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const type = searchParams.get('type')
    const id = searchParams.get('id')

    if (!type || !id) {
      return NextResponse.json({ error: 'Missing type or id' }, { status: 400 })
    }

    if (type === 'adder') {
      const { error: deleteError } = await adminClient
        .from('pricebook_items')
        .delete()
        .eq('id', id)
        .eq('org_id', profile.org_id)

      if (deleteError) {
        console.error('Error deleting adder:', deleteError)
        return NextResponse.json({ error: 'Failed to delete' }, { status: 500 })
      }

      return NextResponse.json({ success: true })
    }

    if (type === 'template') {
      const { error: deleteError } = await adminClient
        .from('proposal_templates')
        .delete()
        .eq('id', id)
        .eq('org_id', profile.org_id)

      if (deleteError) {
        console.error('Error deleting template:', deleteError)
        return NextResponse.json({ error: 'Failed to delete' }, { status: 500 })
      }

      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  } catch (err) {
    console.error('Admin proposals DELETE error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
