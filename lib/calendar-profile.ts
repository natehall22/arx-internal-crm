import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The calendar's view of the signed-in person: their users row plus the custom role (with permission names) that
 * `deriveCalendarAccess` reads. ONE loader for `/api/calendar/profile` and `/api/calendar/data`.
 * Never carries a sign-in token (security audit M1, 2026-12-22): page JavaScript must not hold one.
 */
export type CalendarProfile = {
  id: string
  org_id: string
  role: string | null
  team_id: string | null
  region_id: string | null
  custom_role_id: string | null
  dashboard_view: string | null
  custom_role: unknown
  auth_user_id: string
}

export async function loadCalendarProfile(
  admin: SupabaseClient,
  authUserId: string
): Promise<{ profile: CalendarProfile } | { error: string }> {
  // org-scope-ok: the signed-in person's own row, by their verified auth id.
  const { data: profile, error: profileError } = await admin
    .from('users')
    .select('id, org_id, role, team_id, region_id, custom_role_id, dashboard_view')
    .eq('id', authUserId)
    .single()

  if (profileError || !profile?.org_id) {
    // Fallback: minimal fields in case a column is missing (not-yet-run migration)
    // org-scope-ok: the signed-in person's own row, by their verified auth id.
    const { data: minProfile, error: minError } = await admin
      .from('users')
      .select('id, org_id, role, team_id, region_id')
      .eq('id', authUserId)
      .single()

    if (minError || !minProfile?.org_id) {
      return { error: `Profile not found: ${minError?.message || profileError?.message}` }
    }
    return {
      profile: {
        ...minProfile,
        custom_role_id: null,
        dashboard_view: 'sales',
        custom_role: null,
        auth_user_id: authUserId,
      } as CalendarProfile,
    }
  }

  let customRole: unknown = null
  if (profile.custom_role_id) {
    const { data: cr } = await admin
      .from('custom_roles')
      .select(`id, name, display_name, role_permissions(permission:permissions(name))`)
      .eq('id', profile.custom_role_id)
      .eq('org_id', profile.org_id)
      .single()
    customRole = cr ?? null
  }

  return { profile: { ...profile, custom_role: customRole, auth_user_id: authUserId } as CalendarProfile }
}
