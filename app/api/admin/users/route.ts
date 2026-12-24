import { sendPasswordResetEmail, sendSignInEmailChangedNotice } from '@/lib/password-reset-email'
import { sendTeamInviteEmail } from '@/lib/team-invite-email'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi, type AuthContext } from '@/lib/auth'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { isMissingColumn } from '@/lib/supabase/errors'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgCategories } from '@/lib/categories-db'
import { resolveCategoryLimitInput } from '@/lib/category-scope'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'
import { canAddTeamMembers, createTeamMember, foreignOrgRef } from '@/lib/team-member-create'
import { endAllConnections } from '@/lib/ai-connector/store'
import { crmLoginState, enableCrmLogin, NO_LOGIN_BAN, signOutEverywhere } from '@/lib/crm-login'
import { ACTOR_HEADER, actorIsOwner, customRoleGrantRefusal, isAdminOrOwnerAccount } from '@/lib/money-permission-guard'
import { assignableRoles, roleChangeRefusal, SUB_LOGIN_REFUSAL, SUB_LOGIN_ROLE } from '@/lib/role-presets'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export async function POST(request: NextRequest) {
  try {
    let user: AuthContext['authUser']
    let profile: AuthContext['profile']
    try {
      ;({ authUser: user, profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    if (!profile || !canAddTeamMembers(profile.role)) {
      return NextResponse.json({ error: 'Forbidden - Admin access required' }, { status: 403 })
    }

    const body = await request.json()

    // New users always join the admin's own company. A body org_id may only repeat it.
    if (body?.org_id && body.org_id !== profile.org_id) {
      return NextResponse.json({ error: 'Cannot create users in a different organization' }, { status: 403 })
    }

    // The ONE writer (lib/team-member-create.ts), shared with the AI connector's add_team_member.
    const result = await createTeamMember(adminClient, { userId: user.id, profile }, body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    // Only an owner chooses a password; anyone else's new person gets the set-your-password invite (the AI connector's email).
    // The person is saved either way; a mail failure is told, never undone (Send Reset works from the Users screen).
    let inviteSent: boolean | null = null
    if (result.invited) {
      try {
        inviteSent = (await sendTeamInviteEmail(adminClient, { orgId: profile.org_id, email: body.email })).ok
      } catch (e) {
        console.error('Create user: invite email failed', e instanceof Error ? e.message : e)
        inviteSent = false
      }
    }

    return NextResponse.json({
      success: true,
      invited: result.invited,
      inviteSent,
      moneyAccessRemoved: result.moneyAccessRemoved,
      user: {
        id: result.userId,
        email: body.email,
        full_name: body.full_name,
      },
    })
  } catch (error) {
    console.error('Create user error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  try {
    let user: AuthContext['authUser']
    let profile: AuthContext['profile']
    try {
      ;({ authUser: user, profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get users with all related data (without self-join for manager)
    const { data: users, error } = await adminClient
      .from('users')
      .select(`
        *,
        teams(*),
        regions(*),
        custom_roles(*)
      `)
      .eq('org_id', profile.org_id)
      .order('full_name')

    if (error) {
      return NextResponse.json({ error: `Users query failed: ${error.message}` }, { status: 500 })
    }

    // Manually add manager info
    const usersWithManagers = (users || []).map(u => {
      const manager = u.manager_user_id 
        ? users?.find(m => m.id === u.manager_user_id)
        : null
      return {
        ...u,
        manager: manager ? { id: manager.id, full_name: manager.full_name, email: manager.email, role: manager.role } : null
      }
    })

  // Get teams, regions, custom roles, permissions, and presets
  const [teamsRes, regionsRes, rolesRes, permsRes, presetsRes] = await Promise.all([
    adminClient.from('teams').select('*').eq('org_id', profile.org_id).order('name'),
    adminClient.from('regions').select('*').eq('org_id', profile.org_id).order('name'),
    adminClient.from('custom_roles').select('*').eq('org_id', profile.org_id).order('hierarchy_level', { ascending: false }),
    adminClient.from('permissions').select('*').order('category').order('display_name'),
    adminClient.from('permission_presets').select(`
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
    `).eq('org_id', profile.org_id).order('sort_order'),
  ])

    return NextResponse.json({ 
      users: usersWithManagers.map(u => ({
        ...u,
        team: u.teams,
        region: u.regions,
        custom_role: u.custom_roles,
      })),
      teams: teamsRes.data || [],
      regions: regionsRes.data || [],
      customRoles: rolesRes.data || [],
      permissions: permsRes.data || [],
      permissionPresets: presetsRes.data || [],
      currentUserOrgId: profile.org_id,
      canLimitCategories: isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile),
      // The same rule PATCH enable_login enforces (lib/crm-login.ts). Also: only an owner chooses a new person's password.
      canTurnOnLogin: isOwnerProfile(profile),
      // The roles this person may give (lib/role-presets.ts table), the same rule POST / PUT enforce.
      assignableRoles: assignableRoles(profile.role, isOwnerProfile(profile)),
      categories: await loadOrgCategories(adminClient, profile.org_id),
    })
  } catch (err) {
    console.error('GET /api/admin/users error:', err)
    return NextResponse.json({ error: `Server error: ${err instanceof Error ? err.message : 'unknown'}` }, { status: 500 })
  }
}

// PUT - Update a user
export async function PUT(request: NextRequest) {
  let user: AuthContext['authUser']
  let profile: AuthContext['profile']
  try {
    ;({ authUser: user, profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()

  if (
    !profile ||
    !(isOrgSuperuserRoleSlug(profile.role) ||
      ['regional_manager', 'regional_setter_manager', 'sales_manager', 'setter_manager'].includes(
        profile.role,
      ))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await request.json()
  const { id, email, phone, full_name, role, custom_role_id, team_id, region_id, manager_user_id, active, canvass_pin_visibility, show_in_reports, can_receive_appointments, dashboard_view, category_limit } = body

  if (!id) {
    return NextResponse.json({ error: 'User ID is required' }, { status: 400 })
  }

  // Verify target user is in same org
  const { data: targetUser } = await adminClient
    .from('users')
    .select('org_id, email, role, custom_role_id, is_super_admin, active')
    .eq('id', id)
    .single()

  if (!targetUser || targetUser.org_id !== profile.org_id) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 })
  }

  // Security audit H1 (2026-11-07): managers may edit users, but not admins/owners, not roles, and nobody
  // changes their own role or switches themselves off.
  const callerIsSuperuser = isOrgSuperuserRoleSlug(profile.role)
  const isSelf = id === user.id
  if (!callerIsSuperuser && isOrgSuperuserRoleSlug(targetUser.role)) {
    return NextResponse.json({ error: 'Only an admin can edit an admin' }, { status: 403 })
  }
  const roleChanges = role !== undefined && role !== targetUser.role
  const customRoleChanges = custom_role_id !== undefined && (custom_role_id || null) !== (targetUser.custom_role_id ?? null)
  const emailChanges = !!email && email !== targetUser.email
  const activeChanges = active !== undefined && active !== (targetUser.active !== false)
  if (roleChanges) {
    if (role === SUB_LOGIN_ROLE) return NextResponse.json({ error: SUB_LOGIN_REFUSAL }, { status: 400 })
    if (!callerIsSuperuser) {
      return NextResponse.json({ error: 'Only an admin can change roles' }, { status: 403 })
    }
    if (isSelf) {
      return NextResponse.json({ error: 'You cannot change your own role' }, { status: 403 })
    }
  }
  if (isSelf && customRoleChanges) {
    return NextResponse.json({ error: 'You cannot change your own role' }, { status: 403 })
  }
  if (isSelf && active === false) {
    return NextResponse.json({ error: 'You cannot deactivate yourself' }, { status: 403 })
  }
  // Security batch S1 (2026-12-22): only an owner changes an owner's, admin's or operations person's email, sign-in, role or custom role, and only
  // an owner gives or takes away admin / owner / operations (THE table, lib/role-presets.ts). Read from the database, never the body.
  const callerIsOwner = (roleChanges || customRoleChanges || emailChanges || activeChanges) ? await actorIsOwner(adminClient, user.id) : false
  // Protected = owner (is_super_admin or role owner), admin, operations (lib/money-permission-guard.ts isAdminOrOwnerAccount).
  if (!callerIsOwner && (emailChanges || activeChanges || roleChanges || customRoleChanges) && isAdminOrOwnerAccount(targetUser)) {
    return NextResponse.json({ error: 'Only an owner can change the email, sign-in, role or custom role of an owner, admin or operations person.' }, { status: 403 })
  }
  if (roleChanges) {
    const refusal = roleChangeRefusal({ role: profile.role, isOwner: callerIsOwner }, targetUser.role ?? null, String(role))
    if (refusal) return NextResponse.json({ error: refusal }, { status: 403 })
  }
  const badRef = await foreignOrgRef(adminClient, profile.org_id, { custom_role_id, team_id, region_id, manager_user_id })
  if (badRef) {
    return NextResponse.json({ error: `Invalid ${badRef}` }, { status: 400 })
  }
  if (customRoleChanges) {
    const refusal = await customRoleGrantRefusal(adminClient, callerIsOwner, custom_role_id, targetUser.custom_role_id)
    if (refusal) return NextResponse.json({ error: refusal }, { status: 403 })
  }

  // Work category limit: owners / admins only, never the person themselves, slugs must be on THIS company's list.
  let categoryLimitValue: string[] | null | undefined
  if (category_limit !== undefined) {
    if (!(callerIsSuperuser || isSuperAdmin(profile)) || isSelf) {
      return NextResponse.json({ error: 'Only an admin can limit work categories' }, { status: 403 })
    }
    const parsed = resolveCategoryLimitInput(await loadOrgCategories(adminClient, profile.org_id), category_limit)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    categoryLimitValue = parsed.value
  }

  // Handle email change - requires updating Supabase Auth
  if (email && email !== targetUser.email) {
    // Only admins can change email addresses
    if (!isOrgSuperuserRoleSlug(profile.role)) {
      return NextResponse.json({ error: 'Only admins can change email addresses' }, { status: 403 })
    }

    // Check if email is already in use
    // org-scope-ok: sign-in emails are unique across every company (one auth.users table), so this check is global on purpose
    const { data: existingUser } = await adminClient
      .from('users')
      .select('id')
      .eq('email', email)
      .neq('id', id)
      .single()

    if (existingUser) {
      return NextResponse.json({ error: 'Email address is already in use' }, { status: 400 })
    }

    // Update email in Supabase Auth
    const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(id, {
      email: email,
      email_confirm: true,
    })

    if (authUpdateError) {
      console.error('Auth email update error:', authUpdateError)
      console.error('admin/users: email update failed:', authUpdateError.message)
      return NextResponse.json({ error: 'Failed to update email' }, { status: 500 })
    }
  }

  const updateData: Record<string, unknown> = {}
  if (email !== undefined) updateData.email = email
  if (phone !== undefined) updateData.phone = phone || null
  if (full_name !== undefined) updateData.full_name = full_name
  if (role !== undefined) updateData.role = role
  if (custom_role_id !== undefined) updateData.custom_role_id = custom_role_id || null
  if (team_id !== undefined) updateData.team_id = team_id || null
  if (region_id !== undefined) updateData.region_id = region_id || null
  if (manager_user_id !== undefined) updateData.manager_user_id = manager_user_id || null
  if (active !== undefined) updateData.active = active
  if (canvass_pin_visibility !== undefined) updateData.canvass_pin_visibility = canvass_pin_visibility
  if (show_in_reports !== undefined) updateData.show_in_reports = show_in_reports
  if (can_receive_appointments !== undefined) updateData.can_receive_appointments = can_receive_appointments
  if (dashboard_view !== undefined) updateData.dashboard_view = dashboard_view
  if (categoryLimitValue !== undefined) updateData.category_limit = categoryLimitValue

  const { error: updateError } = await adminClient
    .from('users')
    .update(updateData)
    .eq('id', id)
    .eq('org_id', profile.org_id)
    // The database owner-role guard (migration 202612220300) reads who is acting from this header.
    .setHeader(ACTOR_HEADER, user.id)

  if (updateError) {
    console.error('Update user error:', updateError)
    if (categoryLimitValue !== undefined && isMissingColumn(updateError, 'category_limit')) {
      return NextResponse.json({ error: 'Work category limits are not ready yet (a database update is still pending). Nothing was changed.' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 })
  }

  // The old address hears about it (a takeover warning). After the save; a mail failure never undoes it.
  if (emailChanges) {
    await sendSignInEmailChangedNotice({
      orgId: profile.org_id,
      oldEmail: String(targetUser.email),
      newEmail: String(email),
      changedBy: String(profile.full_name || profile.email || 'an administrator'),
    })
  }

  if (active !== undefined) {
    // Switched off: their AI apps end now, so turning the person back on never brings an old connection back.
    const aiEnded = active !== false || (await endAllConnections(adminClient, profile.org_id, id, 'user_inactive'))
    try {
      if (active === false) {
        // Banned (no new sign-in or refresh) and every session ended now (lib/crm-login.ts).
        const out = await signOutEverywhere(adminClient, id)
        if (!out.banned) {
          return NextResponse.json({ success: true, warning: 'Switched off, but their sign-in could not be blocked. Try again.' })
        }
        if (!aiEnded) return NextResponse.json({ success: true, warning: 'Switched off, but their connected AI apps could not be disconnected. Disconnect them under AI connector.' })
      } else {
        // Turning a no-login person back on keeps them unable to sign in (lib/crm-login.ts); unreadable = keep the ban (fail closed).
        const login = await crmLoginState(adminClient, profile.org_id, id)
        if (login === 'on') {
          const { error: unbanErr } = await adminClient.auth.admin.updateUserById(id, {
            ban_duration: 'none',
          })
          if (unbanErr) console.error('Enable user: auth unban', unbanErr)
        } else {
          const { error: keepErr } = await adminClient.auth.admin.updateUserById(id, { ban_duration: NO_LOGIN_BAN })
          if (keepErr) console.error('Enable user: keep no-login ban', keepErr)
          if (login === 'unknown') return NextResponse.json({ success: true, warning: 'Turned on, but sign-in stays off: their login could not be checked. Use Turn on login if they should sign in.' })
        }
      }
    } catch (authSyncErr) {
      console.error('Auth ban sync for user', id, authSyncErr)
    }
  }

  return NextResponse.json({ success: true })
}

// DELETE - not offered. A person is deactivated (PUT active:false), never deleted (owner decision 2026-12-02).
export async function DELETE() {
  try {
    await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return NextResponse.json(
    { error: 'People are not deleted. Deactivate this person instead.', code: 'deactivate_instead', canDeactivate: true },
    { status: 405, headers: { Allow: 'GET, POST, PUT, PATCH' } }
  )
}

// PATCH - Send password reset email
export async function PATCH(request: NextRequest) {
  try {
    let user: AuthContext['authUser']
    let profile: AuthContext['profile']
    try {
      ;({ authUser: user, profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    if (!profile || !canAddTeamMembers(profile.role)) {
      return NextResponse.json({ error: 'Forbidden - Admin access required' }, { status: 403 })
    }

    const body = await request.json()
    const { userId, action } = body

    if (!userId || !['reset_password', 'enable_login', 'login_state'].includes(action)) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    }

    // Verify target user is in same org
    const { data: targetUser } = await adminClient
      .from('users')
      .select('org_id, email, active')
      .eq('id', userId)
      .single()

    if (!targetUser || targetUser.org_id !== profile.org_id) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    // No-login people (pay emails only, lib/crm-login.ts): a reset link would not let them in; only an owner turns a login on.
    const login = await crmLoginState(adminClient, profile.org_id, userId)
    // The edit sheet asks this (works before the crm_login column exists: the auth marker answers).
    if (action === 'login_state') return NextResponse.json({ state: login, canTurnOnLogin: isOwnerProfile(profile) })
    if (action === 'enable_login') {
      if (!isOwnerProfile(profile)) return NextResponse.json({ error: 'Only an owner can turn on a CRM login.' }, { status: 403 })
      if (targetUser.active === false) return NextResponse.json({ error: 'Turn this person back on first.' }, { status: 409 })
      if (login === 'on') return NextResponse.json({ success: true, message: 'They already have a login' })
      if (!(await enableCrmLogin(adminClient, profile.org_id, userId))) return NextResponse.json({ error: 'Could not turn on their login' }, { status: 500 })
      const sentLogin = await sendPasswordResetEmail(adminClient, {
        orgId: targetUser.org_id,
        email: targetUser.email,
        intro: 'You can now sign in. Use the button below to set your password.',
      })
      return NextResponse.json({ success: true, message: sentLogin.ok ? 'Login turned on. They were emailed a link to set a password.' : 'Login turned on, but the email could not be sent. Use Send Reset.' })
    }
    // 'unknown' (auth unreadable twice) does not block an ordinary reset: the sign-in ban still keeps a no-login person out.
    if (login === 'off') {
      return NextResponse.json({ error: 'This person has no CRM login. An owner can turn one on.', code: 'no_login' }, { status: 409 })
    }

    const sent = await sendPasswordResetEmail(adminClient, {
      orgId: targetUser.org_id,
      email: targetUser.email,
      intro: "You've been sent a password reset link by your administrator.",
    })
    if (!sent.ok) {
      return sent.reason === 'no_app_url'
        ? NextResponse.json({ error: 'The app address is not configured, so a reset link cannot be built.' }, { status: 500 })
        : NextResponse.json({ error: 'Failed to generate reset link' }, { status: 500 })
    }

    return NextResponse.json({ success: true, message: 'Password reset email sent' })

  } catch (error) {
    console.error('Password reset error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
