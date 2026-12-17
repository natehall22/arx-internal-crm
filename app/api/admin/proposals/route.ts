import { canEditProposalSettings, canViewProposalSettings } from '@/lib/price-list-access'
import { NextRequest, NextResponse } from 'next/server'
import { defaultShowToCustomer, loadOrgProfile, roofingOr, t } from '@/lib/org-profile'
import { serviceUnitNotReadyMessage } from '@/lib/industry-profiles'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { stripPricebookCosts } from '@/lib/pricebook-costs'
import { canSeeFinancials } from '@/lib/financials-access'
import { cleanPriceOptions, optionsFloorPrice } from '@/lib/price-list'
import { cleanPricingRules, loadPriceLists, ownListIdOrNull, PRICING_RULES_NOT_READY, pricingRulesColumnsReady } from '@/lib/price-list-server'
import { isMissingColumn } from '@/lib/supabase/errors'
import { loadSupplierOptions, saveAddOnReplaces, saveDefaultVendor } from '@/lib/pricebook-default-vendor'
import { isComputedOrderLineKey } from '@/lib/materials-order-lines'
import { resolveMaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'

const ROOFING_RULES_REFUSAL = 'Pricing rules are not offered for this company.'
/** Quantity breaks, small order charges and coverage are for the other industries: the roofing price book never takes them, whatever a request says. */
async function rulesRefusedForRoofing(admin: Parameters<typeof loadOrgProfile>[0], orgId: string, rules: unknown): Promise<boolean> {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules) || Object.keys(rules as object).length === 0) return false
  return roofingOr(await loadOrgProfile(admin, orgId), true, false)
}

export const dynamic = 'force-dynamic'

/**
 * "Needs ordering" (migration 202612010090) is saved on its own, after the item itself, so the item saves whether or not the column
 * exists yet. Sent only for companies that are not roofing. Returns a plain warning when the person ticked it and it could not be
 * saved; a false value on a database without the column is nothing to report.
 */
