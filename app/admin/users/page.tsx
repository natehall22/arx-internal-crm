'use client'

import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { useEffect, useRef, useState } from 'react'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import Link from 'next/link'
import { offeredPresets, presetDescription, roleOffered, USER_ROLE_CHOICES } from '@/lib/role-presets'
import { getRoleDisplayName, isOrgSuperuserRoleSlug, permissionCategories } from '@/lib/permissions'
import type { User, Team, Region, UserRole, CustomRole } from '@/lib/types/database'
import EmployeeAgreementPanel from '@/components/employee-agreements/EmployeeAgreementPanel'
import { toast } from '@/components/ui/toast'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/field'
import { filterUsers } from '@/lib/users-filter'
import { Search } from 'lucide-react'
import { defaultsToNoLogin } from '@/lib/crm-login-rule'
import { roofingOr } from '@/lib/org-profile'
import { activeCategories, type Category } from '@/lib/categories'
import { NO_CATEGORY } from '@/lib/category-scope'

type Permission = {
  id: string
  name: string
  display_name: string
  category: string
}

type UserPermission = {
  id: string
  permission_id: string
  granted_at: string
  permissions?: Permission
}

type UserWithDetails = User & {
  team?: Team | null
  region?: Region | null
  custom_role?: CustomRole | null
  manager?: User | null
  /** false = no CRM login (pay emails only; lib/crm-login.ts). Absent before migration 202612220110. */
  crm_login?: boolean | null
}

const legacyRoleOptions: UserRole[] = [...USER_ROLE_CHOICES]


// Permission preset type from database
type PermissionPreset = {
  id: string
  name: string
  description: string | null
  base_role: string
  color: string
  is_system: boolean
  preset_permissions: {
    permission_id: string
    permissions: Permission
  }[]
}

