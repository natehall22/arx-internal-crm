import { NextRequest, NextResponse } from 'next/server'
import { applyCategoryScope, categoryScopeOf, limitCol } from '@/lib/category-scope'
import { createClient } from '@supabase/supabase-js'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import {
  isInsideSalesRoleLike,
  shouldScopeLeadsToInsideSalesWorker,
  DIDNT_SIT_PIPELINE_PREFIX,
  HANDOFF_INSIDE_SALES_PIPELINE_PREFIX,
  KNOCKBACK_PIPELINE_PREFIX,
  REP_WORKING_HANDOFF_PIPELINE_PREFIX,
  STORM_PIPELINE_PREFIX,
} from '@/lib/inside-sales-follow-up'
import { createServiceClient } from '@/lib/supabase/service'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { createLeadRecord } from '@/lib/leads-create'
import { CATEGORY_SLUG_RE } from '@/lib/categories'
import { loadOrgCategories, matchLeadCategory } from '@/lib/categories-db'
import { insertNewLeadBell, loadCompanyServiceChoices, resolveLeadOwner } from '@/lib/lead-intake-db'
import { matchServiceChoice, readLeadIntakeSettings } from '@/lib/lead-intake'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { canViewInboundList, leadShownInList, parseStage, partitionPipeline } from '@/lib/pipeline-stage'
import { isInsideSalesScoped, loadViewerStageDeals, stageTabsFor } from '@/lib/pipeline-stage-db'
import { LEADS_PERMISSIONS } from '@/lib/nav-config'
import { orgDb } from '@/lib/supabase/org-db'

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

// POST - Create a new lead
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

    // Get user profile for org_id
    const { data: profile } = await adminClient
      .from('users')
      .select('org_id, role')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    const body = await request.json()

    // An owner picked by hand always wins (and must be a user of this company: the insert runs on the service client, no RLS).
    // With none picked, a company that set up lead routing (Settings → Lead routing) hands the lead out by it; every other
    // company keeps the person who typed it in, as before.
    const pickedByHand = typeof body.owner_user_id === 'string' && body.owner_user_id.trim() !== ''
    let ownerUserId: string = pickedByHand ? body.owner_user_id : user.id
    if (await firstForeignRef(adminClient, profile.org_id, { owner_user_id: ['users', ownerUserId] })) {
      return NextResponse.json({ error: 'Owner not found' }, { status: 400 })
    }
    // Automatic routing is only for an office typing in a lead for someone else to work: never for field roles, and never for
    // a lead the typist found themself (door to door) or got from a referral. The typist keeps those. When the routing
    // matches nobody, the typist is the fallback too.
    // The structured service is stored only when it is one of the company's choices.
    const serviceChoices = await loadCompanyServiceChoices(adminClient, profile.org_id).catch(() => [] as string[])
    const matchedService = matchServiceChoice(body.service_requested, serviceChoices)
    // The work category is stored only when it is one of the company's turned-on categories.
    const matchedCategory = matchLeadCategory(await loadOrgCategories(adminClient, profile.org_id).catch(() => []), body.category)
    const source = typeof body.source === 'string' ? body.source.trim().toLowerCase() : ''
    const keepsOwn = isSetterLikeRole(profile.role) || source === 'door_to_door' || source === 'referral'
    if (!pickedByHand && !keepsOwn) {
      const { data: org } = await adminClient.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
      const settings = (org as { settings?: unknown } | null)?.settings
      if (readLeadIntakeSettings(settings).routing.mode !== 'person') {
        const routed = await resolveLeadOwner(adminClient, profile.org_id, settings, null, matchedService, matchedCategory, user.id)
        if (routed) ownerUserId = routed.id
      }
    }

    // Create the lead
    const created = await createLeadRecord(adminClient, profile.org_id, ownerUserId, { ...body, service_requested: matchedService, category: matchedCategory })
    if (!created.ok) {
      console.error('Lead creation error:', created.error)
      return NextResponse.json({ error: `Failed to create lead: ${created.error}` }, { status: 400 })
    }
    const lead = { id: created.id }

    // Whoever now owns the lead (and is not the person who typed it in) gets the same new-lead bell website leads send.
    if (ownerUserId !== user.id) {
      const who = [body.homeowner_name, body.phone || body.email].filter((v) => typeof v === 'string' && v.trim()).join(' - ')
      const { error: bellError } = await insertNewLeadBell(adminClient, {
        orgId: profile.org_id,
        userId: ownerUserId,
        leadId: lead.id,
        title: 'New Lead',
        body: `New lead added by the office: ${who || 'No contact info'}`,
      })
      if (bellError) console.error('New lead notification insert failed:', bellError)
    }

    return NextResponse.json({ lead_id: lead.id })
  } catch (error) {
    console.error('Leads API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to create lead' 
    }, { status: 500 })
  }
}

