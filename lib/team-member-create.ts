/**
 * THE one way a person is added to a company (owner decision 2026-12-18): the Users screen (POST /api/admin/users) and the AI
 * connector's add_team_member (approved by the person on /ai-changes/<id>) both come here. Moved word for word out of the route,
 * so the gate, the "only an admin makes an admin" rule, the same-company check on every role/team/region/manager id, the
 * rollback when the profile insert fails and the owner-only money permissions are the same for both.
 *
 * The new person always joins the caller's own company (`profile.org_id`); there is no way to name another one here.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { actorIsOwner, lockMoneyPermissions, moneyPermissionIds } from '@/lib/money-permission-guard'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'

/** Who may add people (the Users screen's own door): admins / owners and the two regional manager roles. Never a field role. */
const ADD_TEAM_MEMBER_EXTRA_ROLES: readonly string[] = ['regional_manager', 'regional_setter_manager']

export function canAddTeamMembers(role: string | null | undefined): boolean {
  return isOrgSuperuserRoleSlug(role) || ADD_TEAM_MEMBER_EXTRA_ROLES.includes(String(role || ''))
}

type OrgRefs = { custom_role_id?: unknown; team_id?: unknown; region_id?: unknown; manager_user_id?: unknown }
const ORG_REF_TABLES: Array<[keyof OrgRefs, string]> = [
  ['custom_role_id', 'custom_roles'],
  ['team_id', 'teams'],
  ['region_id', 'regions'],
  ['manager_user_id', 'users'],
]

/** Every role/team/region/manager id in a user write must be a row of the caller's org (security audit H1). */
export async function foreignOrgRef(adminClient: SupabaseClient, orgId: string, refs: OrgRefs): Promise<string | null> {
  for (const [field, table] of ORG_REF_TABLES) {
    const value = refs[field]
    if (!value) continue
    if (typeof value !== 'string') return field
    const { data } = await adminClient.from(table).select('id').eq('id', value).eq('org_id', orgId).maybeSingle()
    if (!data) return field
  }
  return null
}

export type TeamMemberInput = {
  email: string
  password: string
  full_name: string
  phone?: string | null
  role?: string | null
  custom_role_id?: string | null
  team_id?: string | null
  region_id?: string | null
  manager_user_id?: string | null
  permission_ids?: unknown
  canvass_pin_visibility?: string | null
  dashboard_view?: string | null
}

export type TeamMemberActor = { userId: string; profile: { org_id: string; role: string } | null | undefined }

export type TeamMemberResult =
  | { ok: true; userId: string; moneyAccessRemoved: boolean }
  | { ok: false; status: number; error: string; reason: 'forbidden' | 'bad_input' | 'admin_only' | 'foreign_ref' | 'email_taken' | 'auth_failed' | 'profile_failed' }

export async function createTeamMember(adminClient: SupabaseClient, actor: TeamMemberActor, input: TeamMemberInput): Promise<TeamMemberResult> {
  const profile = actor.profile
  if (!profile || !canAddTeamMembers(profile.role)) {
    return { ok: false, status: 403, error: 'Forbidden - Admin access required', reason: 'forbidden' }
  }
  const { email, password, full_name, phone, role, custom_role_id, team_id, region_id, manager_user_id, permission_ids, canvass_pin_visibility, dashboard_view } = input

  if (!email || !password || !full_name) {
    return { ok: false, status: 400, error: 'Email, password, and full name are required', reason: 'bad_input' }
  }
  if (password.length < 6) {
    return { ok: false, status: 400, error: 'Password must be at least 6 characters', reason: 'bad_input' }
  }

  const targetOrgId: string = profile.org_id

  if (isOrgSuperuserRoleSlug(role) && !isOrgSuperuserRoleSlug(profile.role)) {
    return { ok: false, status: 403, error: 'Only an admin can create an admin', reason: 'admin_only' }
  }

  const badRef = await foreignOrgRef(adminClient, profile.org_id, { custom_role_id, team_id, region_id, manager_user_id })
  if (badRef) {
    return { ok: false, status: 400, error: `Invalid ${badRef}`, reason: 'foreign_ref' }
  }

  const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      full_name,
    },
  })

  if (authError) {
    console.error('Auth error:', authError)
    if (authError.message.includes('already been registered')) {
      return { ok: false, status: 400, error: 'A user with this email already exists', reason: 'email_taken' }
    }
    return { ok: false, status: 400, error: authError.message, reason: 'auth_failed' }
  }

  if (!authData.user) {
    return { ok: false, status: 500, error: 'Failed to create auth user', reason: 'auth_failed' }
  }

  const { error: profileError } = await adminClient.from('users').insert({
    id: authData.user.id,
    email,
    full_name,
    phone: phone || null,
    role: role || 'sales_rep',
    custom_role_id: custom_role_id || null,
    team_id: team_id || null,
    region_id: region_id || null,
    manager_user_id: manager_user_id || null,
    org_id: targetOrgId,
    active: true,
    canvass_pin_visibility: canvass_pin_visibility || 'org',
    dashboard_view: dashboard_view === 'ops' ? 'ops' : 'sales',
  })

  if (profileError) {
    console.error('Profile error:', profileError)
    await adminClient.auth.admin.deleteUser(authData.user.id)
    return { ok: false, status: 500, error: `Failed to create user profile: ${profileError.message}`, reason: 'profile_failed' }
  }

  // Money permissions can only be given by an owner (use Settings > Money access).
  const requestedPermissionIds: string[] = Array.isArray(permission_ids) ? permission_ids : []
  const moneyIds = await moneyPermissionIds(adminClient)
  const creatorIsOwner = await actorIsOwner(adminClient, actor.userId)
  const newUserPermissionIds = lockMoneyPermissions(requestedPermissionIds, [], moneyIds, creatorIsOwner)
  // The screen says so (never a silent drop): the person is created without the money access that was ticked.
  const moneyAccessRemoved = !creatorIsOwner && requestedPermissionIds.some((id) => moneyIds.has(id))
  if (newUserPermissionIds.length > 0) {
    const permissionInserts = newUserPermissionIds.map((permId: string) => ({
      org_id: targetOrgId,
      user_id: authData.user.id,
      permission_id: permId,
      granted_by: actor.userId,
    }))

    const { error: permError } = await adminClient.from('user_permissions').insert(permissionInserts)

    if (permError) {
      console.error('Permission error:', permError)
    }
  }

  return { ok: true, userId: authData.user.id, moneyAccessRemoved }
}
