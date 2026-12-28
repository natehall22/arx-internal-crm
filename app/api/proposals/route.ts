import { NextRequest, NextResponse } from 'next/server'
import { todayYmd } from '@/lib/timezone'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { categoryScopeOf, filterProposalsToScope, limitCol } from '@/lib/category-scope'
import { createClient } from '@supabase/supabase-js'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { canSeeFinancials } from '@/lib/financials-access'
import { tickerWindows } from '@/lib/ticker-windows'
import { closedDealIds } from '@/lib/today'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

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

// GET - Get proposals for the current user's org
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
      .select(`org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await resolveSalesDocAccessBarred(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Build query
    const seesAll = ['admin', 'regional_manager', 'sales_manager'].includes(profile.role)
    const columns = 'id, proposal_number, customer_name, customer_address, title, status, total, created_at, sent_at, accepted_at, created_by, opportunity_id, users(full_name)'
    const build = (select: string) => {
      const query = adminClient
        .from('proposals')
        // Only what the list draws, searches and scopes by: a whole quote (scope, terms, signature) per row would pass the
        // host's response size limit. The quote's own page reads the rest.
        .select(select)
        .eq('org_id', profile.org_id)
        .order('created_at', { ascending: false })
        .order('id')
      // Non-admin users only see their own proposals
      return seesAll ? query : query.eq('created_by', user.id)
    }

    // Read in pages: the tiles count these rows, so the read must never stop quietly at 1,000. Each quote's deal comes with it
    // (no second round of reads by id); a database that cannot join them is asked for the deals on their own.
    let joined = true
    const readAll = (select: string) => fetchSupabaseAllPages<any>((from, to) => build(select).range(from, to))
    let proposals: any[]
    try {
      try {
        proposals = await readAll(`${columns}, deal:opportunities!opportunity_id(status, org_id)`)
      } catch (joinError) {
        if (!String((joinError as { code?: string }).code ?? '').startsWith('PGRST2')) throw joinError
        joined = false
        proposals = await readAll(columns)
      }
    } catch (proposalsError) {
      console.error('Proposals fetch error:', proposalsError)
      return NextResponse.json({ error: 'Failed to fetch proposals' }, { status: 500 })
    }

    // A quote whose deal is already won or lost waits on nobody (the Dashboard's rule). Unreadable = this throws: never a wrong count.
    const closed = joined ? null : await closedDealIds(adminClient, profile.org_id, proposals.map((p) => p.opportunity_id))
    for (const p of proposals) {
      const deal = Array.isArray(p.deal) ? p.deal[0] : p.deal
      delete p.deal
      p.deal_closed = closed
        ? Boolean(p.opportunity_id && closed.has(p.opportunity_id))
        : deal?.org_id === profile.org_id && (deal.status === 'won' || deal.status === 'lost')
    }

    // The ticker: the company's week (never the phone's clock), and whether a dollar figure may sit on a tile. A person who only
    // sees their OWN proposals may see those totals; everyone else needs reports:financials. Unreadable = no dollars.
    const timeZone = await loadOrgTimeZone(adminClient, profile.org_id)
    const windows = tickerWindows(timeZone)
    const financials = await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: profile.custom_role_id }).catch(() => false)
    const showMoney = !seesAll || financials

    return NextResponse.json({
      windows,
      // The company's calendar, for "sent N days ago".
      time_zone: timeZone,
      today: todayYmd(timeZone),
      show_money: showMoney,
      // The all-time Accepted value line is a company total: reports:financials only (show_money also covers own-only people's own totals).
      show_financials: financials,
      // Limited to some work categories: only proposals on deals inside them (no limit = unchanged).
      proposals: await filterProposalsToScope(adminClient, profile.org_id, categoryScopeOf(profile), proposals),
      role: profile.role,
      current_user_id: user.id,
    })
  } catch (error) {
    console.error('Proposals API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch proposals' 
    }, { status: 500 })
  }
}