// GET - Get leads for the current user's org with pagination and filtering
// Only shows legitimate leads:
// - Web leads (ad_campaign, call_in, referral, web, other)
// - Door-to-door leads that have converted to opportunities (scheduled inspections)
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

    // Get user profile for org_id and role
    const { data: profile } = await adminClient
      .from('users')
      .select(`org_id, role, team_id, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    const { fullAccess, permissionNames } = await resolveEffectivePermissionNames(adminClient, user.id, {
      role: profile.role,
      custom_role_id: profile.custom_role_id,
    })

    const canViewLeads =
      fullAccess ||
      LEADS_PERMISSIONS.some((permission) => effectiveHasPermission({ fullAccess, permissionNames }, permission))

    if (!canViewLeads) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const insideSalesScoped = await isInsideSalesScoped(adminClient, { org_id: profile.org_id, role: profile.role, custom_role_id: profile.custom_role_id }, permissionNames)
    const canViewInboundLeads =
      fullAccess ||
      effectiveHasPermission({ fullAccess, permissionNames }, 'leads:view_inbound') ||
      effectiveHasPermission({ fullAccess, permissionNames }, 'leads:manage_inbound') ||
      effectiveHasPermission({ fullAccess, permissionNames }, 'leads:claim_inbound')

    // Parse query parameters for pagination and filtering
    const { searchParams } = new URL(request.url)
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const status = searchParams.get('status') || ''
    const search = searchParams.get('search') || ''
    const channel = searchParams.get('channel') || ''
    const campaignId = searchParams.get('campaign_id') || ''
    const sourceId = searchParams.get('source_id') || ''
    const ownerId = searchParams.get('owner_id') || ''
    // Work category slug (leads.category); anything that is not a slug is ignored.
    const categoryParam = searchParams.get('category') || ''
    const categoryFilter = CATEGORY_SLUG_RE.test(categoryParam) ? categoryParam : ''

    // Stage tabs (lib/pipeline-stage.ts): only when the Leads page asks for the Leads tab AND this person works the whole pipeline.
    const stageParam = parseStage(searchParams.get('stage'))
    const tabsOn = stageParam === 'lead' && stageTabsFor({ fullAccess, permissionNames }, profile.role, insideSalesScoped)
    // The four lead tiles ask for their counts in ONE call (statuses=new,contacted,...): the stage read is shared.
    const tileStatuses = (searchParams.get('statuses') || '').split(',').map((v) => v.trim()).filter((v) => /^[a-z_]+$/.test(v)).slice(0, 12)

    // Role-based filtering - setters/canvassers only see their own leads
    const isRep = ['rep', 'sales_rep', 'canvasser', 'setter'].includes(profile.role)

    let assignedInsideSalesLeadIds: string[] = []
    if (insideSalesScoped) {
      // Queue items are org-wide/unclaimed (assigned_user_id NULL until claimed) — without the
      // queue fetch the rep can't find her own queue customers when they call back. Mirrors the
      // opportunity detail page's inside-sales scope (app/opportunities/[id]/page.tsx). The
      // assigned fetch intentionally has no status filter (won/lost records she worked stay findable).
      // Cap the combined list at 400: these ids feed a PostgREST or(id.in.(...)) querystring,
      // which rejects somewhere between 400 (verified OK) and 1000 ids. Preserve leads already
      // assigned to this worker first, then fill remaining slots with the most-due queue items.
      const [
        { data: assignedOpps, error: assignedOppsError },
        { data: queueOpps, error: queueOppsError },
      ] = await Promise.all([
        adminClient
          .from('opportunities')
          .select('lead_id')
          .eq('org_id', profile.org_id)
          .eq('assigned_user_id', user.id)
          .not('lead_id', 'is', null)
          .limit(400),
        adminClient
          .from('opportunities')
          .select('lead_id')
          .eq('org_id', profile.org_id)
          .not('lead_id', 'is', null)
          .not('status', 'in', '(won,lost)')
          .in('pipeline_stage', [
            DIDNT_SIT_PIPELINE_PREFIX,
            HANDOFF_INSIDE_SALES_PIPELINE_PREFIX,
            KNOCKBACK_PIPELINE_PREFIX,
            STORM_PIPELINE_PREFIX,
            REP_WORKING_HANDOFF_PIPELINE_PREFIX,
          ])
          .order('follow_up_at', { ascending: true, nullsFirst: false })
          .limit(400),
      ])
      if (assignedOppsError || queueOppsError) {
        console.error(
          'Inside-sales lead scope fetch failed:',
          assignedOppsError || queueOppsError
        )
      }

      const scopedLeadIds = new Set<string>()
      for (const row of [...(assignedOpps || []), ...(queueOpps || [])]) {
        if (row.lead_id) scopedLeadIds.add(row.lead_id)
        if (scopedLeadIds.size >= 400) break
      }
      assignedInsideSalesLeadIds = Array.from(scopedLeadIds)
    }

    // First, get all lead IDs that have opportunities (for door_to_door filtering)
    const applyFilters = (query: any, scopeOnly = false, statusOverride?: string): any => {
      // The one pipeline rule (public.lead_in_pipeline, migration 202610290030): bare canvass pins never list here.
      let q = query.eq('lead_in_pipeline', true)

      // Role-based filtering
      if (insideSalesScoped) {
        const visibilityFilters = [`owner_user_id.eq.${user.id}`]
        if (assignedInsideSalesLeadIds.length > 0) {
          visibilityFilters.push(`id.in.(${assignedInsideSalesLeadIds.join(',')})`)
        }
        if (canViewInboundLeads) {
          visibilityFilters.push('channel.eq.inbound')
        }
        q = q.or(visibilityFilters.join(','))
      } else if (isRep) {
        q = q.eq('owner_user_id', user.id)
      }

      // A person limited to some work categories sees only leads in them (leads.category; no limit = no change).
      q = applyCategoryScope(q, categoryScopeOf(profile))
      if (scopeOnly) return q

      // Status filter
      const statusToUse = statusOverride ?? status
      if (statusToUse) {
        q = q.eq('status', statusToUse)
      }

      // Channel filter
      if (channel === 'inbound') {
        q = q.eq('channel', 'inbound')
      } else if (channel === 'outbound') {
        q = q.or('channel.eq.outbound,channel.is.null')
      }

      // Campaign filter
      if (campaignId) {
        q = q.eq('campaign_id', campaignId)
      }

      // Source filter
      if (sourceId) {
        q = q.eq('lead_source_id', sourceId)
      }

      // Category filter
      if (categoryFilter) {
        q = q.eq('category', categoryFilter)
      }

      // Owner filter
      if (ownerId === 'unassigned') {
        q = q.is('owner_user_id', null)
      } else if (ownerId) {
        q = q.eq('owner_user_id', ownerId)
      }

      // Search filter - use ilike for case-insensitive search
      if (search) {
        q = q.or(
          `homeowner_name.ilike.%${search}%,email.ilike.%${search}%,phone.ilike.%${search}%,address_text.ilike.%${search}%`
        )
      }

      return q
    }

    // Stage tabs: which lead rows have moved past LEAD (their deal has a sent quote / is won) and which stage-LEAD deals have no
    // lead row for this person. A failed read shows every record (as before the tabs) rather than hiding any.
    let stageExcluded: Set<string> | null = null
    let orphanDealIds: string[] = []
    let stageFailed = false
    if (tabsOn) {
      try {
        const deals = await loadViewerStageDeals(adminClient, { ...profile, id: user.id, org_id: profile.org_id, role: profile.role })
        const canViewInboundRow = canViewInboundList({
          role: profile.role,
          fullAccess,
          hasInboundPermission: ['leads:view_inbound', 'leads:manage_inbound', 'leads:claim_inbound'].some((p) => effectiveHasPermission({ fullAccess, permissionNames }, p)),
        })
        const visible: Array<{ id: string }> = []
        for (let from = 0; ; from += 1000) {
          const { data, error } = await applyFilters(adminClient.from('leads').select('id, channel, owner_user_id').eq('org_id', profile.org_id), true)
            .order('id')
            .range(from, from + 999)
          if (error) throw new Error(error.message)
          for (const l of (data ?? []) as Array<{ id: string; channel: string | null; owner_user_id: string | null }>) {
            if (leadShownInList(l, user.id, canViewInboundRow)) visible.push({ id: l.id })
          }
          if ((data ?? []).length < 1000) break
        }
        const leadTab = partitionPipeline(visible, deals).lead
        const keep = new Set(leadTab.filter((i) => i.kind === 'lead').map((i) => i.id))
        stageExcluded = new Set(visible.filter((l) => !keep.has(l.id)).map((l) => l.id))
        orphanDealIds = leadTab.filter((i) => i.kind === 'deal').map((i) => i.id)
      } catch (stageError) {
        console.error('Pipeline stage read failed (showing every lead):', stageError)
        stageExcluded = null
        orphanDealIds = []
        stageFailed = true
      }
    }

    // Tile counts for the Leads tab, all statuses from this one request (the stage read above is shared, not repeated per tile).
    if (tileStatuses.length > 0) {
      const counts: Record<string, number | null> = {}
      for (const st of tileStatuses) {
        if (stageExcluded && stageExcluded.size > 0) {
          let n = 0
          let failed = false
          for (let from = 0; ; from += 1000) {
            const { data, error } = await applyFilters(adminClient.from('leads').select('id').eq('org_id', profile.org_id), false, st).order('id').range(from, from + 999)
            if (error) { failed = true; break }
            for (const r of (data ?? []) as Array<{ id: string }>) if (!stageExcluded.has(r.id)) n += 1
            if ((data ?? []).length < 1000) break
          }
          counts[st] = failed ? null : n
        } else {
          const { count, error } = await applyFilters(adminClient.from('leads').select('*', { count: 'exact', head: true }).eq('org_id', profile.org_id), false, st)
          counts[st] = error ? null : count ?? 0
        }
      }
      return NextResponse.json({ counts, ...(tabsOn ? { pipeline: { tabs: !stageFailed } } : {}) })
    }

    let rawCount: number | null = null
    let rawLeads: any[] | null = null
    const offset = (page - 1) * limit

    if (stageExcluded && stageExcluded.size > 0) {
      // Same filters, then drop the rows that left the Leads tab; page in memory (the list is hundreds, not tens of thousands).
      const keptIds: string[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await applyFilters(adminClient.from('leads').select('id').eq('org_id', profile.org_id))
          .order('updated_at', { ascending: false })
          .order('id')
          .range(from, from + 999)
        if (error) {
          console.error('Count error:', error)
          return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
        }
        for (const r of (data ?? []) as Array<{ id: string }>) if (!stageExcluded.has(r.id)) keptIds.push(r.id)
        if ((data ?? []).length < 1000) break
      }
      rawCount = keptIds.length
      const pageIds = keptIds.slice(offset, offset + limit)
      if (pageIds.length > 0) {
        const { data, error } = await adminClient
          .from('leads')
          .select(`
          *,
          users:users!leads_owner_user_id_fkey(full_name),
          campaigns(name),
          lead_sources(name)
        `)
          .eq('org_id', profile.org_id)
          .in('id', pageIds)
        if (error) {
          console.error('Leads fetch error:', error)
          return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
        }
        const byId = new Map((data ?? []).map((r: { id: string }) => [r.id, r]))
        rawLeads = pageIds.map((id) => byId.get(id)).filter(Boolean) as any[]
      } else {
        rawLeads = []
      }
    } else {
    // Get total count (before pagination)
    const countQuery = applyFilters(
      adminClient
        .from('leads')
        .select('*', { count: 'exact', head: true })
        .eq('org_id', profile.org_id)
    )
    const { count, error: countError } = await countQuery
    rawCount = count

    if (countError) {
      console.error('Count error:', countError)
    }

    // Get paginated data
    const dataQuery = applyFilters(
      adminClient
        .from('leads')
        .select(`
          *,
          users:users!leads_owner_user_id_fkey(full_name),
          campaigns(name),
          lead_sources(name)
        `)
        .eq('org_id', profile.org_id)
    )
      // Use updated_at so recently scheduled inspections / canvass touches surface even when
      // the lead row is older (sorting only by created_at hid updated door-to-door leads).
      .order('updated_at', { ascending: false })
      .range(offset, offset + limit - 1)

    const { data, error: leadsError } = await dataQuery
    rawLeads = data

    if (leadsError) {
      console.error('Leads fetch error:', leadsError)
      return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
    }
    }

    const filteredLeads = rawLeads || []

    // Get opportunity IDs for the filtered leads in a single query
    const filteredLeadIds = filteredLeads.map((l: { id: string }) => l.id)
    let opportunityMap: Record<string, string> = {}
    
    if (filteredLeadIds.length > 0) {
      const { data: opps } = await adminClient
        .from('opportunities')
        .select('id, lead_id')
        .eq('org_id', profile.org_id)
        .in('lead_id', filteredLeadIds)
      
      if (opps) {
        opps.forEach((opp: { id: string; lead_id: string | null }) => {
          if (opp.lead_id) {
            opportunityMap[opp.lead_id] = opp.id
          }
        })
      }
    }

    // Attach opportunity_id to each lead
    const leadsWithOpportunities = filteredLeads.map((lead: { id: string }) => ({
      ...lead,
      opportunity_id: opportunityMap[lead.id] || null,
    }))

    const totalCount = rawCount || 0
    const totalPages = Math.ceil(totalCount / limit)

    // Stage-LEAD deals this person has no lead row for (a closer's deal on a setter's lead, a deal made without a lead): listed as
    // their own rows in the Leads tab so the move of quoted deals to Opportunities never drops them.
    let pipelineDeals: unknown[] = []
    let dealsFailed = false
    if (tabsOn && orphanDealIds.length > 0) {
      try {
        const db = orgDb(adminClient, profile.org_id)
        const dealRows: unknown[] = []
        for (let i = 0; i < orphanDealIds.length; i += 100) {
          const { data, error: dealErr } = await db
            .from('opportunities')
            .select('id, lead_id, customer_id, owner_user_id, address_text, status, created_at, updated_at')
            .in('id', orphanDealIds.slice(i, i + 100))
          if (dealErr) throw new Error(dealErr.message)
          dealRows.push(...(data ?? []))
        }
        dealRows.sort((a: any, b: any) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))
        const rows = (dealRows ?? []) as Array<{ id: string; lead_id: string | null; customer_id: string | null; owner_user_id: string | null }>
        const leadIds = rows.map((r) => r.lead_id).filter(Boolean) as string[]
        const customerIds = rows.map((r) => r.customer_id).filter(Boolean) as string[]
        const ownerIds = rows.map((r) => r.owner_user_id).filter(Boolean) as string[]
        // The lookups are chunked like the deal read (a long id list in one .in() overflows the request).
        const lookup = async (table: 'leads' | 'customers' | 'users', cols: string, ids: string[]) => {
          const out: any[] = []
          for (let i = 0; i < ids.length; i += 100) {
            const { data, error } = await db.from(table).select(cols).in('id', ids.slice(i, i + 100))
            if (error) return { data: null, error }
            out.push(...(data ?? []))
          }
          return { data: out, error: null as null | { message: string } }
        }
        const [{ data: ls, error: lErr }, { data: cs, error: cErr }, { data: us, error: uErr }] = await Promise.all([
          lookup('leads', 'id, homeowner_name, phone, email', leadIds),
          lookup('customers', 'id, name, phone, email', customerIds),
          lookup('users', 'id, full_name', ownerIds),
        ])
        if (lErr || cErr || uErr) throw new Error((lErr || cErr || uErr)!.message)
        const lm = new Map((ls ?? []).map((r: any) => [r.id, r]))
        const cm = new Map((cs ?? []).map((r: any) => [r.id, r]))
        const um = new Map((us ?? []).map((r: any) => [r.id, r.full_name]))
        pipelineDeals = rows.map((r: any) => {
          const l: any = r.lead_id ? lm.get(r.lead_id) : null
          const c: any = r.customer_id ? cm.get(r.customer_id) : null
          return {
            id: r.id,
            name: l?.homeowner_name || c?.name || null,
            phone: l?.phone || c?.phone || null,
            email: l?.email || c?.email || null,
            address_text: r.address_text,
            status: r.status,
            owner_name: r.owner_user_id ? um.get(r.owner_user_id) ?? null : null,
            created_at: r.created_at,
          }
        })
      } catch (dealError) {
        console.error('Stage-lead deal rows failed:', dealError)
        dealsFailed = true
      }
    }

    return NextResponse.json({ 
      leads: leadsWithOpportunities,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages,
        hasMore: page < totalPages,
      },
      ...(tabsOn ? { pipeline: { tabs: !stageFailed, deals: pipelineDeals, dealsFailed } } : {}),
    })
  } catch (error) {
    console.error('Leads API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch leads' 
    }, { status: 500 })
  }
}
