import type { SupabaseClient } from '@supabase/supabase-js'

import { effectiveHasPermission, resolveEffectivePermissionNames, type EffectivePermissionsResult } from '@/lib/effective-permissions'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'

/**
 * Who may act on a document that is out for signature (through the permission model, no role list of its own):
 *  - resend / remind / extend / certificate: the person who sent it, or anyone with `contracts:send`;
 *  - void: the person who sent it, or a manager (`teams:manage`) / admin (full access).
 * Field roles never reach this (the route refuses them first). Reading the status is open to the same company's office users.
 */
export async function canActOnSigning(
  admin: SupabaseClient,
  user: { id: string; role: string; custom_role_id?: string | null },
  row: { created_by?: string | null },
  action: string
): Promise<boolean> {
  const isSender = !!row.created_by && row.created_by === user.id
  if (isSender) return true
  const perms = await resolveEffectivePermissionNames(admin, user.id, user)
  if (action === 'void') return effectiveHasPermission(perms, 'teams:manage')
  return effectiveHasPermission(perms, 'contracts:send')
}

/** Sending your own documents for signature: anyone who may send contracts (`contracts:send`) — reps, managers, admins. */
export async function canSendDocuments(admin: SupabaseClient, user: { id: string; role: string; custom_role_id?: string | null }): Promise<boolean> {
  return effectiveHasPermission(await resolveEffectivePermissionNames(admin, user.id, user), 'contracts:send')
}

/** Saving or changing a template (the layout everyone else then sends): managers (`teams:manage`) and admins. */
export async function canManageTemplates(admin: SupabaseClient, user: { id: string; role: string; custom_role_id?: string | null }): Promise<boolean> {
  return effectiveHasPermission(await resolveEffectivePermissionNames(admin, user.id, user), 'teams:manage')
}

/** Reading the company's sent documents (list, detail, files): `contracts:view`. A sender also sees their own (see `canReadRequest`). */
export async function canViewDocuments(admin: SupabaseClient, user: { id: string; role: string; custom_role_id?: string | null }): Promise<boolean> {
  return effectiveHasPermission(await resolveEffectivePermissionNames(admin, user.id, user), 'contracts:view')
}

/**
 * THE rule for who may read the company's sent forms as staff (the Forms list API, the /signing page, Today's queue): never a person
 * barred from sales documents (field roles); `contracts:view` reads them all ('all'); `contracts:send` alone reads only the ones they
 * sent ('own'); anyone else null. Pass `perms` when already loaded to skip a second read. A failed read says null.
 */
export type SigningReadScope = 'all' | 'own' | null
export async function signingReadScope(admin: SupabaseClient, user: { id: string; role: string; custom_role_id?: string | null }, perms?: EffectivePermissionsResult): Promise<SigningReadScope> {
  try {
    if (await resolveSalesDocAccessBarred(admin, user.id, user)) return null
    const p = perms ?? (await resolveEffectivePermissionNames(admin, user.id, user))
    if (effectiveHasPermission(p, 'contracts:view')) return 'all'
    return effectiveHasPermission(p, 'contracts:send') ? 'own' : null
  } catch {
    return null
  }
}

/** Settings -> Forms (saved forms setup): a template manager (`teams:manage`) who can also reach the Forms page (`signingReadScope`'s send rule), so the entry is never a dead end. */
export async function mayManageSavedForms(admin: SupabaseClient, user: { id: string; role: string; custom_role_id?: string | null }): Promise<boolean> {
  try {
    const perms = await resolveEffectivePermissionNames(admin, user.id, user)
    return effectiveHasPermission(perms, 'teams:manage') && (await signingReadScope(admin, user, perms)) !== null && effectiveHasPermission(perms, 'contracts:send')
  } catch {
    return false
  }
}

/**
 * Whether this person is offered "Send a form" at all: not barred from sales documents, may send (`contracts:send`) AND the
 * company has turned on sending its own documents (`signing.customDocuments`, the same two rules the send route enforces).
 * The ONE gate for every Send-a-form entry (Customer File header and Files tab, development agreements). A failed read says no.
 */
export async function maySendForms(admin: SupabaseClient, orgId: string, user: { id: string; role: string; custom_role_id?: string | null }): Promise<boolean> {
  try {
    const [{ loadSigningSettings }, { resolveSalesDocAccessBarred }] = await Promise.all([import('@/lib/signing/settings-server'), import('@/lib/sales-doc-access')])
    if (await resolveSalesDocAccessBarred(admin, user.id, user)) return false
    return (await canSendDocuments(admin, user)) && (await loadSigningSettings(admin, orgId)).customDocuments === true
  } catch {
    return false
  }
}
