import { NextRequest, NextResponse } from 'next/server'
import { categoryScopeOf, filterDealsToScope } from '@/lib/category-scope'
import { requireAuthApi } from '@/lib/auth'
import {
  mapLatestInspectionByLeadId,
  mapLatestInspectionByOpportunityId,
  mergeEffectiveInspectionFields,
} from '@/lib/effective-inspection-state'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOrgProfile } from '@/lib/org-profile'
import { opportunityRepScopeFilter } from '@/lib/opportunity-scope'
import { dealStage, usesPipelineTabs } from '@/lib/pipeline-stage'
import { loadQuoteSentDealIds } from '@/lib/pipeline-stage-db'
import { shouldScopeLeadsToInsideSalesWorker } from '@/lib/inside-sales-follow-up'

export const dynamic = 'force-dynamic'

// GET - Get opportunities (optionally filtered by lead_ids)
export async function GET(request: NextRequest) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const profile = authContext.profile
    const adminClient = createServiceClient()

    const searchParams = request.nextUrl.searchParams
    const leadIds = searchParams.get('lead_ids')
    const fullData = searchParams.get('full') === 'true'
    const inspectionOutcome = searchParams.get('inspection_outcome')
    const searchQuery = searchParams.get('q')
    const bypassRoleFilter = searchParams.get('_internal') === 'true' // For internal API calls (reporting, etc.)

    // Build the query - fetch all columns explicitly to avoid join issues
    let query = adminClient
      .from('opportunities')
      .select(`
        id,
        org_id,
        lead_id,
        customer_id,
        owner_user_id,
        setter_user_id,
        address_text,
        project_type,
        status,
        inspection_outcome,
        inspection_outcome_at,
        inspection_notes,
        created_at,
        updated_at
      `)
      .eq('org_id', profile.org_id)
      .order('created_at', { ascending: false })

    // Admin / Roles: gate on effective `opportunities:view` (legacy matrix + custom roles + user overrides).
    // Internal/reporting calls may bypass with _internal=true (existing behavior).
    if (!bypassRoleFilter) {
      const effective = await resolveEffectivePermissionNames(
        adminClient,
        authContext.authUser.id,
        { role: profile.role, custom_role_id: profile.custom_role_id ?? null }
      )
      if (!effectiveHasPermission(effective, 'opportunities:view')) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    // Role-based filtering for reps (closers see their own; managers see org-wide above) — the one rule in lib/opportunity-scope.ts
    if (!bypassRoleFilter) {
      const repFilter = await opportunityRepScopeFilter(adminClient, profile.org_id, authContext.authUser.id, profile.role)
      if (repFilter) query = query.or(repFilter)
    }

    if (leadIds) {
      const ids = leadIds.split(',').filter(Boolean)
      if (ids.length > 0) {
        query = query.in('lead_id', ids)
      }
    }

    const { data: opportunities, error: oppsError } = await query

    if (oppsError) {
      console.error('Opportunities fetch error:', oppsError)
      // Handle case where table doesn't exist yet
      if (oppsError.message?.includes('does not exist') || oppsError.message?.includes('schema cache')) {
        return NextResponse.json({ 
          opportunities: [],
          warning: 'Opportunities table not found. Please run database migrations.'
        })
      }
      return NextResponse.json({ error: `Failed to fetch opportunities: ${oppsError.message}` }, { status: 500 })
    }

    // Fetch related data separately to avoid join issues
    // Limited to some work categories: only deals in them (customer, else lead; no limit = unchanged).
    let enrichedOpportunities = await filterDealsToScope(adminClient, profile.org_id, categoryScopeOf(profile), opportunities || [])
    
    if (fullData && enrichedOpportunities.length > 0) {
      // Get unique IDs for related lookups
      const oppIdList = enrichedOpportunities.map((o: any) => o.id)
      const leadIdList = enrichedOpportunities.map((o: any) => o.lead_id).filter(Boolean)
      const customerIdList = enrichedOpportunities.map((o: any) => o.customer_id).filter(Boolean)

      // Leads first — closer_user_id is source of truth for assigned rep (calendar reassignment, etc.)
      const leadMap: Record<string, any> = {}
      if (leadIdList.length > 0) {
        const { data: leads } = await adminClient
          // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
          .from('leads')
          .select('id, homeowner_name, phone, email, closer_user_id')
          .in('id', leadIdList)

        ;(leads || []).forEach((l: any) => {
          leadMap[l.id] = l
        })
      }

      const userIdsForDisplay = new Set<string>()
      enrichedOpportunities.forEach((opp: any) => {
        if (opp.owner_user_id) userIdsForDisplay.add(opp.owner_user_id)
        const lead = opp.lead_id ? leadMap[opp.lead_id] : null
        if (lead?.closer_user_id) userIdsForDisplay.add(lead.closer_user_id)
      })

      const userMap: Record<string, string> = {}
      if (userIdsForDisplay.size > 0) {
        const { data: users } = await adminClient
          // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
          .from('users')
          .select('id, full_name')
          .in('id', Array.from(userIdsForDisplay))

        ;(users || []).forEach((u: any) => {
          userMap[u.id] = u.full_name
        })
      }

      enrichedOpportunities.forEach((opp: any) => {
        const lead = opp.lead_id ? leadMap[opp.lead_id] : null
        const leadCloserId = lead?.closer_user_id ?? null
        const displayUserId = leadCloserId || opp.owner_user_id || null
        opp.users = displayUserId ? { full_name: userMap[displayUserId] || null } : null
        opp.leads = lead ? { homeowner_name: lead.homeowner_name || null } : null
        opp.lead_phone = lead?.phone || null
        opp.lead_email = lead?.email || null
      })
      
      // Fetch customers
      if (customerIdList.length > 0) {
        const { data: customers } = await adminClient
          // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
          .from('customers')
          .select('id, name, phone, email')
          .in('id', customerIdList)

        const customerMap: Record<string, any> = {}
        ;(customers || []).forEach((c: any) => { customerMap[c.id] = c })
        
        enrichedOpportunities.forEach((opp: any) => {
          const customer = opp.customer_id ? customerMap[opp.customer_id] : null
          opp.customers = customer ? { name: customer.name || null } : null
          opp.customer_phone = customer?.phone || null
          opp.customer_email = customer?.email || null
        })
      }
      
      // Latest inspection rows from inspection_status_updates (by opportunity, and by lead when opportunity_id was null)
      const { data: inspectionStatuses } = await adminClient
        // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
        .from('inspection_status_updates')
        .select('opportunity_id, lead_id, outcome, notes, created_at')
        .in('opportunity_id', oppIdList)
        .order('created_at', { ascending: false })

      const inspectionMap = mapLatestInspectionByOpportunityId(inspectionStatuses || [])

      // Latest inspection per lead (any opportunity_id). Do NOT require opportunity_id IS NULL.
      // Otherwise rows linked to a stale/duplicate opportunity id never merge onto the current opportunity row.
      let leadInspectionMap = new Map<string, { outcome: string; notes: string | null; created_at: string }>()
      if (leadIdList.length > 0) {
        const { data: leadOnlyStatuses } = await adminClient
          // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
          .from('inspection_status_updates')
          .select('lead_id, outcome, notes, created_at')
          .in('lead_id', leadIdList)
          .order('created_at', { ascending: false })

        leadInspectionMap = mapLatestInspectionByLeadId(leadOnlyStatuses || [])
      }

      enrichedOpportunities.forEach((opp: any) => {
        const merged = mergeEffectiveInspectionFields(opp, inspectionMap, leadInspectionMap)
        opp.inspection_outcome = merged.inspection_outcome
        opp.inspection_notes = merged.inspection_notes
        opp.inspection_date = merged.inspection_outcome_at
      })
      
      // Filter by inspection outcome if specified (match merged display outcome; case-insensitive on id)
      if (inspectionOutcome) {
        if (inspectionOutcome === 'none') {
          enrichedOpportunities = enrichedOpportunities.filter((opp: any) => !opp.inspection_outcome)
        } else {
          const want = inspectionOutcome.toLowerCase()
          enrichedOpportunities = enrichedOpportunities.filter(
            (opp: any) =>
              opp.inspection_outcome &&
              String(opp.inspection_outcome).toLowerCase() === want
          )
        }
      }
      
      // Filter by search query if specified
      if (searchQuery) {
        const q = searchQuery.toLowerCase()
        enrichedOpportunities = enrichedOpportunities.filter((opp: any) => {
          const name = opp.leads?.homeowner_name || opp.customers?.name || ''
          const address = opp.address_text || ''
          const phone = opp.lead_phone || opp.customer_phone || ''
          const email = opp.lead_email || opp.customer_email || ''
          return (
            name.toLowerCase().includes(q) ||
            address.toLowerCase().includes(q) ||
            phone.includes(q) ||
            email.toLowerCase().includes(q)
          )
        })
      }
    }

    // The Project Type filter (roofing / siding / windows / mixed) only means something to a roofing company; every other
    // profile gets no filter, so the page never offers choices that match nothing.
    const orgProfile = await loadOrgProfile(adminClient, profile.org_id)
    const projectTypeFilter = orgProfile.id === 'roofing'

    // Stage tabs (lib/pipeline-stage.ts): each deal says which tab it belongs under; the page filters. View only — nothing stored changes.
    // Anyone who does not work the whole pipeline (field roles, inside sales) or any failed read gets no stage and sees every deal, as before.
    let pipeline: { tabs: boolean; canViewLeads: boolean } | undefined
    if (fullData && !bypassRoleFilter) {
      try {
        const effective = await resolveEffectivePermissionNames(adminClient, authContext.authUser.id, { role: profile.role, custom_role_id: profile.custom_role_id ?? null })
        let customRoleName: string | null = null
        if (profile.custom_role_id) {
          const { data: cr } = await orgDb(adminClient, profile.org_id).from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).maybeSingle()
          customRoleName = [cr?.name, cr?.display_name].filter(Boolean).join(' ') || null
        }
        const insideSalesScoped = shouldScopeLeadsToInsideSalesWorker({ role: profile.role, customRoleName, customRoleDisplayName: null, permissionNames: effective.permissionNames })
        const tabs = usesPipelineTabs({ role: profile.role, canViewOpportunities: true, insideSalesScoped })
        const canViewLeads =
          effective.fullAccess ||
          ['leads:view', 'leads:create', 'leads:edit', 'leads:view_inbound', 'leads:manage_inbound', 'leads:claim_inbound'].some((p) => effectiveHasPermission(effective, p))
        if (tabs) {
          const sent = await loadQuoteSentDealIds(adminClient, profile.org_id, enrichedOpportunities.map((o: any) => o.id))
          enrichedOpportunities.forEach((o: any) => {
            o.quote_sent = sent.has(o.id)
            o.list_stage = dealStage(o, o.quote_sent)
          })
        }
        pipeline = { tabs, canViewLeads }
      } catch (stageError) {
        console.error('Pipeline stage read failed (showing every deal):', stageError)
        enrichedOpportunities.forEach((o: any) => { delete o.quote_sent; delete o.list_stage })
        pipeline = undefined
      }
    }
    return NextResponse.json({ opportunities: enrichedOpportunities, projectTypeFilter, ...(pipeline ? { pipeline } : {}) })
  } catch (error) {
    console.error('Opportunities API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch opportunities' 
    }, { status: 500 })
  }
}
