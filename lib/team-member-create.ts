/**
 * THE one way a person is added to a company (owner decision 2026-12-18): the Users screen (POST /api/admin/users) and the AI
 * connector's add_team_member (approved by the person on /ai-changes/<id>) both come here. Moved word for word out of the route,
 * so the gate, the role table (lib/role-presets.ts: admin / owner / operations only by an owner), the same-company check on every
 * role/team/region/manager id, the rollback when the profile insert fails, the owner-only permissions (money, admin:full, and
 * custom roles carrying them) and "only an owner chooses a password; everyone else invites" are the same for both.
 *
 * The new person always joins the caller's own company (`profile.org_id`); there is no way to name another one here.
 */
import { randomBytes } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { NO_LOGIN_BAN, writeCrmLoginColumn } from '@/lib/crm-login'

import { ACTOR_HEADER, actorIsOwner, customRoleGrantRefusal, lockMoneyPermissions, ownerOnlyPermissionIds } from '@/lib/money-permission-guard'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { roleChangeRefusal, SUB_LOGIN_REFUSAL, SUB_LOGIN_ROLE, UNKNOWN_ROLE } from '@/lib/role-presets'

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
  /** Not needed (ignored) with `no_login`. */
  password?: string
  /**
   * Invite instead of a password (everyone but an owner; the AI connector always): the auth user gets a random password nobody
   * sees and the CALLER emails them a set-your-password link (`sendTeamInviteEmail`, lib/team-invite-email.ts). Only an owner may choose a password.
   */
  invite?: boolean
  /**
   * No CRM login (pay emails only; Nathan 2026-12-22, crew members): the auth user gets a random password nobody sees and the auth
   * ban, no invite or reset email is sent, and no permissions are granted. An owner turns a login on later (lib/crm-login.ts).
   */
  no_login?: boolean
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
  | { ok: true; userId: string; moneyAccessRemoved: boolean; invited: boolean }
  | { ok: false; status: number; error: string; reason: 'forbidden' | 'bad_input' | 'admin_only' | 'foreign_ref' | 'email_taken' | 'auth_failed' | 'profile_failed' }

export async function createTeamMember(adminClient: SupabaseClient, actor: TeamMemberActor, input: TeamMemberInput): Promise<TeamMemberResult> {
  const profile = actor.profile
  if (!profile || !canAddTeamMembers(profile.role)) {
    return { ok: false, status: 403, error: 'Forbidden - Admin access required', reason: 'forbidden' }
  }
  const { email, full_name, phone, custom_role_id, team_id, region_id, manager_user_id, canvass_pin_visibility, dashboard_view } = input
  const role = input.role || 'sales_rep'
  const noLogin = input.no_login === true
  if (role === SUB_LOGIN_ROLE) return { ok: false, status: 400, error: SUB_LOGIN_REFUSAL, reason: 'bad_input' }
  const creatorIsOwner = await actorIsOwner(adminClient, actor.userId)
  // Only an owner chooses a password (security batch S1): everyone else's new person is invited to set their own.
  const invite = !noLogin && (input.invite === true || !creatorIsOwner)
  // No login / invite: nobody (not even the person adding them) knows the password. No login also hands out no permissions.
  const password = noLogin || invite ? randomBytes(32).toString('base64url') : input.password
  const permission_ids = noLogin ? [] : input.permission_ids

  if (noLogin) {
    if (!email || !full_name) return { ok: false, status: 400, error: 'Email and full name are required (the email is where their pay previews go)', reason: 'bad_input' }
    if (isOrgSuperuserRoleSlug(role)) return { ok: false, status: 400, error: 'An admin or owner needs a CRM login', reason: 'bad_input' }
  } else {
    if (!email || !password || !full_name) {
      return { ok: false, status: 400, error: 'Email, password, and full name are required', reason: 'bad_input' }
    }
    if (password.length < 6) {
      return { ok: false, status: 400, error: 'Password must be at least 6 characters', reason: 'bad_input' }
    }
  }

  const targetOrgId: string = profile.org_id

  // THE table of who may give which role (lib/role-presets.ts): admin / owner / operations only by an owner.
  const roleRefusal = roleChangeRefusal({ role: profile.role, isOwner: creatorIsOwner }, null, role)
  if (roleRefusal) {
    return roleRefusal === UNKNOWN_ROLE ? { ok: false, status: 400, error: roleRefusal, reason: 'bad_input' } : { ok: false, status: 403, error: roleRefusal, reason: 'admin_only' }
  }

  const badRef = await foreignOrgRef(adminClient, profile.org_id, { custom_role_id, team_id, region_id, manager_user_id })
  if (badRef) {
    return { ok: false, status: 400, error: `Invalid ${badRef}`, reason: 'foreign_ref' }
  }
  const customRefusal = await customRoleGrantRefusal(adminClient, creatorIsOwner, custom_role_id)
  if (customRefusal) {
    return { ok: false, status: 403, error: customRefusal, reason: 'admin_only' }
  }

  const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
    email,
    password: password as string,
    email_confirm: true,
    user_metadata: {
      full_name,
    },
    // No login: banned from the first second (the ban a deactivated person gets) and marked, so a reactivation never lifts it.
    ...(noLogin ? { ban_duration: NO_LOGIN_BAN, app_metadata: { crm_login: false } } : {}),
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
    role,
    custom_role_id: custom_role_id || null,
    team_id: team_id || null,
    region_id: region_id || null,
    manager_user_id: manager_user_id || null,
    org_id: targetOrgId,
    active: true,
    canvass_pin_visibility: canvass_pin_visibility || 'org',
    dashboard_view: dashboard_view === 'ops' ? 'ops' : 'sales',
  // The database owner-role guard (migration 202612220300) reads who is acting from this header.
  }).setHeader(ACTOR_HEADER, actor.userId)

  if (profileError) {
    console.error('Profile error:', profileError)
    await adminClient.auth.admin.deleteUser(authData.user.id)
    return { ok: false, status: 500, error: `Failed to create user profile: ${profileError.message}`, reason: 'profile_failed' }
  }
  // Own update after the insert (never in it): a database without the column still adds the person (the auth marker carries it).
  if (noLogin) await writeCrmLoginColumn(adminClient, targetOrgId, authData.user.id, false)

  // Money permissions and full access can only be given by an owner (use Settings > Money access).
  const requestedPermissionIds: string[] = Array.isArray(permission_ids) ? permission_ids : []
  const moneyIds = await ownerOnlyPermissionIds(adminClient)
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

  return { ok: true, userId: authData.user.id, moneyAccessRemoved, invited: invite }
}