export default function UsersPage() {
  /** Door knocking switched off (Settings → Features): no canvass pin-visibility settings. */
  const orgFeatures = useOrgFeatures()
  const canvassingOn = orgFeatures.canvassing
  const orgProfile = useOrgProfile()
  const orgTerms = orgProfile.terms
  const rw = <T extends string>(roofing: T, other: T): T => roofingOr(orgProfile, roofing, other)
  const [users, setUsers] = useState<UserWithDetails[]>([])
  const editLinkUsed = useRef(false)
  const [teams, setTeams] = useState<Team[]>([])
  const [regions, setRegions] = useState<Region[]>([])
  const [customRoles, setCustomRoles] = useState<CustomRole[]>([])
  const [allPermissions, setAllPermissions] = useState<Permission[]>([])
  const [permissionPresets, setPermissionPresets] = useState<PermissionPreset[]>([])
  const [loading, setLoading] = useState(true)
  const [editingUser, setEditingUser] = useState<UserWithDetails | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [userPermissions, setUserPermissions] = useState<UserPermission[]>([])
  const [formRole, setFormRole] = useState<UserRole>('sales_rep')
  const [formCustomRoleId, setFormCustomRoleId] = useState('')
  const [formTeamId, setFormTeamId] = useState('')
  const [formRegionId, setFormRegionId] = useState('')
  const [formManagerId, setFormManagerId] = useState('')
  const [formCanvassVisibility, setFormCanvassVisibility] = useState<'own' | 'team' | 'region' | 'org' | 'territory'>('org')
  const [formShowInReports, setFormShowInReports] = useState(true)
  const [formCanReceiveAppointments, setFormCanReceiveAppointments] = useState<boolean | null>(null)
  const [formDashboardView, setFormDashboardView] = useState<'sales' | 'ops'>('sales')
  const [categories, setCategories] = useState<Category[]>([])
  const [canLimitCategories, setCanLimitCategories] = useState(false)
  // null = All (no limit). Otherwise the slugs (and NO_CATEGORY) this person may see.
  const [formCategoryLimit, setFormCategoryLimit] = useState<string[] | null>(null)
  const [formEmail, setFormEmail] = useState('')
  const [formPhone, setFormPhone] = useState('')
  const [formFullName, setFormFullName] = useState('')
  const [sendingReset, setSendingReset] = useState(false)
  // Create user form fields
  const [createEmail, setCreateEmail] = useState('')
  const [createFullName, setCreateFullName] = useState('')
  const [createPhone, setCreatePhone] = useState('')
  const [createPassword, setCreatePassword] = useState('')
  // "No CRM login (pay emails only)": the one default rule (lib/crm-login-rule.ts) — a crew member who is not a lead has none.
  const [createNoLogin, setCreateNoLogin] = useState(false)
  const [createCrewLead, setCreateCrewLead] = useState(false)
  const [canTurnOnLogin, setCanTurnOnLogin] = useState(false)
  // The roles this person may give (server: lib/role-presets.ts table). null = not loaded yet (show none extra).
  const [assignable, setAssignable] = useState<string[] | null>(null)
  // The person being edited has no CRM login: asked from the server (the auth marker answers even before the crm_login column exists).
  const [editNoLogin, setEditNoLogin] = useState(false)
  const editingIdRef = useRef<string | null>(null)
  const [selectedPreset, setSelectedPreset] = useState<string>('')
  const [createPermissions, setCreatePermissions] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filterRole, setFilterRole] = useState<string>('')
  const [filterTeam, setFilterTeam] = useState<string>('')
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState<'list' | 'hierarchy'>('list')

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      const response = await fetch('/api/admin/users')
      if (!response.ok) {
        const err = await response.json()
        setError(err.error || 'Failed to load data')
        setLoading(false)
        return
      }
      
      const data = await response.json()
      setUsers(data.users || [])
      setTeams(data.teams || [])
      setRegions(data.regions || [])
      setCustomRoles(data.customRoles || [])
      setAllPermissions(data.permissions || [])
      setPermissionPresets(data.permissionPresets || [])
      setCategories(data.categories || [])
      setCanLimitCategories(data.canLimitCategories === true)
      setCanTurnOnLogin(data.canTurnOnLogin === true)
      setAssignable(Array.isArray(data.assignableRoles) ? data.assignableRoles : [])
    } catch (err) {
      setError('Failed to load data')
    }
    setLoading(false)
  }

  const loadUserPermissions = async (userId: string) => {
    try {
      const response = await fetch(`/api/admin/user-permissions?userId=${userId}`)
      if (response.ok) {
        const data = await response.json()
        // Convert permission_ids to UserPermission format for compatibility
        const perms = (data.permission_ids || []).map((permId: string) => {
          const perm = allPermissions.find(p => p.id === permId)
          return {
            id: permId,
            permission_id: permId,
            granted_at: new Date().toISOString(),
            permissions: perm,
          }
        })
        setUserPermissions(perms)
      }
    } catch {
      // Ignore errors
    }
  }

  const togglePermission = async (permissionName: string) => {
    if (!editingUser) return
    
    const permission = allPermissions.find(p => p.name === permissionName)
    if (!permission) return

    const existingPerm = userPermissions.find(
      up => up.permissions?.name === permissionName
    )

    // Build new permission list
    let newPermIds: string[]
    if (existingPerm) {
      // Remove permission
      newPermIds = userPermissions
        .filter(up => up.permission_id !== permission.id)
        .map(up => up.permission_id)
    } else {
      // Add permission
      newPermIds = [...userPermissions.map(up => up.permission_id), permission.id]
    }

    try {
      const response = await fetch('/api/admin/user-permissions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: editingUser.id,
          permission_ids: newPermIds,
        }),
      })

      if (response.ok) {
        await loadUserPermissions(editingUser.id)
      }
    } catch {
      // Ignore errors
    }
  }

  const hasPermission = (permissionName: string) => {
    return userPermissions.some(up => up.permissions?.name === permissionName)
  }

  const resetCreateForm = () => {
    setCreateEmail('')
    setCreateFullName('')
    setCreatePhone('')
    setCreatePassword('')
    setCreateNoLogin(false)
    setCreateCrewLead(false)
    setFormRole('sales_rep')
    setFormCustomRoleId('')
    setFormTeamId('')
    setFormRegionId('')
    setFormManagerId('')
    setFormCanvassVisibility('org')
    setFormDashboardView('sales')
    setSelectedPreset('')
    setCreatePermissions(new Set())
    setError(null)
  }

  // The default follows the role and the crew-lead choice; the box can still be changed after.
  useEffect(() => {
    if (showCreateModal) setCreateNoLogin(defaultsToNoLogin({ role: formRole, crewLead: createCrewLead }))
  }, [formRole, createCrewLead, showCreateModal])

  const openCreateModal = () => {
    resetCreateForm()
    setShowCreateModal(true)
  }

  const handlePresetSelect = (presetId: string) => {
    setSelectedPreset(presetId)
    const preset = permissionPresets.find(p => p.id === presetId)
    if (preset) {
      setFormRole(preset.base_role as UserRole)
      setFormDashboardView(preset.base_role === 'operations' ? 'ops' : 'sales')
      // Get permission IDs from preset
      const permIds = new Set<string>()
      preset.preset_permissions.forEach(pp => {
        permIds.add(pp.permission_id)
      })
      setCreatePermissions(permIds)
    } else {
      setCreatePermissions(new Set())
    }
  }

  const toggleCreatePermission = (permId: string) => {
    const newPerms = new Set(createPermissions)
    if (newPerms.has(permId)) {
      newPerms.delete(permId)
    } else {
      newPerms.add(permId)
    }
    setCreatePermissions(newPerms)
    // Clear preset selection since permissions were manually changed
    setSelectedPreset('')
  }

  const getPermissionsByCategory = () => {
    const grouped: Record<string, Permission[]> = {}
    for (const perm of allPermissions) {
      if (!grouped[perm.category]) {
        grouped[perm.category] = []
      }
      grouped[perm.category].push(perm)
    }
    return grouped
  }

  const permsByCategory = getPermissionsByCategory()

  const handleCreateUser = async () => {
    if (!createEmail.trim() || !createFullName.trim()) {
      setError('Email and full name are required')
      return
    }

    // Only an owner chooses a password (the same rule the route enforces); anyone else's new person is emailed an invite.
    if (!createNoLogin && canTurnOnLogin && (!createPassword || createPassword.length < 6)) {
      setError('Password must be at least 6 characters')
      return
    }

    setSaving(true)
    setError(null)

    try {
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: createEmail.trim(),
          ...(createNoLogin ? { no_login: true } : canTurnOnLogin ? { password: createPassword } : {}),
          full_name: createFullName.trim(),
          phone: createPhone.trim() || null,
          role: formRole,
          custom_role_id: formCustomRoleId || null,
          team_id: formTeamId || null,
          region_id: formRegionId || null,
          manager_user_id: formManagerId || null,
          canvass_pin_visibility: formCanvassVisibility,
          dashboard_view: formDashboardView,
          permission_ids: Array.from(createPermissions),
        }),
      })

      const result = await response.json()

      if (!response.ok) {
        setError(result.error || 'Failed to create user')
        setSaving(false)
        return
      }

      setShowCreateModal(false)
      resetCreateForm()
      await loadData()
      if (result.invited && result.inviteSent === false) toast.error('User created, but the invite email could not be sent. Use Send Reset for them.')
      else if (result.invited) toast.success('User created. They were emailed a link to set their password.')
      if (result.moneyAccessRemoved) toast.error('User created without money access. Only the owner can give money access \u2014 ask them to finish this user.')
    } catch {
      setError('Failed to create user')
    }
    setSaving(false)
  }

  const handleEdit = async (user: UserWithDetails) => {
    setEditingUser(user)
    setEditNoLogin(user.crm_login === false)
    editingIdRef.current = user.id
    void fetch('/api/admin/users', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: user.id, action: 'login_state' }) })
      .then(async (r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || editingIdRef.current !== user.id) return
        if (d.state === 'off') setEditNoLogin(true)
        if (d.state === 'on') setEditNoLogin(false)
        if (typeof d.canTurnOnLogin === 'boolean') setCanTurnOnLogin(d.canTurnOnLogin)
      })
      .catch(() => undefined)
    setFormRole(user.role as UserRole)
    setFormCustomRoleId(user.custom_role_id || '')
    setFormTeamId(user.team_id || '')
    setFormRegionId(user.region_id || '')
    setFormManagerId(user.manager_user_id || '')
    setFormCanvassVisibility((user as any).canvass_pin_visibility || 'org')
    setFormShowInReports((user as any).show_in_reports !== false) // Default true if not set
    setFormCanReceiveAppointments((user as any).can_receive_appointments ?? null)
    setFormDashboardView((user as any).dashboard_view || 'sales')
    setFormCategoryLimit(Array.isArray((user as any).category_limit) ? ((user as any).category_limit as string[]) : null)
    setFormEmail(user.email || '')
    setFormPhone((user as any).phone || '')
    setFormFullName(user.full_name || '')
    setError(null)
    await loadUserPermissions(user.id)
  }

  // /admin/users?edit=<id> (the Team page's "Edit role & permissions") opens that person's edit sheet, once.
  useEffect(() => {
    if (editLinkUsed.current || users.length === 0) return
    editLinkUsed.current = true
    const wanted = new URLSearchParams(window.location.search).get('edit')
    const user = wanted ? users.find((u) => u.id === wanted) : null
    if (user) void handleEdit(user)
  }, [users]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async () => {
    if (!editingUser) return

    setSaving(true)
    setError(null)

    try {
      const response = await fetch('/api/admin/users', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingUser.id,
          email: formEmail !== editingUser.email ? formEmail : undefined,
          phone: formPhone,
          full_name: formFullName !== editingUser.full_name ? formFullName : undefined,
          role: formRole,
          custom_role_id: formCustomRoleId || null,
          team_id: formTeamId || null,
          region_id: formRegionId || null,
          manager_user_id: formManagerId || null,
          canvass_pin_visibility: formCanvassVisibility,
          show_in_reports: formShowInReports,
          can_receive_appointments: formCanReceiveAppointments,
          dashboard_view: formDashboardView,
          // Sent only when an admin changed it, so a save by anyone else never touches it.
          ...(canLimitCategories && JSON.stringify(formCategoryLimit) !== JSON.stringify((editingUser as any).category_limit ?? null) ? { category_limit: formCategoryLimit } : {}),
        }),
      })

      if (!response.ok) {
        const err = await response.json()
        setError(err.error || 'Failed to update user')
      } else {
        setEditingUser(null)
        await loadData()
      }
    } catch {
      setError('Failed to update user')
    }
    setSaving(false)
  }

  const getUserRoleDisplay = (user: UserWithDetails) => {
    if (user.custom_role) {
      return user.custom_role.display_name
    }
    return getRoleDisplayName(user.role as UserRole)
  }

  // The ONE place that activates / deactivates a person (toggle button and the delete-refused offer).
  const setUserActive = async (user: UserWithDetails, active: boolean) => {
    const action = active ? 'activate' : 'deactivate'
    try {
      const response = await fetch('/api/admin/users', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: user.id, active }),
      })

      if (response.ok) {
        const body = await response.json().catch(() => ({}))
        if (body?.warning) toast.error(body.warning)
        await loadData()
      } else {
        const err = await response.json().catch(() => ({}))
        toast.error(err.error || `Could not ${action} this user`)
      }
    } catch {
      toast.error(`Could not ${action} this user`)
    }
  }

  const handleToggleActive = async (user: UserWithDetails) => {
    const action = user.active ? 'deactivate' : 'activate'
    if (!(await confirmDialog({ title: `${action.charAt(0).toUpperCase() + action.slice(1)} ${user.full_name || 'this user'}?` }))) return
    await setUserActive(user, !user.active)
  }

  // Owner only (the same rule the route enforces): lift the no-login ban and email them a link to set a password.
  const handleTurnOnLogin = async (user: UserWithDetails) => {
    if (!(await confirmDialog({ title: `Turn on a CRM login for ${user.full_name || user.email}?`, description: `They get an email at ${user.email} to set a password.` }))) return
    try {
      const response = await fetch('/api/admin/users', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: user.id, action: 'enable_login' }) })
      const data = await response.json().catch(() => ({}))
      if (response.ok) {
        toast.success(data.message || 'Login turned on')
        await loadData()
        setEditingUser((u) => (u && u.id === user.id ? { ...u, crm_login: true } : u))
        setEditNoLogin(false)
      } else toast.error(data.error || 'Could not turn on their login')
    } catch {
      toast.error('Could not turn on their login')
    }
  }

  const handleSendPasswordReset = async (user: UserWithDetails) => {
    if (!(await confirmDialog({ title: `Send a password reset email to ${user.email}?` }))) return

    try {
      const response = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: user.id,
          action: 'reset_password',
        }),
      })

      const data = await response.json()

      if (response.ok) {
        toast.success(`Password reset email sent to ${user.email}`)
      } else {
        toast.error(data.error || 'Failed to send reset email')
      }
    } catch {
      toast.error('Failed to send reset email')
    }
  }

  const filteredUsers = filterUsers(users, { role: filterRole, team: filterTeam, query: search })
  const searching = search.trim() !== ''
  const filtered = searching || filterRole !== '' || filterTeam !== ''
  // A search shows its matches as a list (the org chart would hide people under a manager who does not match).
  const shownView = searching ? 'list' : viewMode
  const userWord = (n: number) => (n === 1 ? 'user' : 'users')
  const clearFilters = () => {
    setSearch('')
    setFilterRole('')
    setFilterTeam('')
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 sm:py-8">
        <div className="flex items-end sm:items-center justify-between gap-3 mb-3 sm:mb-6">
          <div>
            <SettingsBackLink />
            <h1 className="look-h1 text-ui-title text-ink">Users</h1>
            <p className="mt-1 text-sm text-gray-600 hidden sm:block">Manage user accounts and role assignments</p>
          </div>
          <button
            onClick={openCreateModal}
            className="min-h-[44px] px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium flex shrink-0 items-center justify-center gap-2"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
            </svg>
            Add User
          </button>
        </div>

        {/* Filters */}
        <div className="bg-white rounded-xl shadow-sm border p-3 sm:p-4 mb-3 sm:mb-6">
          <div className="flex flex-col lg:flex-row lg:items-end gap-2 sm:gap-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-4 lg:flex-1">
              <div role="search" className="col-span-2 sm:col-span-1 min-w-0">
                <label htmlFor="user-search" className="sr-only sm:not-sr-only sm:block text-xs font-medium text-gray-700 sm:mb-1">Search</label>
                <Input
                  id="user-search"
                  type="search"
                  autoComplete="off"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onClear={() => setSearch('')}
                  icon={<Search className="h-5 w-5" />}
                  placeholder="Search name, email, phone"
                  className="placeholder:!text-ink-muted"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="user-role" className="sr-only sm:not-sr-only sm:block text-xs font-medium text-gray-700 sm:mb-1">Role</label>
                <select
                  id="user-role"
                  value={filterRole}
                  onChange={(e) => setFilterRole(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg bg-white text-base sm:text-sm"
                >
                  <option value="">All roles</option>
                  <optgroup label="Legacy Roles">
                    {legacyRoleOptions.filter((role) => roleOffered(role, orgFeatures, users.some((u) => u.role === role) ? role : null)).map((role) => (
                      <option key={role} value={role}>
                        {getRoleDisplayName(role)}
                      </option>
                    ))}
                  </optgroup>
                  {customRoles.length > 0 && (
                    <optgroup label="Custom Roles">
                      {customRoles.map((role) => (
                        <option key={`custom-${role.id}`} value={`custom:${role.id}`}>
                          {role.display_name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="user-team" className="sr-only sm:not-sr-only sm:block text-xs font-medium text-gray-700 sm:mb-1">Team</label>
                <select
                  id="user-team"
                  value={filterTeam}
                  onChange={(e) => setFilterTeam(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg bg-white text-base sm:text-sm"
                >
                  <option value="">All teams</option>
                  {teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex items-center justify-between lg:justify-end gap-3 sm:gap-4">
              <span className="text-sm font-medium text-ink whitespace-nowrap">
                {filtered ? `${filteredUsers.length} of ${users.length} ${userWord(users.length)}` : `${users.length} ${userWord(users.length)}`}
              </span>
              <div className="flex border border-gray-300 rounded-lg overflow-hidden">
                <button
                  onClick={() => setViewMode('list')}
                  aria-pressed={shownView === 'list'}
                  className={`min-h-[44px] px-4 py-1.5 text-sm ${shownView === 'list' ? 'bg-brand-700 text-white' : 'bg-white text-ink hover:bg-gray-50'}`}
                >
                  List
                </button>
                <button
                  onClick={() => {
                    setSearch('')
                    setViewMode('hierarchy')
                  }}
                  aria-pressed={shownView === 'hierarchy'}
                  className={`min-h-[44px] px-4 py-1.5 text-sm ${shownView === 'hierarchy' ? 'bg-brand-700 text-white' : 'bg-white text-ink hover:bg-gray-50'}`}
                >
                  Org
                </button>
              </div>
            </div>
          </div>
        </div>

        {error && !editingUser && !showCreateModal && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg">
            <strong>Error:</strong> {error}
          </div>
        )}

        {loading ? (
          <div className="bg-white rounded-xl shadow-sm border p-8 text-center text-gray-700">
            Loading users...
          </div>
        ) : filteredUsers.length === 0 && filtered ? (
          <EmptyState
            className="bg-white border-gray-400 py-6 sm:py-10 [&_p]:[text-wrap:balance]"
            title={searching ? `No users match “${search.trim()}”` : 'No users match these filters'}
            body={[searching ? 'Check the spelling, or try an email or phone number.' : 'Try another role or team.', searching && (filterRole || filterTeam) ? 'Role or Team filters are also on.' : ''].filter(Boolean).join(' ')}
            action={<Button variant="secondary" onClick={clearFilters}>Clear search &amp; filters</Button>}
          />
        ) : shownView === 'hierarchy' ? (
          /* Org Chart View */
          <div className="bg-white rounded-xl shadow-sm border p-3 sm:p-6">
            <div className="space-y-6">
              {/* Top-level managers (no manager assigned) */}
              {filteredUsers
                .filter(u => !u.manager_user_id && u.active && (isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'sales_manager'].includes(u.role)))
                .map(topManager => {
                  const directReports = filteredUsers.filter(u => u.manager_user_id === topManager.id && u.active)
                  return (
                    <div key={topManager.id} className="border rounded-xl p-3 sm:p-4">
                      {/* Top Manager Card */}
                      <div className="flex items-center gap-3 mb-4">
                        <div className="w-12 h-12 rounded-full bg-brand-700 text-white flex items-center justify-center font-bold text-lg">
                          {topManager.full_name?.charAt(0) || '?'}
                        </div>
                        <div>
                          <p className="font-semibold text-gray-900">{topManager.full_name || 'Unknown'}</p>
                          <p className="text-sm text-brand-700">{getUserRoleDisplay(topManager)}</p>
                          {topManager.team?.name && <p className="text-xs text-gray-700">{topManager.team.name}</p>}
                        </div>
                        <button
                          onClick={() => handleEdit(topManager)}
                          className="ml-auto p-2 text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                          </svg>
                        </button>
                      </div>
                      
                      {/* Direct Reports */}
                      {directReports.length > 0 && (
                        <div className="ml-2 border-l-2 border-gray-200 pl-3 sm:ml-8 sm:pl-6 space-y-3">
                          {directReports.map(report => {
                            const subReports = filteredUsers.filter(u => u.manager_user_id === report.id && u.active)
                            return (
                              <div key={report.id}>
                                <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg">
                                  <div className="w-10 h-10 rounded-full bg-gray-200 text-gray-600 flex items-center justify-center font-medium">
                                    {report.full_name?.charAt(0) || '?'}
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <p className="font-medium text-gray-900 break-words">{report.full_name || 'Unknown'}</p>
                                    <p className="text-xs text-gray-700">{getUserRoleDisplay(report)}{report.team?.name && <span className="sm:hidden"> · {report.team.name}</span>}</p>
                                  </div>
                                  <span className="hidden sm:inline text-xs text-gray-600">{report.team?.name || ''}</span>
                                  <button
                                    onClick={() => handleEdit(report)}
                                    className="p-1.5 text-gray-600 hover:text-gray-900 rounded hover:bg-gray-200"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                                    </svg>
                                  </button>
                                </div>
                                
                                {/* Sub-reports (third level) */}
                                {subReports.length > 0 && (
                                  <div className="ml-3 pl-2 sm:ml-6 sm:pl-4 mt-2 border-l border-gray-200 space-y-2">
                                    {subReports.map(sub => (
                                      <div key={sub.id} className="flex items-center gap-2 p-2 rounded hover:bg-gray-50">
                                        <div className="w-8 h-8 rounded-full bg-gray-100 text-gray-700 hidden sm:flex items-center justify-center text-sm">
                                          {sub.full_name?.charAt(0) || '?'}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                          <p className="text-sm text-gray-700 break-words">{sub.full_name || 'Unknown'}</p>
                                          <p className="text-xs text-gray-600">{getUserRoleDisplay(sub)}</p>
                                        </div>
                                        <button
                                          onClick={() => handleEdit(sub)}
                                          className="p-1 text-gray-600 hover:text-gray-900"
                                        >
                                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                                          </svg>
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              
              {/* Unassigned users section */}
              {filteredUsers.filter(u => !u.manager_user_id && u.active && !(isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'sales_manager'].includes(u.role))).length > 0 && (
                <div className="border border-dashed border-gray-300 rounded-xl p-3 sm:p-4">
                  <h3 className="text-sm font-medium text-gray-700 mb-3">Unassigned (No Manager)</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
                    {filteredUsers
                      .filter(u => !u.manager_user_id && u.active && !(isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'sales_manager'].includes(u.role)))
                      .map(user => (
                        <button
                          key={user.id}
                          onClick={() => handleEdit(user)}
                          className="flex items-center gap-2 p-2 rounded-lg hover:bg-gray-50 text-left"
                        >
                          <div className="w-8 h-8 rounded-full bg-orange-100 text-orange-600 flex items-center justify-center text-sm">
                            {user.full_name?.charAt(0) || '?'}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-gray-700 break-words">{user.full_name || 'Unknown'}</p>
                            <p className="text-xs text-gray-600">{getUserRoleDisplay(user)}</p>
                          </div>
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* List View - Cards on mobile, table on desktop */
          <>
            {searching && viewMode === 'hierarchy' && (
              <p role="status" className="mb-3 text-sm text-ink">Showing matches as a list.</p>
            )}
            {/* Mobile Card View */}
            <div className="lg:hidden space-y-3">
              {filteredUsers.map((user) => (
                <div 
                  key={user.id} 
                  className={`bg-white rounded-xl shadow-sm border p-4 ${!user.active ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-12 h-12 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center font-medium text-lg">
                        {user.full_name?.charAt(0) || '?'}
                      </div>
                      <div>
                        <p className="font-medium text-gray-900">{user.full_name || 'Unknown'}</p>
                        <p className="text-sm text-gray-700 break-all">{user.email}</p>
                        {user.crm_login === false && <p className="text-xs font-semibold text-ink">No login · pay emails only</p>}
                      </div>
                    </div>
                    <span className={`px-2 py-1 rounded text-xs font-medium ${
                      user.active 
                        ? 'bg-green-100 text-green-700' 
                        : 'bg-gray-100 text-gray-700'
                    }`}>
                      {user.active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-2 text-sm mb-3">
                    <div>
                      <span className="text-gray-700">Role:</span>
                      <span className={`ml-1 px-2 py-0.5 rounded text-xs ${
                        user.custom_role 
                          ? 'bg-brand-100 text-brand-800' 
                          : 'bg-gray-100 text-gray-700'
                      }`}>
                        {getUserRoleDisplay(user)}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-700">Team:</span>
                      <span className="ml-1 text-gray-700">{user.team?.name || '-'}</span>
                    </div>
                    <div>
                      <span className="text-gray-700">Region:</span>
                      <span className="ml-1 text-gray-700">{user.region?.name || '-'}</span>
                    </div>
                    <div>
                      <span className="text-gray-700">Dashboard:</span>
                      <span className="ml-1 text-gray-700">{(user as any).dashboard_view === 'ops' ? 'Ops' : 'Sales'}</span>
                    </div>
                    {user.manager && (
                      <div className="col-span-2">
                        <span className="text-gray-700">Reports to:</span>
                        <span className="ml-1 text-gray-700">{user.manager.full_name || user.manager.email}</span>
                      </div>
                    )}
                  </div>
                  
                  <div className="flex items-center justify-end gap-1 pt-2 border-t">
                    <button
                      onClick={() => handleEdit(user)}
                      className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100"
                      title="Edit"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                      </svg>
                    </button>
                    {user.crm_login !== false && (
                    <button
                      onClick={() => handleSendPasswordReset(user)}
                      className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] text-gray-600 hover:text-blue-600 rounded-lg hover:bg-blue-50"
                      title="Send Password Reset"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                      </svg>
                    </button>
                    )}
                    <button
                      onClick={() => handleToggleActive(user)}
                      className={`inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg ${
                        user.active 
                          ? 'text-gray-600 hover:text-amber-600 hover:bg-amber-50' 
                          : 'text-gray-600 hover:text-green-600 hover:bg-green-50'
                      }`}
                      title={user.active ? 'Deactivate' : 'Activate'}
                    >
                      {user.active ? (
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
                        </svg>
                      ) : (
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table View */}
            <div className="hidden lg:block bg-white rounded-xl shadow-sm border overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b">
                  <tr>
                    <th className="px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">User</th>
                    <th className="px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Role</th>
                    <th className="hidden xl:table-cell px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Reports To</th>
                    <th className="px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Team</th>
                    <th className="hidden 2xl:table-cell px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Region</th>
                    <th className="hidden 2xl:table-cell px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Dashboard</th>
                    <th className="px-3 xl:px-6 py-3 text-left text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Status</th>
                    <th className="px-3 xl:px-6 py-3 text-right text-xs font-medium text-gray-700 uppercase whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredUsers.map((user) => (
                    <tr key={user.id} className={!user.active ? 'bg-gray-50 opacity-60' : ''}>
                      <td className="px-3 xl:px-6 py-4">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="shrink-0 w-10 h-10 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center font-medium">
                            {user.full_name?.charAt(0) || '?'}
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium text-gray-900">{user.full_name || 'Unknown'}</p>
                            <p className="text-sm text-gray-700 break-all" title={user.email ?? undefined}>{user.email}</p>
                            {user.crm_login === false && <p className="text-xs font-semibold text-ink">No login · pay emails only</p>}
                            <p className="2xl:hidden text-sm text-gray-700">
                              {user.manager && <span className="xl:hidden whitespace-nowrap">Reports to {user.manager.full_name || user.manager.email} · </span>}
                              <span className="whitespace-nowrap">Region {user.region?.name || '-'}</span> · <span className="whitespace-nowrap">{(user as any).dashboard_view === 'ops' ? 'Ops' : 'Sales'} dashboard</span>
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 xl:px-6 py-4">
                        <span className={`px-2 py-1 rounded text-sm whitespace-nowrap ${
                          user.custom_role 
                            ? 'bg-brand-100 text-brand-800' 
                            : 'bg-gray-100 text-gray-700'
                        }`}>
                          {getUserRoleDisplay(user)}
                        </span>
                      </td>
                      <td className="hidden xl:table-cell px-3 xl:px-6 py-4 text-gray-600">
                        {user.manager ? (
                          <span className="text-sm whitespace-nowrap">{user.manager.full_name || user.manager.email}</span>
                        ) : (
                          <span className="text-gray-600">-</span>
                        )}
                      </td>
                      <td className="px-3 xl:px-6 py-4 text-gray-600 whitespace-nowrap">
                        {user.team?.name || '-'}
                      </td>
                      <td className="hidden 2xl:table-cell px-3 xl:px-6 py-4 text-gray-600">
                        {user.region?.name || '-'}
                      </td>
                      <td className="hidden 2xl:table-cell px-3 xl:px-6 py-4">
                        <span className={`px-2 py-1 rounded text-xs font-medium ${
                          (user as any).dashboard_view === 'ops'
                            ? 'bg-purple-100 text-purple-700'
                            : 'bg-blue-100 text-blue-700'
                        }`}>
                          {(user as any).dashboard_view === 'ops' ? 'Ops' : 'Sales'}
                        </span>
                      </td>
                      <td className="px-3 xl:px-6 py-4">
                        <span className={`px-2 py-1 rounded text-xs font-medium whitespace-nowrap ${
                          user.active 
                            ? 'bg-green-100 text-green-700' 
                            : 'bg-gray-100 text-gray-700'
                        }`}>
                          {user.active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="px-3 xl:px-6 py-2 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => handleEdit(user)}
                            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100"
                            title="Edit"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                            </svg>
                          </button>
                          {user.crm_login !== false && (
                          <button
                            onClick={() => handleSendPasswordReset(user)}
                            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] text-gray-600 hover:text-blue-600 rounded-lg hover:bg-blue-50"
                            title="Send Password Reset"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                            </svg>
                          </button>
                          )}
                          <button
                            onClick={() => handleToggleActive(user)}
                            className={`inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg ${
                              user.active 
                                ? 'text-gray-600 hover:text-amber-600 hover:bg-amber-50' 
                                : 'text-gray-600 hover:text-green-600 hover:bg-green-50'
                            }`}
                            title={user.active ? 'Deactivate' : 'Activate'}
                          >
                            {user.active ? (
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
                              </svg>
                            ) : (
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                              </svg>
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Create User Modal */}
        {showCreateModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-xl max-w-3xl w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="p-6">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-semibold text-gray-900">
                    Add New User
                  </h2>
                  <button
                    onClick={() => setShowCreateModal(false)}
                    className="p-2 text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                {error && (
                  <div className="mb-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm">
                    {error}
                  </div>
                )}

                <div className="space-y-4">
                  {/* Basic Info */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="md:col-span-2">
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Full Name *
                      </label>
                      <input
                        type="text"
                        value={createFullName}
                        onChange={(e) => setCreateFullName(e.target.value)}
                        placeholder="John Smith"
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Email *
                      </label>
                      <input
                        type="email"
                        value={createEmail}
                        onChange={(e) => setCreateEmail(e.target.value)}
                        placeholder="john@company.com"
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Phone
                      </label>
                      <input
                        type="tel"
                        value={createPhone}
                        onChange={(e) => setCreatePhone(e.target.value)}
                        placeholder="(555) 123-4567"
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                    </div>

                    {formRole === 'field_tech' && (
                      <fieldset className="md:col-span-2">
                        <legend className="block text-sm font-medium text-ink mb-2">Crew role</legend>
                        <label className="flex min-h-tap items-center gap-3 text-sm text-ink">
                          <input type="radio" name="crew-role" checked={createCrewLead} onChange={() => setCreateCrewLead(true)} className="h-5 w-5" />
                          <span><span className="font-medium">Crew lead</span> · signs in and clocks the crew</span>
                        </label>
                        <label className="flex min-h-tap items-center gap-3 text-sm text-ink">
                          <input type="radio" name="crew-role" checked={!createCrewLead} onChange={() => setCreateCrewLead(false)} className="h-5 w-5" />
                          <span><span className="font-medium">Crew member</span> · no sign-in, gets pay emails</span>
                        </label>
                      </fieldset>
                    )}

                    <div className="md:col-span-2">
                      <label className="flex min-h-tap items-start gap-3 text-sm text-ink">
                        <input
                          type="checkbox"
                          checked={createNoLogin}
                          onChange={(e) => setCreateNoLogin(e.target.checked)}
                          className="mt-0.5 h-5 w-5"
                        />
                        <span>
                          <span className="font-medium">No CRM login (pay emails only)</span>
                          <span className="block text-xs text-gray-700">They can&apos;t sign in and get no invite. Their email is used for pay previews. An owner can turn on a login later.</span>
                        </span>
                      </label>
                    </div>

                    {!createNoLogin && !canTurnOnLogin && <div className="md:col-span-2">
                      <p className="text-sm text-gray-900">They get an email with a link to set their own password.</p>
                    </div>}
                    {!createNoLogin && canTurnOnLogin && <div className="md:col-span-2">
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Temporary Password *
                      </label>
                      <input
                        type="text"
                        value={createPassword}
                        onChange={(e) => setCreatePassword(e.target.value)}
                        placeholder="Min 6 characters"
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                      <p className="mt-1 text-xs text-gray-700">
                        User can change this after first login
                      </p>
                    </div>}
                  </div>

                  {/* Role Preset Selection */}
                  <div className="border-t pt-4">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-medium text-gray-900">Role Preset</h3>
                      <Link
                        href="/admin/presets"
                        className="text-xs text-brand-700 hover:text-brand-800"
                      >
                        Manage Presets →
                      </Link>
                    </div>
                    <p className="text-xs text-gray-700 mb-3">
                      Select a preset to automatically configure role and permissions. You can customize after selecting.
                    </p>
                    
                    {permissionPresets.length === 0 ? (
                      <div className="p-4 bg-gray-50 rounded-lg text-center">
                        <p className="text-sm text-gray-700 mb-2">No presets configured yet</p>
                        <Link
                          href="/admin/presets"
                          className="text-sm text-brand-700 hover:text-brand-800 font-medium"
                        >
                          Create your first preset →
                        </Link>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-2 mb-4">
                        {offeredPresets(permissionPresets, orgFeatures).map((preset) => {
                          const colorMap: Record<string, string> = {
                            gray: 'border-gray-300 bg-gray-50',
                            red: 'border-red-300 bg-red-50',
                            orange: 'border-orange-300 bg-orange-50',
                            yellow: 'border-yellow-300 bg-yellow-50',
                            green: 'border-green-300 bg-green-50',
                            blue: 'border-blue-300 bg-blue-50',
                            indigo: 'border-brand-200 bg-brand-50',
                            purple: 'border-purple-300 bg-purple-50',
                            pink: 'border-pink-300 bg-pink-50',
                          }
                          const selectedColor = selectedPreset === preset.id
                            ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-600'
                            : colorMap[preset.color] || 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                          
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => handlePresetSelect(preset.id)}
                              className={`p-3 rounded-lg border text-left transition-all ${selectedColor}`}
                            >
                              <p className={`font-medium text-sm ${
                                selectedPreset === preset.id ? 'text-brand-800' : 'text-gray-900'
                              }`}>
                                {preset.name}
                              </p>
                              <p className="text-xs text-gray-700 mt-0.5 line-clamp-2">
                                {presetDescription(preset, orgTerms) || `${preset.preset_permissions.length} permissions`}
                              </p>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {/* Team & Manager Assignment */}
                  <div className="border-t pt-4">
                    <h3 className="text-sm font-medium text-gray-900 mb-3">Team Assignment</h3>
                    
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Team
                        </label>
                        <select
                          value={formTeamId}
                          onChange={(e) => setFormTeamId(e.target.value)}
                          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                        >
                          <option value="">No team</option>
                          {teams.map((team) => (
                            <option key={team.id} value={team.id}>
                              {team.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Region
                        </label>
                        <select
                          value={formRegionId}
                          onChange={(e) => setFormRegionId(e.target.value)}
                          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                        >
                          <option value="">No region</option>
                          {regions.map((region) => (
                            <option key={region.id} value={region.id}>
                              {region.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="mt-4">
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Reports To (Manager)
                      </label>
                      <select
                        value={formManagerId}
                        onChange={(e) => setFormManagerId(e.target.value)}
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                      >
                        <option value="">No manager assigned</option>
                        <optgroup label="Leadership">
                          {users
                            .filter(u => 
                              u.active && 
                              u.id !== editingUser?.id &&
                              (isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'regional_setter_manager', 'sales_manager', 'setter_manager'].includes(u.role))
                            )
                            .map((manager) => (
                              <option key={manager.id} value={manager.id}>
                                {manager.full_name || manager.email} ({getUserRoleDisplay(manager)})
                              </option>
                            ))}
                        </optgroup>
                        <optgroup label="Other Users">
                          {users
                            .filter(u => 
                              u.active && 
                              u.id !== editingUser?.id &&
                              !(isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'regional_setter_manager', 'sales_manager', 'setter_manager'].includes(u.role))
                            )
                            .map((user) => (
                              <option key={user.id} value={user.id}>
                                {user.full_name || user.email} ({getUserRoleDisplay(user)})
                              </option>
                            ))}
                        </optgroup>
                      </select>
                      <p className="text-xs text-gray-700 mt-1">
                        Select who this user reports to for {orgFeatures.payroll ? 'commission overrides and ' : ''}team structure.
                      </p>
                    </div>
                  </div>

                  {/* Dashboard View */}
                  <div className="border-t pt-4">
                    <h3 className="text-sm font-medium text-gray-900 mb-2">First Login Dashboard</h3>
                    <p className="text-xs text-gray-700 mb-3">
                      Choose the first dashboard this person sees after signing in.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setFormDashboardView('sales')}
                        className={`p-3 rounded-lg border text-sm font-medium transition-all text-left ${
                          formDashboardView === 'sales'
                            ? 'border-blue-500 bg-blue-50 text-blue-700'
                            : 'border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                        }`}
                      >
                        <span className="block">Sales Dashboard</span>
                        <span className="block text-xs font-normal opacity-80">{rw('Reps, setters, closers, and sales managers', 'Salespeople and sales managers')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormDashboardView('ops')}
                        className={`p-3 rounded-lg border text-sm font-medium transition-all text-left ${
                          formDashboardView === 'ops'
                            ? 'border-purple-500 bg-purple-50 text-purple-700'
                            : 'border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                        }`}
                      >
                        <span className="block">Ops Dashboard</span>
                        <span className="block text-xs font-normal opacity-80">Office, production, and operations staff</span>
                      </button>
                    </div>
                  </div>

                  {/* Canvass Pin Visibility */}
                  {canvassingOn && (
                  <div className="border-t pt-4">
                    <h3 className="text-sm font-medium text-gray-900 mb-2">{rw('Canvass Map Pin Visibility', 'Field Map Pin Visibility')}</h3>
                    <p className="text-xs text-gray-700 mb-3">
                      {rw('Control which pins this user can see in the canvassing app. This helps prevent data overload in large organizations.', 'Control which field map pins this user can see. This helps prevent data overload in large organizations.')}
                    </p>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                      {[
                        { value: 'own', label: 'Own Pins Only', desc: 'Only their own pins', icon: '👤' },
                        { value: 'team', label: 'Team Pins', desc: 'Pins from their team', icon: '👥' },
                        { value: 'region', label: 'Region Pins', desc: 'Pins from their region', icon: '🗺️' },
                        { value: 'territory', label: 'Work areas', desc: 'Pins inside assigned map polygons only', icon: '📍' },
                        { value: 'org', label: 'All Company', desc: 'All pins in company', icon: '🏢' },
                      ].map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => setFormCanvassVisibility(option.value as any)}
                          className={`p-3 rounded-lg border text-left transition-all ${
                            formCanvassVisibility === option.value
                              ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-600'
                              : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                          }`}
                        >
                          <div className="flex items-center gap-2 mb-1">
                            <span>{option.icon}</span>
                            <span className={`font-medium text-sm ${
                              formCanvassVisibility === option.value ? 'text-brand-800' : 'text-gray-900'
                            }`}>
                              {option.label}
                            </span>
                          </div>
                          <p className="text-xs text-gray-700">{option.desc}</p>
                        </button>
                      ))}
                    </div>
                    <p className="mt-2 text-xs text-amber-600 bg-amber-50 p-2 rounded">
                      Note: Admins and managers always see all pins regardless of this setting.
                    </p>
                    <p className="mt-2 text-xs text-gray-600">
                      <strong>Work areas:</strong> managers draw polygons and assign reps or teams in the{' '}
                      <a href="/canvass?areas=1" className="text-brand-700 hover:underline">
                        {rw('Canvass app → Work areas', 'Field map → Work areas')}
                      </a>
                      , then set visibility to Work areas here.
                    </p>
                  </div>
                  )}

                  {/* Permissions */}
                  <div className="border-t pt-4">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-medium text-gray-900">
                        Permissions ({createPermissions.size} selected)
                      </h3>
                      {selectedPreset && (
                        <span className="text-xs text-brand-700 bg-brand-50 px-2 py-1 rounded">
                          Based on: {permissionPresets.find(p => p.id === selectedPreset)?.name}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-700 mb-3">
                      Customize permissions as needed. Changes will clear the preset selection.
                    </p>
                    
                    <div className="max-h-64 overflow-y-auto border rounded-lg">
                      {Object.entries(permsByCategory).map(([category, perms]) => (
                        <div key={category} className="border-b last:border-b-0">
                          <div className="px-3 py-2 bg-gray-50 sticky top-0">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-medium text-gray-700 uppercase">
                                {category}
                              </span>
                              <span className="text-xs text-gray-700">
                                {perms.filter(p => createPermissions.has(p.id)).length}/{perms.length}
                              </span>
                            </div>
                          </div>
                          <div className="p-2 grid grid-cols-1 md:grid-cols-2 gap-1">
                            {perms.map((perm) => (
                              <label
                                key={perm.id}
                                className="flex items-center gap-2 p-1.5 rounded hover:bg-gray-50 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={createPermissions.has(perm.id)}
                                  onChange={() => toggleCreatePermission(perm.id)}
                                  className="w-4 h-4 rounded border-gray-300 text-brand-700 focus:ring-brand-600"
                                />
                                <span className="text-sm text-gray-700">{perm.display_name}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Custom Role (Advanced) */}
                  <div className="border-t pt-4">
                    <details className="group">
                      <summary className="text-sm font-medium text-gray-700 cursor-pointer hover:text-gray-900">
                        Advanced: Custom Role Override
                      </summary>
                      <div className="mt-3 space-y-3">
                        <p className="text-xs text-gray-700">
                          Optionally assign a custom role instead of using the preset. Custom roles have their own permission sets defined in Admin → Roles.
                        </p>
                        <select
                          value={formCustomRoleId}
                          onChange={(e) => setFormCustomRoleId(e.target.value)}
                          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                        >
                          <option value="">Use preset permissions instead</option>
                          {customRoles.map((role) => (
                            <option key={role.id} value={role.id}>
                              {role.display_name} (Level {role.hierarchy_level})
                            </option>
                          ))}
                        </select>
                      </div>
                    </details>
                  </div>
                </div>

                <div className="flex justify-end gap-3 mt-6 pt-4 border-t">
                  <button
                    onClick={() => setShowCreateModal(false)}
                    className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg font-medium"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleCreateUser}
                    disabled={saving}
                    className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                  >
                    {saving ? 'Creating...' : 'Create User'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Edit Modal */}
        {editingUser && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-xl max-w-md w-full mx-4 p-6 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-xl font-semibold text-gray-900">
                  Edit User
                </h2>
                <button
                  onClick={() => {
                    setEditingUser(null)
                    setUserPermissions([])
                  }}
                  className="p-2 text-gray-600 hover:text-gray-900 rounded-lg hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {error && (
                <div className="mb-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm">
                  {error}
                </div>
              )}

              <div className="space-y-4 mb-6">
                {/* Basic Info Section */}
                <div className="bg-gray-50 rounded-lg p-4">
                  <h3 className="text-sm font-medium text-gray-700 mb-3">Basic Information</h3>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Full Name
                      </label>
                      <input
                        type="text"
                        value={formFullName}
                        onChange={(e) => setFormFullName(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Email Address
                      </label>
                      <input
                        type="email"
                        value={formEmail}
                        onChange={(e) => setFormEmail(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                      {formEmail !== editingUser.email && (
                        <p className="mt-1 text-xs text-amber-600">
                          Changing email will update their login credentials
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Phone Number
                      </label>
                      <input
                        type="tel"
                        value={formPhone}
                        onChange={(e) => setFormPhone(e.target.value)}
                        placeholder="(555) 123-4567"
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      />
                    </div>
                  </div>
                </div>

                <EmployeeAgreementPanel
                  user={{ id: editingUser.id, full_name: editingUser.full_name, email: editingUser.email }}
                />

                {editNoLogin && (
                  <div className="rounded-ui border border-gray-300 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-medium text-ink">No CRM login</h3>
                        <p className="text-xs text-gray-700 mt-0.5">They can&apos;t sign in. Pay previews go to {editingUser.email}.</p>
                      </div>
                      {canTurnOnLogin ? (
                        <Button size="sm" onClick={() => handleTurnOnLogin(editingUser)}>Turn on login</Button>
                      ) : (
                        <p className="text-xs text-ink">Ask an owner to turn on a login.</p>
                      )}
                    </div>
                  </div>
                )}

                {/* Password Reset Section */}
                {!editNoLogin && <div className="bg-blue-50 rounded-lg p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-medium text-gray-700">Password Reset</h3>
                      <p className="text-xs text-gray-700 mt-0.5">Send a password reset email to this user</p>
                    </div>
                    <button
                      onClick={async () => {
                        if (!(await confirmDialog({ title: `Send a password reset email to ${formEmail}?` }))) return
                        setSendingReset(true)
                        try {
                          const response = await fetch('/api/admin/users', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              userId: editingUser.id,
                              action: 'reset_password',
                            }),
                          })
                          const data = await response.json()
                          if (response.ok) {
                            toast.success(`Password reset email sent to ${formEmail}`)
                          } else {
                            toast.error(data.error || 'Failed to send reset email')
                          }
                        } catch {
                          toast.error('Failed to send reset email')
                        }
                        setSendingReset(false)
                      }}
                      disabled={sendingReset}
                      className="px-3 py-1.5 bg-brand-700 text-white text-sm rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 flex items-center gap-2"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                      </svg>
                      {sendingReset ? 'Sending...' : 'Send Reset'}
                    </button>
                  </div>
                </div>}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Custom Role (Recommended)
                  </label>
                  <select
                    value={formCustomRoleId}
                    onChange={(e) => setFormCustomRoleId(e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                  >
                    <option value="">Use legacy role instead</option>
                    {customRoles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.display_name} (Level {role.hierarchy_level})
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-gray-700">
                    Custom roles have granular permissions. <Link href="/admin/roles" className="text-brand-700 hover:underline">Manage roles</Link>
                  </p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Legacy Role (Fallback)
                  </label>
                  <select
                    value={formRole}
                    onChange={(e) => setFormRole(e.target.value as UserRole)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                    disabled={!!formCustomRoleId}
                  >
                    {legacyRoleOptions.filter((role) => roleOffered(role, orgFeatures, formRole) && (role === formRole || (assignable ?? []).includes(role))).map((role) => (
                      <option key={role} value={role}>
                        {getRoleDisplayName(role)}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-gray-700">
                    Used only if no custom role is selected
                  </p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Team
                  </label>
                  <select
                    value={formTeamId}
                    onChange={(e) => setFormTeamId(e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                  >
                    <option value="">No team</option>
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Region
                  </label>
                  <select
                    value={formRegionId}
                    onChange={(e) => setFormRegionId(e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                  >
                    <option value="">No region</option>
                    {regions.map((region) => (
                      <option key={region.id} value={region.id}>
                        {region.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Reports To (Manager)
                  </label>
                  <select
                    value={formManagerId}
                    onChange={(e) => setFormManagerId(e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                  >
                    <option value="">No manager assigned</option>
                    <optgroup label="Leadership">
                      {users
                        .filter(u => 
                          u.active && 
                          (isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'regional_setter_manager', 'sales_manager', 'setter_manager'].includes(u.role))
                        )
                        .map((manager) => (
                          <option key={manager.id} value={manager.id}>
                            {manager.full_name || manager.email} ({getUserRoleDisplay(manager)})
                          </option>
                        ))}
                    </optgroup>
                    <optgroup label="Other Users">
                      {users
                        .filter(u => 
                          u.active && 
                          !(isOrgSuperuserRoleSlug(u.role) || ['regional_manager', 'regional_setter_manager', 'sales_manager', 'setter_manager'].includes(u.role))
                        )
                        .map((user) => (
                          <option key={user.id} value={user.id}>
                            {user.full_name || user.email} ({getUserRoleDisplay(user)})
                          </option>
                        ))}
                    </optgroup>
                  </select>
                  <p className="mt-1 text-xs text-gray-700">
                    Set who this user reports to for {orgFeatures.payroll ? 'commission overrides and ' : ''}team structure.
                  </p>
                </div>

                {/* Canvass Pin Visibility */}
                {canvassingOn && (
                <div className="border-t pt-4 mt-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    {rw('Canvass Map Pin Visibility', 'Field Map Pin Visibility')}
                  </label>
                  <p className="text-xs text-gray-700 mb-3">
                    {rw('Control which pins this user can see in the canvassing app.', 'Control which field map pins this user can see.')}
                  </p>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                    {[
                      { value: 'own', label: 'Own Only', icon: '👤' },
                      { value: 'team', label: 'Team', icon: '👥' },
                      { value: 'region', label: 'Region', icon: '🗺️' },
                      { value: 'territory', label: 'Work areas', icon: '📍' },
                      { value: 'org', label: 'All Company', icon: '🏢' },
                    ].map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setFormCanvassVisibility(option.value as any)}
                        className={`p-2 rounded-lg border text-sm font-medium transition-all flex items-center gap-2 ${
                          formCanvassVisibility === option.value
                            ? 'border-brand-600 bg-brand-50 text-brand-800'
                            : 'border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                        }`}
                      >
                        <span>{option.icon}</span>
                        {option.label}
                      </button>
                    ))}
                  </div>
                  {(isOrgSuperuserRoleSlug(formRole) ||
                    ['regional_manager', 'sales_manager', 'operations'].includes(formRole)) && (
                    <p className="mt-2 text-xs text-amber-600 bg-amber-50 p-2 rounded">
                      This user&apos;s role grants them access to all pins regardless of this setting.
                    </p>
                  )}
                </div>
                )}

                {/* Show in Reports Toggle */}
                <div className="border-t pt-4 mt-4">
                  <label className="flex items-center justify-between p-3 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">
                    <div>
                      <span className="text-sm font-medium text-gray-700">Show in Reports & Leaderboards</span>
                      <p className="text-xs text-gray-700 mt-0.5">
                        When enabled, this user appears in team stats, leaderboards, and reports
                      </p>
                    </div>
                    <div className="relative">
                      <input
                        type="checkbox"
                        checked={formShowInReports}
                        onChange={(e) => setFormShowInReports(e.target.checked)}
                        className="sr-only"
                      />
                      <div className={`w-11 h-6 rounded-full transition-colors ${formShowInReports ? 'bg-brand-700' : 'bg-gray-300'}`}>
                        <div className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${formShowInReports ? 'translate-x-5' : 'translate-x-0'}`} />
                      </div>
                    </div>
                  </label>

                  {/* Can Receive Appointments Toggle */}
                  <div className="mt-3">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Can Receive Appointments</label>
                    <div className="space-y-2">
                      <label className="flex items-center gap-3 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">
                        <input
                          type="radio"
                          name="can_receive_appointments"
                          checked={formCanReceiveAppointments === null}
                          onChange={() => setFormCanReceiveAppointments(null)}
                          className="w-4 h-4 text-brand-700 border-gray-300"
                        />
                        <div>
                          <span className="text-sm text-gray-700">Use Role Default</span>
                          <p className="text-xs text-gray-700">Sales roles can receive, Admin/Operations cannot</p>
                        </div>
                      </label>
                      <label className="flex items-center gap-3 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">
                        <input
                          type="radio"
                          name="can_receive_appointments"
                          checked={formCanReceiveAppointments === true}
                          onChange={() => setFormCanReceiveAppointments(true)}
                          className="w-4 h-4 text-brand-700 border-gray-300"
                        />
                        <div>
                          <span className="text-sm text-gray-700">Yes - Can Receive Appointments</span>
                          <p className="text-xs text-gray-700">{rw('User appears in closer selection and round-robin', 'User appears in salesperson selection and round-robin')}</p>
                        </div>
                      </label>
                      <label className="flex items-center gap-3 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">
                        <input
                          type="radio"
                          name="can_receive_appointments"
                          checked={formCanReceiveAppointments === false}
                          onChange={() => setFormCanReceiveAppointments(false)}
                          className="w-4 h-4 text-brand-700 border-gray-300"
                        />
                        <div>
                          <span className="text-sm text-gray-700">No - Cannot Receive Appointments</span>
                          <p className="text-xs text-gray-700">{rw('User will not appear in closer selection', 'User will not appear in salesperson selection')}</p>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Work categories */}
                {canLimitCategories && categories.length > 0 && (
                  <div className="border-t pt-4">
                    <h3 className="text-sm font-medium text-gray-900 mb-2">Work categories</h3>
                    <p className="text-xs text-gray-700 mb-3">
                      Limit what this person can see. Other categories are hidden everywhere. Owners and admins always see everything.
                    </p>
                    <div className="space-y-1">
                      <label className="flex items-center gap-3 min-h-[44px] text-sm text-gray-900">
                        <input type="radio" name="category-limit-mode" className="h-5 w-5" checked={formCategoryLimit === null} onChange={() => setFormCategoryLimit(null)} />
                        All categories
                      </label>
                      <label className="flex items-center gap-3 min-h-[44px] text-sm text-gray-900">
                        <input type="radio" name="category-limit-mode" className="h-5 w-5" checked={formCategoryLimit !== null} onChange={() => setFormCategoryLimit(formCategoryLimit ?? [])} />
                        Only these
                      </label>
                      {formCategoryLimit !== null && (
                        <div className="ml-8 space-y-1">
                          {[...activeCategories(categories).map((c) => ({ value: c.slug, label: c.label })), { value: NO_CATEGORY, label: 'Not set' }].map((o) => (
                            <label key={o.value} className="flex items-center gap-3 min-h-[44px] text-sm text-gray-900">
                              <input
                                type="checkbox"
                                className="h-5 w-5"
                                checked={formCategoryLimit.includes(o.value)}
                                onChange={(e) =>
                                  setFormCategoryLimit(e.target.checked ? [...formCategoryLimit, o.value] : formCategoryLimit.filter((v) => v !== o.value))
                                }
                              />
                              {o.label}
                            </label>
                          ))}
                          {formCategoryLimit.length === 0 && <p className="text-xs text-red-700">Pick at least one, or choose All categories.</p>}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Dashboard View */}
                <div className="border-t pt-4 mt-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Dashboard View
                  </label>
                  <p className="text-xs text-gray-700 mb-3">
                    Choose which dashboard this user sees when they log in.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFormDashboardView('sales')}
                      className={`p-3 rounded-lg border text-sm font-medium transition-all flex items-center justify-center gap-2 ${
                        formDashboardView === 'sales'
                          ? 'border-blue-500 bg-blue-50 text-blue-700'
                          : 'border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                      }`}
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                      </svg>
                      Sales Dashboard
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormDashboardView('ops')}
                      className={`p-3 rounded-lg border text-sm font-medium transition-all flex items-center justify-center gap-2 ${
                        formDashboardView === 'ops'
                          ? 'border-purple-500 bg-purple-50 text-purple-700'
                          : 'border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                      }`}
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                      </svg>
                      Ops Dashboard
                    </button>
                  </div>
                </div>

                {/* Additional Permissions */}
                <div className="border-t pt-4 mt-4">
                  <div className="flex items-center justify-between mb-3">
                    <label className="block text-sm font-medium text-gray-700">
                      Individual Permissions
                    </label>
                    <Link
                      href="/admin/roles"
                      className="text-xs text-brand-700 hover:underline"
                    >
                      Manage roles →
                    </Link>
                  </div>
                  <p className="text-xs text-gray-700 mb-3">
                    Grant specific permissions beyond their role. These are additive — they do not remove role-based permissions.
                  </p>
                  <div className="space-y-4 max-h-80 overflow-y-auto pr-1">
                    {permissionCategories.map((category) => {
                      const categoryPerms = allPermissions.filter(p => p.category === category)
                      if (categoryPerms.length === 0) return null
                      const allGranted = categoryPerms.every(p => hasPermission(p.name))
                      const someGranted = categoryPerms.some(p => hasPermission(p.name))
                      return (
                        <div key={category}>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
                              {category}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!editingUser) return
                                const categoryIds = new Set(
                                  categoryPerms.map(p => allPermissions.find(ap => ap.name === p.name)?.id).filter(Boolean)
                                )
                                const currentIds = userPermissions.map(up => up.permission_id)
                                const newIds = allGranted
                                  ? currentIds.filter(id => !categoryIds.has(id))
                                  : Array.from(new Set([...currentIds, ...Array.from(categoryIds)]))
                                await fetch('/api/admin/user-permissions', {
                                  method: 'PUT',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ user_id: editingUser.id, permission_ids: newIds }),
                                })
                                await loadUserPermissions(editingUser.id)
                              }}
                              className="text-xs text-brand-700 hover:underline"
                            >
                              {allGranted ? 'Remove all' : someGranted ? 'Add remaining' : 'Add all'}
                            </button>
                          </div>
                          <div className="space-y-1">
                            {categoryPerms.map((perm) => (
                              <label
                                key={perm.name}
                                className="flex items-center gap-3 p-1.5 rounded-lg hover:bg-gray-50 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={hasPermission(perm.name)}
                                  onChange={() => togglePermission(perm.name)}
                                  className="w-4 h-4 text-brand-700 border-gray-300 rounded focus:ring-brand-600"
                                />
                                <span className="text-sm text-gray-700 flex-1">
                                  {perm.display_name}
                                </span>
                                {hasPermission(perm.name) && (
                                  <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">
                                    Granted
                                  </span>
                                )}
                              </label>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-3">
                <button
                  onClick={() => {
                    setEditingUser(null)
                    setUserPermissions([])
                  }}
                  className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg font-medium"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {saving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
