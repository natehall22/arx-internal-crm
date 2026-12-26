import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { categoryAllowed, categoryScopeOf, leadInScope, limitCol } from '@/lib/category-scope'
import { createClient } from '@supabase/supabase-js'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { createServiceClient } from '@/lib/supabase/service'
import { mayReadLead } from '@/lib/contact-scope'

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

// GET - Fetch a single lead
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const leadId = params.id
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
      .select(`id, org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    // Get the lead
    const { data: lead, error: leadError } = await adminClient
      .from('leads')
      .select('*')
      .eq('id', leadId)
      .eq('org_id', profile.org_id)
      .single()

    if (leadError || !lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }

    // Limited to some work categories: a lead outside them is "not found".
    if (!categoryAllowed(categoryScopeOf(profile), (lead as { category?: string | null }).category)) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }

    // Setters / canvassers open only their own leads (lib/contact-scope.ts).
    if (!(await mayReadLead(adminClient, { id: user.id, role: profile.role, custom_role_id: profile.custom_role_id, is_super_admin: profile.is_super_admin }, leadId))) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }

    return NextResponse.json({ lead })
  } catch (error) {
    console.error('Get lead API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch lead' 
    }, { status: 500 })
  }
}

// DELETE - Delete a lead
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const leadId = params.id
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
      .select(`id, org_id, role, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (!(await leadInScope(adminClient, profile.org_id, categoryScopeOf(profile), leadId))) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }

    // Get the lead to verify ownership and org
    const { data: lead } = await adminClient
      .from('leads')
      .select('id, owner_user_id, org_id, installation_agreement_signed_at')
      .eq('id', leadId)
      .eq('org_id', profile.org_id)
      .single()

    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }

    // Check permissions: admin roles can delete any, others only their own
    const isAdminRole = ['admin', 'regional_manager', 'sales_manager'].includes(profile.role)
    const isLeadOwner = lead.owner_user_id === user.id

    if (!isAdminRole && !isLeadOwner) {
      return NextResponse.json({ error: 'You do not have permission to delete this lead' }, { status: 403 })
    }

    // Signed customers are protected: only org admins may delete (matches canvass).
    if (lead.installation_agreement_signed_at && !isOrgSuperuserRoleSlug(profile.role)) {
      return NextResponse.json(
        { error: 'This lead is a signed customer and can only be deleted by an admin' },
        { status: 403 }
      )
    }

    // Check if there's an opportunity linked - prevent deletion if so.
    // (limit(1) instead of maybeSingle: maybeSingle errors out when multiple
    // opportunities exist, which previously bypassed this guard silently.)
    const { data: linkedOpportunities } = await adminClient
      .from('opportunities')
      .select('id')
      .eq('lead_id', leadId)
      .limit(1)

    if (linkedOpportunities && linkedOpportunities.length > 0) {
      return NextResponse.json({
        error: 'Cannot delete lead with linked opportunity. Delete the opportunity first.'
      }, { status: 400 })
    }

    // Delete related records first
    await adminClient.from('activities').delete().eq('lead_id', leadId)
    await adminClient.from('files').delete().eq('lead_id', leadId)
    await adminClient.from('referrals').delete().eq('referred_lead_id', leadId)

    // Delete the lead
    const { error: deleteError } = await adminClient
      .from('leads')
      .delete()
      .eq('id', leadId)
      .eq('org_id', profile.org_id)

    if (deleteError) {
      console.error('Delete lead error:', deleteError)
      return NextResponse.json({ error: 'Failed to delete lead' }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Delete lead API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to delete lead' 
    }, { status: 500 })
  }
}
