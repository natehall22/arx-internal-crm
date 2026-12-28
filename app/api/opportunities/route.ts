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
import { loadOrgProfile } from '@/lib/org-profile'
import { fetchScopedDeals, loadDealScope } from '@/lib/deal-scope'
import { dealStage } from '@/lib/pipeline-stage'
import { isInsideSalesScoped, loadQuotedDealIds, stageTabsFor, wonGoesToCustomers } from '@/lib/pipeline-stage-db'
import { pipelineTabs } from '@/lib/pipeline-tabs'
import { capReads } from '@/lib/read-watch'
import { selectIn } from '@/lib/supabase-fetch-all-pages'

export const dynamic = 'force-dynamic'

// GET - Get opportunities (optionally filtered by lead_ids)
/** Requests the list's related reads may have out at a time, all of them together. */
const RELATED_READS_AT_ONCE = 12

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
    const leadIdFilter = (leadIds ?? '').split(',').filter(Boolean)
    const buildQuery = () => {
      let q = adminClient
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
      .order('id')
      if (leadIdFilter.length > 0) q = q.in('lead_id', leadIdFilter)
      return q
    }

    // Admin / Roles: gate on effective `opportunities:view` (legacy matrix + custom roles + user overrides).
    // Internal/reporting calls may bypass with _internal=true (existing behavior).
    // Read once and reused by the stage tabs below (it was read twice per request).
    let effective: Awaited<ReturnType<typeof resolveEffectivePermissionNames>> | null = null
    if (!bypassRoleFilter) {
      effective = await resolveEffectivePermissionNames(
        adminClient,
        authContext.authUser.id,
        { role: profile.role, custom_role_id: profile.custom_role_id ?? null }
      )
      if (!effectiveHasPermission(effective, 'opportunities:view')) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    // Which deals this person sees: the one rule in lib/deal-scope.ts (reps their own, managers their team, everyone else all).
    // Internal / reporting calls keep their bypass.
    const orgProfileP = loadOrgProfile(adminClient, profile.org_id)
    const dealScope = bypassRoleFilter ? ({ kind: 'all' } as const) : await loadDealScope(adminClient, { id: authContext.authUser.id, org_id: profile.org_id, role: profile.role, is_super_admin: (profile as { is_super_admin?: boolean | null }).is_super_admin })
    // Read in pages: the list and its numbers must never stop quietly at one read's 1,000 rows.
    const scoped = await fetchScopedDeals<any>(dealScope, buildQuery, { paged: true })
    const opportunities = scoped.data ? scoped.data.sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at))) : null
    const oppsError = scoped.error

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
      // Open deals go first in the queue of reads; the list itself keeps its order.
      const closedRank = (o: any) => (o.status === 'won' || o.status === 'lost' ? 1 : 0)
      const openFirst = [...enrichedOpportunities].sort((a: any, b: any) => closedRank(a) - closedRank(b))
      const oppIdList: string[] = openFirst.map((o: any) => o.id)
      const leadIdList: string[] = Array.from(new Set<string>(openFirst.map((o: any) => o.lead_id).filter(Boolean)))
      const customerIdList: string[] = Array.from(new Set<string>(openFirst.map((o: any) => o.customer_id).filter(Boolean)))

      // The related reads do not depend on each other. Each id list goes in chunks of 200 (a list of every deal in one .in()
      // fails) and each chunk is paged; all four reads share one cap of twelve requests at once. Rows of one key never span two
      // chunks, so the per-chunk newest-first order still gives each deal / lead its latest inspection. A read that fails adds
      // nothing, as before.
      const capped = capReads(RELATED_READS_AT_ONCE)(adminClient)
      const readFailed = (what: string) => (e: unknown): any[] => {
        console.error(`[opportunities] could not read ${what}:`, e instanceof Error ? e.message : e)
        return []
      }
      const [leads, customers, inspectionStatuses, leadOnlyStatuses] = await Promise.all([
        // Leads first — closer_user_id is source of truth for assigned rep (calendar reassignment, etc.)
        selectIn<any>(leadIdList, (chunk, from, to) =>
          capped
            // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
            .from('leads')
            .select('id, homeowner_name, phone, email, closer_user_id')
            .in('id', chunk)
            .order('id')
            .range(from, to)
        ).catch(readFailed('leads')),
        selectIn<any>(customerIdList, (chunk, from, to) =>
          capped
            // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
            .from('customers')
            .select('id, name, phone, email')
            .in('id', chunk)
            .order('id')
            .range(from, to)
        ).catch(readFailed('customers')),
        // Latest inspection rows from inspection_status_updates (by opportunity, and by lead when opportunity_id was null)
        selectIn<any>(oppIdList, (chunk, from, to) =>
          capped
            // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
            .from('inspection_status_updates')
            .select('opportunity_id, lead_id, outcome, notes, created_at')
            .in('opportunity_id', chunk)
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to)
        ).catch(readFailed('inspections by deal')),
        // Latest inspection per lead (any opportunity_id). Do NOT require opportunity_id IS NULL.
        // Otherwise rows linked to a stale/duplicate opportunity id never merge onto the current opportunity row.
        selectIn<any>(leadIdList, (chunk, from, to) =>
          capped
            // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
            .from('inspection_status_updates')
            .select('lead_id, outcome, notes, created_at')
            .in('lead_id', chunk)
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to)
        ).catch(readFailed('inspections by lead')),
      ])

      const leadMap: Record<string, any> = {}
      leads.forEach((l: any) => {
        leadMap[l.id] = l
      })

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

      if (customerIdList.length > 0) {
        const customerMap: Record<string, any> = {}
        customers.forEach((c: any) => { customerMap[c.id] = c })

        enrichedOpportunities.forEach((opp: any) => {
          const customer = opp.customer_id ? customerMap[opp.customer_id] : null
          opp.customers = customer ? { name: customer.name || null } : null
          opp.customer_phone = customer?.phone || null
          opp.customer_email = customer?.email || null
        })
      }

      const inspectionMap = mapLatestInspectionByOpportunityId(inspectionStatuses)
      const leadInspectionMap = mapLatestInspectionByLeadId(leadOnlyStatuses)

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
    // Read beside the deals (it never depended on them).
    const orgProfile = await orgProfileP
    const projectTypeFilter = orgProfile.id === 'roofing'

    // Stage tabs (lib/pipeline-stage.ts): each deal says which tab it belongs under; the page filters. View only — nothing stored changes.
    // Anyone who does not work the whole pipeline (field roles, inside sales) or any failed read gets no stage and sees every deal, as before.
    let pipeline: { tabs: boolean; canViewLeads: boolean; wonToCustomers: boolean } | undefined
    if (fullData && !bypassRoleFilter) {
      try {
        if (!effective) throw new Error('permissions not loaded')
        const insideSalesScoped = await isInsideSalesScoped(adminClient, { org_id: profile.org_id, role: profile.role, custom_role_id: profile.custom_role_id }, effective.permissionNames)
        const tabs = stageTabsFor(effective, profile.role, insideSalesScoped)
        const canViewLeads = pipelineTabs(effective, profile.role).leads
        const wonToCustomers = tabs && wonGoesToCustomers(profile, effective)
        if (tabs) {
          const quoted = await loadQuotedDealIds(adminClient, profile.org_id, enrichedOpportunities as any[])
          enrichedOpportunities.forEach((o: any) => { o.list_stage = dealStage(o, quoted.has(o.id), wonToCustomers) })
        }
        pipeline = { tabs, canViewLeads, wonToCustomers }
      } catch (stageError) {
        console.error('Pipeline stage read failed (showing every deal):', stageError)
        enrichedOpportunities.forEach((o: any) => { delete o.list_stage })
        pipeline = undefined
      }
    }
    // The full list sends only what its screens read: every byte here is times every deal the company has.
    const rows = fullData
      ? enrichedOpportunities.map(({ org_id: _o, setter_user_id: _s, updated_at: _u, inspection_outcome_at: _i, lead_email: _le, customer_email: _ce, ...row }: any) => row)
      : enrichedOpportunities
    return NextResponse.json({ opportunities: rows, projectTypeFilter, ...(pipeline ? { pipeline } : {}) })
  } catch (error) {
    console.error('Opportunities API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch opportunities' 
    }, { status: 500 })
  }
}
