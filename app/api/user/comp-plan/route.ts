import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { loadPayCalculator } from '@/lib/pay-calculator-db'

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

    const supabase = createServiceClient()

    const { data: profile } = await supabase
      .from('users')
      .select('org_id, role, custom_role_id')
      .eq('id', user.id)
      .maybeSingle()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    // The pay calculator (components/PayCalculator.tsx): the signed-in person's own plan and rates as payroll resolves them today.
    // Nothing in the request can name another person.
    if (request.nextUrl.searchParams.get('calculator') === '1') {
      return NextResponse.json({ calculator: await loadPayCalculator(supabase, { id: user.id, org_id: profile.org_id, role: profile.role ?? '', custom_role_id: profile.custom_role_id }) })
    }

    const todayStr = await orgTodayYmd(supabase, profile.org_id)

    // Get the user's active comp plan assignment using service role (bypasses RLS)
    const { data: userCompPlan, error } = await supabase
      .from('user_comp_plans')
      .select('*, comp_plans(*)')
      .eq('user_id', user.id)
      .eq('org_id', profile.org_id)
      .lte('effective_from', todayStr)
      .or(`effective_to.is.null,effective_to.gte.${todayStr}`)
      .order('effective_from', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (error) {
      console.error('Error fetching comp plan:', error)
      return NextResponse.json({ error: 'Failed to fetch comp plan' }, { status: 500 })
    }

    let plan = userCompPlan?.comp_plans as any
    let assignment = userCompPlan

    if (!plan) {
      const { data: defaultPlan } = await supabase
        .from('comp_plans')
        .select('*')
        .eq('org_id', profile.org_id)
        .eq('is_default', true)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle()

      if (!defaultPlan) {
        return NextResponse.json({ hasCompPlan: false, compPlan: null, role: profile.role ?? null })
      }

      plan = defaultPlan
      assignment = null
    } else if (plan.is_active === false) {
      return NextResponse.json({ hasCompPlan: false, compPlan: null, reason: 'inactive', role: profile.role ?? null })
    }

    return NextResponse.json({
      // The caller's own role (the commission estimator picks setter / closer / manager wording and the manager override from it).
      role: profile.role ?? null,
      hasCompPlan: true,
      compPlan: {
        id: plan.id,
        name: plan.name,
        plan_type: plan.plan_type || 'percentage',
        base_percentage: plan.base_percentage,
        flat_rate: plan.flat_rate,
        flat_amount: plan.flat_amount,
        hourly_rate: plan.hourly_rate,
        unit_rate: plan.unit_rate,
        unit_type: plan.unit_type,
        hybrid_components: plan.hybrid_components || null,
        volume_bonuses: plan.volume_bonuses || [],
        is_manager_plan: plan.is_manager_plan || false,
        // Blank reads as OFF here (unchanged reading; pinned by comp-plan-personal-sales.test.ts). lib/comp-plan-version.ts reads blank
        // as ON: the mismatch is KR-136 and waits for the owner's decision (it can change pay).
        personal_sales_enabled: plan.personal_sales_enabled || false,
        tiers: plan.tiers ?? null,
        // Legacy plan-tier overrides are not payroll-backed. Keep the response shape
        // temporarily for older clients, but make the fields explicitly inert.
        team_override_enabled: false,
        team_overrides: [],
        readme: plan.readme,
      },
      assignment: {
        effective_from: assignment?.effective_from ?? todayStr,
        effective_to: assignment?.effective_to ?? null,
        override_percentage: assignment?.override_percentage ?? null,
      }
    })

  } catch (error) {
    console.error('Comp plan API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