async function saveNeedsOrdering(adminClient: ReturnType<typeof createServiceClient>, orgId: string, id: string, value: unknown): Promise<string | null> {
  if (typeof value !== 'boolean') return null
  const { error } = await adminClient.from('pricebook_items').update({ needs_ordering: value }).eq('id', id).eq('org_id', orgId)
  if (!error) return null
  if (isMissingColumn(error, 'needs_ordering')) return value ? 'The item was saved, but "Needs ordering" could not be saved yet (a database update is pending).' : null
  console.error('Error saving needs_ordering:', error)
  return 'The item was saved, but "Needs ordering" could not be saved. Try again.'
}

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
    const { client: authClient, accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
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
    const { client: authClient, accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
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
      if (data?.replaces_order_line && !isComputedOrderLineKey(data.replaces_order_line)) return NextResponse.json({ error: 'That order line does not exist.' }, { status: 400 })
      // The price list this item goes in: the one chosen (must be this company's), else the default.
      const chosenListId = await ownListIdOrNull(adminClient, profile.org_id, data.pricebook_id)
      if (data.pricebook_id && !chosenListId) {
        return NextResponse.json({ error: 'That price list is retired or does not exist. Restore it to add items.' }, { status: 409 })
      }
      const { data: pricebook } = chosenListId
        ? { data: { id: chosenListId } }
        : await adminClient
            .from('pricebooks')
            .select('id')
            .eq('org_id', profile.org_id)
            .eq('is_default', true)
            .single()

      // Size options (lib/price-list.ts): the item's own price is its lowest option ("from $45").
      const options = cleanPriceOptions(data.price_options)
      if (!options.ok) return NextResponse.json({ error: options.error }, { status: 400 })
      // Pricing rules (quantity breaks, small order charge, coverage; labor hours and kit only with reports:financials). Only what the editor sent.
      if (await rulesRefusedForRoofing(adminClient, profile.org_id, data.pricing_rules)) return NextResponse.json({ error: ROOFING_RULES_REFUSAL }, { status: 400 })
      const rules = await cleanPricingRules(adminClient, profile.org_id, data.pricing_rules, {
        canSeeCosts: await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id }),
        hasOptions: !!options.value,
        unit: data.price_type === 'percentage' ? 'percent' : data.unit,
        pricebookId: chosenListId ?? null,
      })
      if (!rules.ok) return NextResponse.json({ error: rules.error }, { status: 400 })
      if (Object.keys(rules.patch).length > 0 && !(await pricingRulesColumnsReady(adminClient, profile.org_id))) return NextResponse.json({ error: PRICING_RULES_NOT_READY, code: 'pricing_rules_not_ready' }, { status: 409 })

      // Determine commission settings based on the new logic:
      // - is_commissionable=true with no percent/cap = flows through regular comp plan (commission_percent=null)
      // - is_commissionable=true with percent/cap = custom commission (does NOT flow through comp plan)
      // - is_commissionable=false = no commission at all
      let commissionPercent = null
      let commissionCap = null
      
      if (data.is_commissionable) {
        // Only set commission_percent if custom values were provided
        if (data.commission_percent) {
          commissionPercent = parseFloat(data.commission_percent)
        }
        if (data.commission_cap) {
          commissionCap = parseFloat(data.commission_cap)
        }
      }

      // Build insert object - only include optional fields if they have values
      const insertData: any = {
        org_id: profile.org_id,
        pricebook_id: pricebook?.id,
        name: data.name,
        category: data.category || 'addons',
        item_type: 'addon',  // Required field for pricebook_items
        unit: data.price_type === 'percentage' ? 'percent' : (data.unit || 'each'),
        unit_price: options.value ? optionsFloorPrice(options.value) : parseFloat(data.unit_price) || 0,
        ...(options.value ? { price_options: options.value } : {}),
        ...rules.patch,
        ...(typeof data.description === 'string' && data.description.trim() ? { description: data.description.trim().slice(0, 500) } : {}),
        is_adder: true,
        adder_category: data.adder_category || 'Other',
        price_type: data.price_type || 'fixed',
        is_commissionable: data.is_commissionable ?? true,
        show_to_customer: typeof data.show_to_customer === 'boolean' ? data.show_to_customer : defaultShowToCustomer(await loadOrgProfile(adminClient, profile.org_id)),  // Customer visibility: roofing hides add-ons by default, other companies list every line
        // Sales tax (lib/sales-tax.ts): the default for lines added from this item; changeable per line on a quote.
        is_taxable: data.is_taxable !== false,
        // Labor flag (lib/labor-line.ts): only written when the editor sent it.
        ...(typeof data.is_labor === 'boolean' ? { is_labor: data.is_labor } : {}),
        visibility: 'sales_reps',
        active: true,
      }

      // Add optional cost fields if they have values (only from people with reports:financials; everyone else's cost fields are ignored)
      const mayWriteCosts = await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id })
      if (mayWriteCosts && (data.material_cost || data.labor_cost)) {
        insertData.cost_price = (parseFloat(data.material_cost) || 0) + (parseFloat(data.labor_cost) || 0)
      }
      if (mayWriteCosts && data.material_cost) {
        insertData.material_cost = parseFloat(data.material_cost)
      }
      if (mayWriteCosts && data.labor_cost) {
        insertData.labor_cost = parseFloat(data.labor_cost)
      }
      if (mayWriteCosts && data.profit_margin_percent) {
        insertData.profit_margin_percent = parseFloat(data.profit_margin_percent)
      }
      if (commissionPercent !== null) {
        insertData.commission_percent = commissionPercent
      }
      if (commissionCap !== null) {
        insertData.commission_cap = commissionCap
      }

      const managerSpoOn = !!(data.is_commissionable && data.manager_spo_enabled)
      insertData.manager_spo_enabled = managerSpoOn
      insertData.manager_spo_percent = managerSpoOn && data.manager_spo_percent != null && data.manager_spo_percent !== ''
        ? parseFloat(data.manager_spo_percent)
        : null

      const { data: newAdder, error: adderError } = await adminClient
        .from('pricebook_items')
        .insert(insertData)
        .select()
        .single()

      if (adderError) {
        const notReady = serviceUnitNotReadyMessage(adderError, insertData.unit)
        if (notReady) return NextResponse.json({ error: notReady, code: 'unit_not_ready' }, { status: 409 })
        console.error('Error creating adder:', adderError)
        return NextResponse.json({ error: `Failed to create ${t(await loadOrgProfile(adminClient, profile.org_id), 'addOn').toLowerCase()}: ${adderError.message}` }, { status: 500 })
      }

      const needsOrderingWarning = await saveNeedsOrdering(adminClient, profile.org_id, (newAdder as { id: string }).id, data.needs_ordering)
      const vendorWarning = await saveDefaultVendor(adminClient, profile.org_id, (newAdder as { id: string }).id, data)
      const replaces = await saveAddOnReplaces(adminClient, profile.org_id, (newAdder as { id: string }).id, data)
      const warning = [needsOrderingWarning, vendorWarning, replaces.ok ? replaces.warning : replaces.error].filter(Boolean).join(' ')
      return NextResponse.json({ adder: newAdder, ...(warning ? { warning } : {}) })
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
    const { client: authClient, accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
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
      if (data?.replaces_order_line && !isComputedOrderLineKey(data.replaces_order_line)) return NextResponse.json({ error: 'That order line does not exist.' }, { status: 400 })
      // Determine commission settings
      let commissionPercent = null
      let commissionCap = null
      
      if (data.is_commissionable) {
        if (data.commission_percent) {
          commissionPercent = parseFloat(data.commission_percent)
        }
        if (data.commission_cap) {
          commissionCap = parseFloat(data.commission_cap)
        }
      }

      const options = cleanPriceOptions(data.price_options)
      if (!options.ok) return NextResponse.json({ error: options.error }, { status: 400 })
      if (await rulesRefusedForRoofing(adminClient, profile.org_id, data.pricing_rules)) return NextResponse.json({ error: ROOFING_RULES_REFUSAL }, { status: 400 })
      const rules = await cleanPricingRules(adminClient, profile.org_id, data.pricing_rules, {
        canSeeCosts: await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id }),
        itemId: typeof data.id === 'string' ? data.id : null,
        hasOptions: !!options.value,
        unit: data.price_type === 'percentage' ? 'percent' : data.unit,
      })
      if (!rules.ok) return NextResponse.json({ error: rules.error }, { status: 400 })
      if (Object.keys(rules.patch).length > 0 && !(await pricingRulesColumnsReady(adminClient, profile.org_id))) return NextResponse.json({ error: PRICING_RULES_NOT_READY, code: 'pricing_rules_not_ready' }, { status: 409 })

      // The new columns (price_options, description) are touched only when the editor sent something for them, or the item
      // already has something there (so it can be cleared). A plain edit of an item without them — every roofing item — never
      // names the columns, so this code does not depend on migration 202611220030 being applied first.
      const sentDescription = typeof data.description === 'string' ? data.description.trim() : ''
      let existingNew: { price_options?: unknown; description?: unknown } | null = null
      if (!options.value || !sentDescription) {
        const { data: cur, error: curErr } = await adminClient.from('pricebook_items').select('price_options, description').eq('id', data.id).eq('org_id', profile.org_id).maybeSingle()
        existingNew = curErr ? null : (cur as { price_options?: unknown; description?: unknown } | null)
      }
      const touchOptions = !!options.value || (Array.isArray(existingNew?.price_options) && existingNew!.price_options.length > 0)
      const touchDescription = !!sentDescription || (typeof existingNew?.description === 'string' && existingNew.description.length > 0)

      // Build update object
      const updateData: any = {
        name: data.name,
        category: data.category || 'addons',
        unit: data.price_type === 'percentage' ? 'percent' : (data.unit || 'each'),
        unit_price: options.value ? optionsFloorPrice(options.value) : parseFloat(data.unit_price) || 0,
        ...(touchOptions ? { price_options: options.value } : {}),
        ...rules.patch,
        ...(touchDescription ? { description: sentDescription.slice(0, 500) || null } : {}),
        adder_category: data.adder_category || 'Other',
        price_type: data.price_type || 'fixed',
        is_commissionable: data.is_commissionable ?? true,
        show_to_customer: typeof data.show_to_customer === 'boolean' ? data.show_to_customer : defaultShowToCustomer(await loadOrgProfile(adminClient, profile.org_id)),  // Customer visibility: roofing hides add-ons by default, other companies list every line
        ...(typeof data.is_taxable === 'boolean' ? { is_taxable: data.is_taxable } : {}),
        ...(typeof data.is_labor === 'boolean' ? { is_labor: data.is_labor } : {}),
        commission_percent: commissionPercent,
        commission_cap: commissionCap,
      }

      // Add optional cost fields if they have values (only from people with reports:financials; everyone else's cost fields are ignored)
      const mayWriteCosts = await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id })
      if (mayWriteCosts && (data.material_cost || data.labor_cost)) {
        updateData.cost_price = (parseFloat(data.material_cost) || 0) + (parseFloat(data.labor_cost) || 0)
      }
      if (mayWriteCosts && data.material_cost) {
        updateData.material_cost = parseFloat(data.material_cost)
      }
      if (mayWriteCosts && data.labor_cost) {
        updateData.labor_cost = parseFloat(data.labor_cost)
      }
      if (mayWriteCosts && data.profit_margin_percent) {
        updateData.profit_margin_percent = parseFloat(data.profit_margin_percent)
      }

      const managerSpoOn = !!(data.is_commissionable && data.manager_spo_enabled)
      updateData.manager_spo_enabled = managerSpoOn
      updateData.manager_spo_percent = managerSpoOn && data.manager_spo_percent != null && data.manager_spo_percent !== ''
        ? parseFloat(data.manager_spo_percent)
        : null

      const { data: updatedAdder, error: updateError } = await adminClient
        .from('pricebook_items')
        .update(updateData)
        .eq('id', data.id)
        .eq('org_id', profile.org_id)
        .select()
        .single()

      if (updateError) {
        const notReady = serviceUnitNotReadyMessage(updateError, updateData.unit)
        if (notReady) return NextResponse.json({ error: notReady, code: 'unit_not_ready' }, { status: 409 })
        console.error('Error updating adder:', updateError)
        return NextResponse.json({ error: `Failed to update ${t(await loadOrgProfile(adminClient, profile.org_id), 'addOn').toLowerCase()}: ${updateError.message}` }, { status: 500 })
      }

      const needsOrderingWarning = await saveNeedsOrdering(adminClient, profile.org_id, data.id, data.needs_ordering)
      // Only for an item this company owns: the update above is org-scoped and returned the row.
      const vendorWarning = updatedAdder ? await saveDefaultVendor(adminClient, profile.org_id, data.id, data) : null
      const replaces = updatedAdder ? await saveAddOnReplaces(adminClient, profile.org_id, data.id, data) : null
      const warning = [needsOrderingWarning, vendorWarning, replaces ? (replaces.ok ? replaces.warning : replaces.error) : null].filter(Boolean).join(' ')
      return NextResponse.json({ adder: updatedAdder, ...(warning ? { warning } : {}) })
    }

    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  } catch (err) {
    console.error('Admin proposals PATCH error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { client: authClient, accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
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
