import { NextRequest, NextResponse } from 'next/server'
import { phonePattern, phoneQuery } from '@/lib/phone-search'
import { ilikeContains, postgrestQuoted } from '@/lib/postgrest-quote'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { applyCategoryScope, categoryScopeOf, limitCol } from '@/lib/category-scope'
import { createClient } from '@supabase/supabase-js'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import {
  isInsideSalesRoleLike,
  shouldScopeLeadsToInsideSalesWorker,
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
import { isInsideSalesScoped, loadViewerStageDeals, stageTabsFor, wonGoesToCustomers } from '@/lib/pipeline-stage-db'
import { loadInsideSalesLeadIds, OWN_LEADS_ROLES } from '@/lib/pipeline-scope'
import { pipelineLeadsViewReady, selectPipelineLeads } from '@/lib/pipeline-leads'
import { chunks as idChunks } from '@/lib/id-chunks'
import { LEADS_PERMISSIONS } from '@/lib/nav-config'
import { orgDb } from '@/lib/supabase/org-db'
import { isLeadWhen, LEAD_TILE_FILTER, leadWhenRange } from '@/lib/pipeline-tiles'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { tickerWindows } from '@/lib/ticker-windows'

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
    // Three independent reads, asked together (the New customer sheet waits on this answer).
    const [foreignOwner, serviceChoices, categories] = await Promise.all([
      firstForeignRef(adminClient, profile.org_id, { owner_user_id: ['users', ownerUserId] }),
      loadCompanyServiceChoices(adminClient, profile.org_id).catch(() => [] as string[]),
      loadOrgCategories(adminClient, profile.org_id).catch(() => []),
    ])
    if (foreignOwner) {
      return NextResponse.json({ error: 'Owner not found' }, { status: 400 })
    }
    // Automatic routing is only for an office typing in a lead for someone else to work: never for field roles, and never for
    // a lead the typist found themself (door to door) or got from a referral. The typist keeps those. When the routing
    // matches nobody, the typist is the fallback too.
    // The structured service is stored only when it is one of the company's choices.
    const matchedService = matchServiceChoice(body.service_requested, serviceChoices)
    // The work category is stored only when it is one of the company's turned-on categories.
    const matchedCategory = matchLeadCategory(categories, body.category)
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
    // A Pipeline ticker tile opens this list on its window (?when=new_week ...): a filter on the same column the tile counts (lib/pipeline-tiles.ts).
    const whenParam = searchParams.get('when')
    const whenRange = isLeadWhen(whenParam) ? leadWhenRange(whenParam, tickerWindows(await loadOrgTimeZone(adminClient, profile.org_id))) : null
    // First appointment / first deal in the window: the lead ids come from ONE grouped read (a week's worth, capped like the other id lists
    // that travel in a query string), so the list filters with id.in(...) instead of calling a function per lead row.
    const loadWhenIds = async (range: ReturnType<typeof leadWhenRange> | null): Promise<string[] | null> => {
      if (!range || range.kind === 'created') return null
      const { data, error } = await adminClient.rpc('pipeline_lead_when_ids', { p_org: profile.org_id, p_kind: range.kind, p_from: range.from, p_to: range.to }).limit(400)
      if (error) throw new Error(`Lead window ids failed: ${error.message}`)
      return (data ?? []).map((r: string | { pipeline_lead_when_ids?: string }) => (typeof r === 'string' ? r : String(r.pipeline_lead_when_ids)))
    }
    let whenIds: string[] | null = null
    try {
      whenIds = await loadWhenIds(whenRange)
    } catch (whenError) {
      console.error(whenError)
      return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
    }
    // ?counts=tiles: only the number each tile would list under the search and filters given, all in one request.
    const tileCounts = searchParams.get('counts') === 'tiles'

    // Stage tabs (lib/pipeline-stage.ts): only when the Leads page asks for the Leads tab AND this person works the whole pipeline.
    const stageParam = parseStage(searchParams.get('stage'))
    const tabsOn = stageParam === 'lead' && stageTabsFor({ fullAccess, permissionNames }, profile.role, insideSalesScoped)

    // Role-based filtering - setters/canvassers only see their own leads
    const isRep = OWN_LEADS_ROLES.includes(profile.role)

    // Inside-sales workers also see the leads in their queue (lib/pipeline-scope.ts: the ONE copy of this scope, capped at 400 ids because
    // they travel in one or(id.in.(...)) query). A failed read keeps the worker's own leads (as before).
    let assignedInsideSalesLeadIds: string[] = []
    if (insideSalesScoped) {
      try {
        assignedInsideSalesLeadIds = await loadInsideSalesLeadIds(adminClient, profile.org_id, user.id)
      } catch (scopeError) {
        console.error('Inside-sales lead scope fetch failed:', scopeError)
      }
    }

    // Pipeline leads come from public.pipeline_leads (the lead_in_pipeline rule, checked set-wise) once its migration is applied,
    // else from leads + lead_in_pipeline (lib/pipeline-leads.ts). Same rows either way; the company filter is already on.
    const viewReady = await pipelineLeadsViewReady(adminClient, profile.org_id)
    const pipelineLeads = (columns: string, opts?: { count?: 'exact'; head?: boolean }) =>
      selectPipelineLeads(adminClient, viewReady, profile.org_id, columns, opts)

    const applyFilters = (query: any, scopeOnly = false, tile?: { status: string; range: ReturnType<typeof leadWhenRange> | null; ids: string[] | null }): any => {
      // The one pipeline rule (public.lead_in_pipeline, migration 202610290030) is already applied by pipelineLeads: bare canvass
      // pins never list here.
      let q = query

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
      const statusToUse = tile?.status || status
      const range = tile ? tile.range : whenRange
      const ids = tile ? tile.ids : whenIds
      if (statusToUse) {
        q = q.eq('status', statusToUse)
      }

      if (range?.kind === 'created') q = q.gte('created_at', range.from).lt('created_at', range.to)
      else if (ids) q = q.in('id', ids.length > 0 ? ids : ['00000000-0000-0000-0000-000000000000'])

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
        const like = ilikeContains(search)
        const digits = phoneQuery(search)
        q = q.or(
          `homeowner_name.ilike.${like},email.ilike.${like},phone.ilike.${like},address_text.ilike.${like}${digits ? `,phone.imatch.${postgrestQuoted(phonePattern(digits))}` : ''}`
        )
      }

      return q
    }

    // Every row of an ordered query, 1000 a page. Throws on a read error.
    const readAll = async <T,>(make: () => any): Promise<T[]> => {
      const out: T[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await make().range(from, from + 999)
        if (error) throw new Error(error.message)
        out.push(...((data ?? []) as T[]))
        if ((data ?? []).length < 1000) return out
      }
    }
    // Started now, read later: settled at once so a failure is never an unhandled rejection while the stage read runs.
    const settle = <T,>(p: Promise<T>) =>
      p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }))

    // This read does not depend on the stage read, so it runs beside it (one round trip instead of several in a row).
    // Leads tab list: every matching id in list order; the stage read below then drops the rows that left the tab.
    const orderedIdsP = tabsOn && !tileCounts
      ? settle(readAll<{ id: string }>(() => applyFilters(pipelineLeads('id')).order('updated_at', { ascending: false }).order('id')))
      : null

    // Stage tabs: which lead rows have moved past LEAD (their deal has a quote / is won) and which stage-LEAD deals have no
    // lead row for this person. A failed read shows every record (as before the tabs) rather than hiding any.
    let stageExcluded: Set<string> | null = null
    let orphanDealIds: string[] = []
    let stageFailed = false
    if (tabsOn) {
      try {
        const canViewInboundRow = canViewInboundList({
          role: profile.role,
          fullAccess,
          hasInboundPermission: ['leads:view_inbound', 'leads:manage_inbound', 'leads:claim_inbound'].some((p) => effectiveHasPermission({ fullAccess, permissionNames }, p)),
        })
        const [deals, scopeRows] = await Promise.all([
          loadViewerStageDeals(adminClient, { ...profile, id: user.id, org_id: profile.org_id, role: profile.role }),
          readAll<{ id: string; channel: string | null; owner_user_id: string | null }>(() =>
            applyFilters(pipelineLeads('id, channel, owner_user_id'), true).order('id')
          ),
        ])
        const visible = scopeRows.filter((l) => leadShownInList(l, user.id, canViewInboundRow)).map((l) => ({ id: l.id }))
        const leadTab = partitionPipeline(visible, deals, wonGoesToCustomers(profile, { fullAccess, permissionNames })).lead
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

    if (tileCounts) {
      const week = tickerWindows(await loadOrgTimeZone(adminClient, profile.org_id))
      const counts = await Promise.all(Object.entries(LEAD_TILE_FILTER).map(async ([key, f]) => {
        try {
          const range = f.when ? leadWhenRange(f.when, week) : null
          const tile = { status: f.status, range, ids: await loadWhenIds(range) }
          // The same two ways the list itself counts: minus the rows that left the Leads tab, else a head count.
          if (tabsOn) {
            const found = await readAll<{ id: string }>(() => applyFilters(pipelineLeads('id'), false, tile).order('id'))
            return [key, found.filter((r) => !stageExcluded?.has(r.id)).length] as const
          }
          const { count, error } = await applyFilters(pipelineLeads('id', { count: 'exact', head: true }), false, tile)
          return [key, error ? null : count ?? 0] as const
        } catch (countError) {
          console.error('Lead tile count failed:', countError)
          return [key, null] as const
        }
      }))
      return NextResponse.json({ counts: Object.fromEntries(counts) })
    }

    let rawCount: number | null = null
    let pageIds: string[] = []
    const offset = (page - 1) * limit

    if (orderedIdsP) {
      // Same filters, then drop the rows that left the Leads tab; page in memory (the list is hundreds, not tens of thousands).
      const res = await orderedIdsP
      if (!res.ok) {
        console.error('Count error:', res.error)
        return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
      }
      const keptIds = res.value.map((r) => r.id).filter((id) => !(stageExcluded && stageExcluded.has(id)))
      rawCount = keptIds.length
      pageIds = keptIds.slice(offset, offset + limit)
    } else {
      // Total and this page's ids at the same time.
      // Use updated_at so recently scheduled inspections / canvass touches surface even when
      // the lead row is older (sorting only by created_at hid updated door-to-door leads).
      const [{ count, error: countError }, { data: idRows, error: idsError }] = await Promise.all([
        applyFilters(pipelineLeads('id', { count: 'exact', head: true })),
        applyFilters(pipelineLeads('id')).order('updated_at', { ascending: false }).order('id').range(offset, offset + limit - 1),
      ])
      if (countError) {
        console.error('Count error:', countError)
      }
      rawCount = count
      if (idsError) {
        console.error('Leads fetch error:', idsError)
        return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
      }
      pageIds = ((idRows ?? []) as Array<{ id: string }>).map((r) => r.id)
    }

    // Stage-LEAD deals this person has no lead row for (a closer's deal on a setter's lead, a deal made without a lead): listed as
    // their own rows in the Leads tab so the move of quoted deals to Opportunities never drops them.
    const loadOrphanDeals = async (): Promise<{ deals: unknown[]; failed: boolean }> => {
      if (!tabsOn || orphanDealIds.length === 0) return { deals: [], failed: false }
      try {
        const db = orgDb(adminClient, profile.org_id)
        // Chunked (a long id list in one .in() overflows the request); the chunks are read at the same time.
        const dealChunks = await Promise.all(
          idChunks(orphanDealIds).map((ids) =>
            db.from('opportunities').select('id, lead_id, customer_id, owner_user_id, address_text, status, created_at, updated_at').in('id', ids)
          )
        )
        const dealErr = dealChunks.find((r: any) => r.error)?.error
        if (dealErr) throw new Error(dealErr.message)
        const dealRows: any[] = dealChunks.flatMap((r: any) => r.data ?? [])
        dealRows.sort((a: any, b: any) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))
        const rows = dealRows as Array<{ id: string; lead_id: string | null; customer_id: string | null; owner_user_id: string | null }>
        const leadIds = rows.map((r) => r.lead_id).filter(Boolean) as string[]
        const customerIds = rows.map((r) => r.customer_id).filter(Boolean) as string[]
        const ownerIds = rows.map((r) => r.owner_user_id).filter(Boolean) as string[]
        const lookup = async (table: 'leads' | 'customers' | 'users', cols: string, ids: string[]) => {
          const results = await Promise.all(idChunks(ids).map((chunk) => db.from(table).select(cols).in('id', chunk)))
          const error = results.find((r: any) => r.error)?.error as { message: string } | undefined
          if (error) return { data: null, error }
          return { data: results.flatMap((r: any) => r.data ?? []), error: null as null | { message: string } }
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
        return {
          failed: false,
          deals: rows.map((r: any) => {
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
          }),
        }
      } catch (dealError) {
        console.error('Stage-lead deal rows failed:', dealError)
        return { deals: [], failed: true }
      }
    }

    // This page's rows (with owner / campaign / source names), their deals and the orphan deal rows, all at once.
    const [pageRes, oppsRes, orphan] = await Promise.all([
      pageIds.length > 0
        ? adminClient
            .from('leads')
            .select(`
          *,
          users:users!leads_owner_user_id_fkey(full_name),
          campaigns(name),
          lead_sources(name)
        `)
            .eq('org_id', profile.org_id)
            .in('id', pageIds)
        : Promise.resolve({ data: [], error: null }),
      pageIds.length > 0
        ? adminClient
            .from('opportunities')
            .select('id, lead_id')
            .eq('org_id', profile.org_id)
            .in('lead_id', pageIds)
        : Promise.resolve({ data: [], error: null }),
      loadOrphanDeals(),
    ])
    if (pageRes.error) {
      console.error('Leads fetch error:', pageRes.error)
      return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
    }
    const byId = new Map(((pageRes.data ?? []) as Array<{ id: string }>).map((r) => [r.id, r]))
    const filteredLeads = pageIds.map((id) => byId.get(id)).filter(Boolean) as any[]

    // Attach opportunity_id to each lead
    const opportunityMap: Record<string, string> = {}
    for (const opp of (oppsRes.data ?? []) as Array<{ id: string; lead_id: string | null }>) {
      if (opp.lead_id) opportunityMap[opp.lead_id] = opp.id
    }
    const leadsWithOpportunities = filteredLeads.map((lead: { id: string }) => ({
      ...lead,
      opportunity_id: opportunityMap[lead.id] || null,
    }))

    const totalCount = rawCount || 0
    const totalPages = Math.ceil(totalCount / limit)
    const pipelineDeals = orphan.deals
    const dealsFailed = orphan.failed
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
