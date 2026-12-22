/**
 * Only an owner may add or remove the OWNER-ONLY permissions: the money permissions (reports:financials, money:record,
 * jobs:financials:view) and `admin:full` (full access, which implies money; security batch S1 2026-12-22), on a person OR on a
 * role. Every permission-editing route (user permissions, roles, new users, single grants) runs its request through here so the
 * rule cannot be side-stepped by editing a role or saving a user's permission list.
 *
 * Also the ONE set of "who may change whose access" rules: nobody edits their own permissions or role, only an owner edits an
 * admin's or owner's access, and a custom role carrying an owner-only permission is given only by an owner.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { OWNER_ONLY_MONEY_PERMISSIONS } from '@/lib/effective-permissions'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { isOwnerProfile } from '@/lib/super-admin'

/** The money permissions plus full access. */
export const OWNER_ONLY_PERMISSIONS: readonly string[] = [...OWNER_ONLY_MONEY_PERMISSIONS, 'admin:full']

/**
 * Request header the server sends on a users write that sets a role, naming the person acting. The database guard
 * (migration 202612220300, guard_users_owner_role) lets the service role give or remove `owner` only when this names an owner.
 */
export const ACTOR_HEADER = 'x-capitol-actor'

export async function actorIsOwner(admin: SupabaseClient, actorId: string): Promise<boolean> {
  const { data } = await admin.from('users').select('role, is_super_admin, active').eq('id', actorId).maybeSingle()
  return isOwnerProfile(data)
}

export async function ownerOnlyPermissionIds(admin: SupabaseClient): Promise<Set<string>> {
  const { data } = await admin.from('permissions').select('id').in('name', [...OWNER_ONLY_PERMISSIONS])
  return new Set((data ?? []).map((p: { id: string }) => p.id))
}

export function isOwnerOnlyPermissionName(name: unknown): boolean {
  return OWNER_ONLY_PERMISSIONS.includes(String(name))
}

/**
 * The permission ids to actually save. An owner's list is used as sent. For anyone else the owner-only permissions
 * (`ownerOnlyIds`) are ignored in the request and whatever the person/role already has of them is kept.
 */
export function lockMoneyPermissions(requested: string[], current: string[], ownerOnlyIds: ReadonlySet<string>, isOwner: boolean): string[] {
  if (isOwner) return requested
  const keep = current.filter((id) => ownerOnlyIds.has(id))
  return Array.from(new Set([...requested.filter((id) => !ownerOnlyIds.has(id)), ...keep]))
}

type AccountLike = { role?: string | null; is_super_admin?: boolean | null } | null | undefined

/** An owner account, active or not (a switched-off owner is still protected from non-owners). */
export function isOwnerAccount(t: AccountLike): boolean {
  return t?.is_super_admin === true || String(t?.role || '').toLowerCase().trim() === 'owner'
}

/**
 * A protected account: owner (is_super_admin or role owner), admin, or a payroll admin role (PAYROLL_ADMIN_ROLES: operations).
 * Only an owner changes such a person's access, email, sign-in, role or custom role.
 */
export function isAdminOrOwnerAccount(t: AccountLike): boolean {
  return isOwnerAccount(t) || isOrgSuperuserRoleSlug(t?.role) || isPayrollAdminRole(t?.role)
}

/** Why this person may not change the target's permissions or custom role (null = allowed). An owner may, their own list included. */
export function accessEditRefusal(actor: { id: string; isOwner: boolean }, target: { id: string } & NonNullable<AccountLike>): string | null {
  if (actor.isOwner) return null
  if (actor.id === target.id) return 'You cannot change your own permissions or role.'
  if (isAdminOrOwnerAccount(target)) return 'Only an owner can change the access of an owner, admin or operations person.'
  return null
}

/** True when the custom role holds an owner-only permission. A failed read answers true (fail closed). */
export async function customRoleCarriesOwnerOnly(admin: SupabaseClient, roleId: string): Promise<boolean> {
  const ownerOnly = await ownerOnlyPermissionIds(admin)
  const { data, error } = await admin.from('role_permissions').select('permission_id').eq('role_id', roleId)
  if (error) return true
  return ((data ?? []) as Array<{ permission_id: string }>).some((r) => ownerOnly.has(r.permission_id))
}

/**
 * Why this person may not move someone from custom role `oldRoleId` to `newRoleId` (null = allowed). Giving OR removing / replacing
 * a role that carries an owner-only permission (money, full access) is an owner's to do. No change is always allowed.
 */
export async function customRoleGrantRefusal(admin: SupabaseClient, isOwner: boolean, newRoleId: unknown, oldRoleId?: unknown): Promise<string | null> {
  if (isOwner) return null
  const next = newRoleId || null
  const prev = oldRoleId || null
  if (next === prev) return null
  if (next !== null && typeof next !== 'string') return 'Invalid custom role'
  if (typeof next === 'string' && (await customRoleCarriesOwnerOnly(admin, next))) return 'Only an owner can give a role with full access or money access.'
  if (typeof prev === 'string' && (await customRoleCarriesOwnerOnly(admin, prev))) return 'Only an owner can take away a role with full access or money access.'
  return null
}
