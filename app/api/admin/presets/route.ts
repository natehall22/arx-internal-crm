import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`
  
  // Try single cookie first
  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  // Try chunked cookies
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

// Auth client - uses access token for getUser()
function getAuthClient(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const sessionData = getSessionFromRequest(req)
  
  return {
    client: createClient(supabaseUrl, supabaseKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: sessionData?.access_token
        ? { headers: { Authorization: `Bearer ${sessionData.access_token}` } }
        : undefined,
    }),
    accessToken: sessionData?.access_token,
  }
}

// Admin client - uses service role key to bypass RLS

// GET - List all permission presets for the org (and all permissions)
export async function GET(request: NextRequest) {
  const { accessToken } = getAuthClient(request)
  
  if (!accessToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  
  const activeSession = await getActiveSessionUser(accessToken)
  if (activeSession.unavailable) return companyLookupUnavailableResponse()
  const { data: { user } } = activeSession
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()
  
  const { data: profile } = await adminClient
    .from('users')
    .select('org_id')
    .eq('id', user.id)
    .single()

  if (!profile) {
    return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
  }

  // Get all permissions (for the modal)
  const { data: allPermissions } = await adminClient
    .from('permissions')
    .select('*')
    .order('category')
    .order('display_name')

  // Get presets with their permissions
  const { data: presets, error } = await adminClient
    .from('permission_presets')
    .select(`
      *,
      preset_permissions (
        permission_id,
        permissions (
          id,
          name,
          display_name,
          category
        )
      )
    `)
    .eq('org_id', profile.org_id)
    .order('sort_order')

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ presets, permissions: allPermissions || [] })
}

// POST - Create a new permission preset
export async function POST(request: NextRequest) {
  const { accessToken } = getAuthClient(request)
  
  if (!accessToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  
  const activeSession = await getActiveSessionUser(accessToken)
  if (activeSession.unavailable) return companyLookupUnavailableResponse()
  const { data: { user } } = activeSession
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()

  const { data: profile } = await adminClient
    .from('users')
    .select('role, org_id')
    .eq('id', user.id)
    .single()

  if (!profile || !['admin', 'regional_manager'].includes(profile.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json()
  const { name, description, base_role, color, permission_ids } = body

  if (!name?.trim()) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  }

  // Get max sort order
  const { data: maxOrder } = await adminClient
    .from('permission_presets')
    .select('sort_order')
    .eq('org_id', profile.org_id)
    .order('sort_order', { ascending: false })
    .limit(1)
    .single()

  const sortOrder = (maxOrder?.sort_order || 0) + 1

  // Create the preset
  const { data: preset, error: presetError } = await adminClient
    .from('permission_presets')
    .insert({
      org_id: profile.org_id,
      name: name.trim(),
      description: description?.trim() || null,
      base_role: base_role || 'sales_rep',
      color: color || 'gray',
      is_system: false,
      sort_order: sortOrder,
      created_by: user.id,
    })
    .select()
    .single()

  if (presetError) {
    if (presetError.message.includes('duplicate')) {
      return NextResponse.json({ error: 'A preset with this name already exists' }, { status: 400 })
    }
    return NextResponse.json({ error: presetError.message }, { status: 500 })
  }

  // Add permissions
  if (permission_ids && Array.isArray(permission_ids) && permission_ids.length > 0) {
    const permInserts = permission_ids.map((permId: string) => ({
      preset_id: preset.id,
      permission_id: permId,
    }))

    await adminClient.from('preset_permissions').insert(permInserts)
  }

  return NextResponse.json({ preset })
}

// PUT - Update a permission preset
export async function PUT(request: NextRequest) {
  const { accessToken } = getAuthClient(request)
  
  if (!accessToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  
  const activeSession = await getActiveSessionUser(accessToken)
  if (activeSession.unavailable) return companyLookupUnavailableResponse()
  const { data: { user } } = activeSession
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()

  const { data: profile } = await adminClient
    .from('users')
    .select('role, org_id')
    .eq('id', user.id)
    .single()

  if (!profile || !['admin', 'regional_manager'].includes(profile.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json()
  const { id, name, description, base_role, color, permission_ids } = body

  if (!id) {
    return NextResponse.json({ error: 'Preset ID is required' }, { status: 400 })
  }

  // Verify preset belongs to org
  const { data: existing } = await adminClient
    .from('permission_presets')
    .select('id, org_id, is_system')
    .eq('id', id)
    .single()

  if (!existing || existing.org_id !== profile.org_id) {
    return NextResponse.json({ error: 'Preset not found' }, { status: 404 })
  }

  // Update the preset
  const { error: updateError } = await adminClient
    .from('permission_presets')
    .update({
      name: name?.trim(),
      description: description?.trim() || null,
      base_role: base_role || 'sales_rep',
      color: color || 'gray',
    })
    .eq('id', id)

  if (updateError) {
    return NextResponse.json({ error: updateError.message }, { status: 500 })
  }

  // Update permissions - delete existing and re-add
  await adminClient.from('preset_permissions').delete().eq('preset_id', id)

  if (permission_ids && Array.isArray(permission_ids) && permission_ids.length > 0) {
    const permInserts = permission_ids.map((permId: string) => ({
      preset_id: id,
      permission_id: permId,
    }))

    await adminClient.from('preset_permissions').insert(permInserts)
  }

  return NextResponse.json({ success: true })
}

// DELETE - Delete a permission preset
export async function DELETE(request: NextRequest) {
  const { accessToken } = getAuthClient(request)
  
  if (!accessToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  
  const activeSession = await getActiveSessionUser(accessToken)
  if (activeSession.unavailable) return companyLookupUnavailableResponse()
  const { data: { user } } = activeSession
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()

  const { data: profile } = await adminClient
    .from('users')
    .select('role, org_id')
    .eq('id', user.id)
    .single()

  if (!profile || !['admin', 'regional_manager'].includes(profile.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const presetId = request.nextUrl.searchParams.get('id')
  if (!presetId) {
    return NextResponse.json({ error: 'Preset ID is required' }, { status: 400 })
  }

  // Verify preset belongs to org and is not a system preset
  const { data: existing } = await adminClient
    .from('permission_presets')
    .select('id, org_id, is_system')
    .eq('id', presetId)
    .single()

  if (!existing || existing.org_id !== profile.org_id) {
    return NextResponse.json({ error: 'Preset not found' }, { status: 404 })
  }

  if (existing.is_system) {
    return NextResponse.json({ error: 'System presets cannot be deleted' }, { status: 400 })
  }

  // Delete preset (cascade will delete preset_permissions)
  const { error } = await adminClient
    .from('permission_presets')
    .delete()
    .eq('id', presetId)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
