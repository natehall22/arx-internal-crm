/**
 * Database side of the company directory (the Team page) (server only, read-only). ONE loader for the page and the AI connector's `find_contact`.
 * No contacts table of its own: staff = users, crews and subs = sub_contractors + the legacy crews list (KR-37), suppliers = vendors,
 * builders = the Builders view's own gate and reader, partners = referral_partners with the Referral Partners screen's redaction.
 *
 * Who sees what:
 *  - every signed-in staff member (field roles included): staff, crews and subs. A sub-only login: nothing.
 *  - never a field role: suppliers, builders, the customer search link.
 *  - builders: whoever may open the Builders view (property tools, customer records, not category-limited, closers their own).
 *  - partners: referral_partners:view; phone and email only as `redactPartner` allows.
 * Only the columns named below are read: no account numbers, pricing, pay, licence, insurance or internal notes.
 * A source that fails to load is left out and named in `failed`; it never widens what anyone sees. No phone has a "hidden" flag today.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadBuilderContactRows, resolveBuilderViewAccess } from '@/lib/builders-db'
import { builderContactsOf } from '@/lib/builders'
import type { DirectoryEntry, DirectoryKind } from '@/lib/directory'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canAccessCustomerRecordsFromPermissionNames, getRoleDisplayName } from '@/lib/permissions'
import { getPartnerAccess, redactPartner } from '@/lib/referral-partners'
import { SUB_LOGIN_ROLE } from '@/lib/role-presets'
import { isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import { resolveThreadViewer, type ViewerProfile } from '@/lib/threads/viewer'
import { isFieldRole, type ThreadViewer } from '@/lib/threads/visibility'
import type { UserRole } from '@/lib/types/database'

type Profile = ViewerProfile & { org_id: string; role: string; custom_role_id?: string | null }

export type Directory = {
  entries: DirectoryEntry[]
  /** May follow a search into Customers. */
  customersLink: boolean
  /** Lists that could not be read just now. */
  failed: DirectoryKind[]
}

type Row = Record<string, unknown>
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const rowsOf = (r: { data: unknown; error: { message: string } | null }): Row[] => {
  if (r.error) throw new Error(r.error.message)
  return (r.data ?? []) as Row[]
}

/** Who has a staff card: never a tester or a subcontractor's own login. */
export const hasStaffCard = (u: { is_test_account?: unknown; role?: unknown }) => u.is_test_account !== true && u.role !== SUB_LOGIN_ROLE

/** `only` = read the one record (a profile being opened) instead of the whole list; same columns, same gates. */
async function loadStaff(admin: SupabaseClient, orgId: string, only?: string): Promise<DirectoryEntry[]> {
  const db = orgDb(admin, orgId)
  let q = db.from('users').select('id, full_name, role, custom_role_id, team_id, phone, email, is_test_account').eq('active', true)
  if (only !== undefined) q = q.eq('id', only)
  const [users, roles, teams]: Row[][] = await Promise.all([
    q.order('full_name').limit(1000).then(rowsOf),
    db.from('custom_roles').select('id, display_name').then((r: { data: unknown }) => (r.data ?? []) as Row[]),
    db.from('teams').select('id, name').then((r: { data: unknown }) => (r.data ?? []) as Row[]),
  ])
  const custom = new Map(roles.map((r) => [String(r.id), text(r.display_name)]))
  const teamName = new Map(teams.map((r) => [String(r.id), text(r.name)]))
  return users
    .filter(hasStaffCard)
    .map((u) => ({
      id: `staff:${u.id}`,
      kind: 'staff' as const,
      name: text(u.full_name) ?? text(u.email) ?? 'Unnamed',
      detail: (u.custom_role_id ? custom.get(String(u.custom_role_id)) : null) ?? getRoleDisplayName(u.role as UserRole),
      team: u.team_id ? (teamName.get(String(u.team_id)) ?? null) : null,
      phone: text(u.phone),
      email: text(u.email),
    }))
}

async function loadCrews(admin: SupabaseClient, orgId: string, only?: string): Promise<DirectoryEntry[]> {
  const db = orgDb(admin, orgId)
  const legacy = only?.startsWith('legacy-') ? only.slice('legacy-'.length) : undefined
  let subQuery = db.from('sub_contractors').select('id, company_name, contact_name, phone, email, scheduling_email, tracks_time').eq('active', true)
  if (only !== undefined && !legacy) subQuery = subQuery.eq('id', only)
  let crewQuery = db.from('crews').select('id, name, phone').eq('active', true)
  if (legacy) crewQuery = crewQuery.eq('id', legacy)
  const [subs, crews]: Row[][] = await Promise.all([
    legacy ? Promise.resolve([] as Row[]) : subQuery.order('company_name').limit(500).then(rowsOf),
    only !== undefined && !legacy ? Promise.resolve([] as Row[]) : crewQuery.order('name').limit(200).then(rowsOf),
  ])
  return [
    ...subs.map((s) => ({
      // "Our own crew" is a crew (the time-tracked one, lib/org-crew-list.ts); the rest are subcontractors.
      id: `${s.tracks_time ? 'crew' : 'sub'}:${s.id}`,
      kind: s.tracks_time ? ('crew' as const) : ('sub' as const),
      name: text(s.company_name) ?? text(s.contact_name) ?? 'Unnamed',
      detail: text(s.contact_name) ?? (s.tracks_time ? 'Crew' : 'Subcontractor'),
      phone: text(s.phone),
      email: text(s.email) ?? text(s.scheduling_email),
    })),
    ...crews.map((c) => ({ id: `crew:legacy-${c.id}`, kind: 'crew' as const, name: text(c.name) ?? 'Crew', detail: 'Crew', phone: text(c.phone), email: null })),
  ]
}

async function loadSuppliers(admin: SupabaseClient, orgId: string, only?: string): Promise<DirectoryEntry[]> {
  const db = orgDb(admin, orgId)
  let q = db.from('vendors').select('id, name, contact_name, phone, email, order_email, sub_contractor_id').eq('active', true).is('deleted_at', null)
  if (only !== undefined) q = q.eq('id', only)
  const [vendors, subs]: Row[][] = await Promise.all([
    q.order('name').limit(500).then(rowsOf),
    db.from('sub_contractors').select('id').eq('active', true).limit(500).then(rowsOf),
  ])
  // A vendor that is one of the listed subs is already there under Crews / Subs.
  const listed = new Set(subs.map((s) => String(s.id)))
  return vendors
    .filter((v) => !(v.sub_contractor_id && listed.has(String(v.sub_contractor_id))))
    .map((v) => ({
      id: `supplier:${v.id}`,
      kind: 'supplier' as const,
      name: text(v.name) ?? 'Unnamed',
      detail: text(v.contact_name) ?? 'Supplier',
      phone: text(v.phone),
      email: text(v.email) ?? text(v.order_email),
    }))
}

async function loadBuilders(admin: SupabaseClient, profile: Profile, authUserId: string, only?: string): Promise<DirectoryEntry[]> {
  const access = await resolveBuilderViewAccess(admin, profile, authUserId)
  if (!access) return []
  const builders = await loadBuilderContactRows(admin, access, only === undefined ? undefined : [only.split(':')[0]])
  return builders.flatMap((b) => {
    const company = text(b.name) ?? 'Builder'
    const href = `/customers/${b.id}`
    const contacts = builderContactsOf(b)
    if (contacts.length === 0) return [{ id: `builder:${b.id}`, kind: 'builder' as const, name: company, detail: 'Builder', phone: null, email: null, href }]
    return contacts.map((c, i) => ({
      id: `builder:${b.id}:${i}`,
      kind: 'builder' as const,
      name: c.name,
      detail: [c.name === company ? 'Builder' : company, c.role, c.development].filter(Boolean).join(' · '),
      phone: c.phone,
      email: c.email,
      href,
    }))
  })
}

async function loadPartners(admin: SupabaseClient, profile: Profile, authUserId: string, only?: string): Promise<DirectoryEntry[]> {
  const access = await getPartnerAccess(admin, authUserId, profile)
  // Contacts are partners someone holds. Unclaimed ('open') ones are leads to claim, on the Referral Partners screen.
  let q = orgDb(admin, profile.org_id)
    .from('referral_partners')
    .select('id, name, company, phone, email, assigned_user_id, status, assignee:users!referral_partners_assigned_user_id_fkey(full_name)')
    .in('status', ['assigned', 'company_relationship'])
  if (only !== undefined) q = q.eq('id', only)
  const rows = rowsOf(await q.order('name').limit(1000))
  return rows.map((r) => {
    const shown = redactPartner({ phone: text(r.phone), email: text(r.email), notes: null, assigned_user_id: (r.assigned_user_id as string | null) ?? null, status: r.status as never }, authUserId, access)
    const assignee = (Array.isArray(r.assignee) ? r.assignee[0] : r.assignee) as { full_name?: string | null } | null | undefined
    const hidden = !shown.phone && !shown.email && (!!text(r.phone) || !!text(r.email))
    return {
      id: `partner:${r.id}`,
      kind: 'partner' as const,
      name: text(r.name) ?? 'Unnamed',
      detail: text(r.company) ?? 'Referral partner',
      phone: shown.phone,
      email: shown.email,
      note: hidden ? (assignee?.full_name ? `Ask ${assignee.full_name} for the number` : 'Ask the office for the number') : null,
      noteId: hidden && assignee?.full_name && r.assigned_user_id ? `staff:${r.assigned_user_id}` : null,
    }
  })
}

/** A subcontractor's own login gets no directory (and no Team page). */
export const seesDirectory = (profile: { role: string; is_super_admin?: boolean | null }) => profile.role !== SUB_LOGIN_ROLE || isSuperAdmin(profile)

/**
 * null = this sign-in gets no directory at all (a subcontractor's own login). `only` = one card's id: just that record is read
 * (the entries hold it or nothing). `viewer` = the caller's already-resolved thread viewer.
 */
export async function loadDirectory(admin: SupabaseClient, profile: Profile, authUserId: string, opts: { viewer?: ThreadViewer; only?: string } = {}): Promise<Directory | null> {
  if (!seesDirectory(profile)) return null
  const [viewer, perms] = await Promise.all([opts.viewer ?? resolveThreadViewer(admin, profile), resolveEffectivePermissionNames(admin, authUserId, profile)])
  const field = viewer.fieldRoleLike === true || isFieldRole(viewer)
  const failed: DirectoryKind[] = []
  const [onlyKind, ...rest] = (opts.only ?? '').split(':')
  const record = opts.only === undefined ? undefined : rest.join(':')
  const load = async (kind: DirectoryKind, run: () => Promise<DirectoryEntry[]>) => {
    // One card: only its own list is read ("crew" and "sub" come from the same reader).
    if (opts.only !== undefined && kind !== (onlyKind === 'sub' ? 'crew' : onlyKind)) return []
    try {
      return await run()
    } catch (e) {
      console.error(`directory: ${kind} failed`, e)
      failed.push(kind)
      return []
    }
  }
  const partnersAllowed = perms.fullAccess || perms.permissionNames.has('referral_partners:view')
  const lists = await Promise.all([
    load('staff', () => loadStaff(admin, profile.org_id, record)),
    load('crew', () => loadCrews(admin, profile.org_id, record)),
    load('supplier', async () => (field ? [] : loadSuppliers(admin, profile.org_id, record))),
    load('builder', async () => (field ? [] : loadBuilders(admin, profile, authUserId, record))),
    load('partner', async () => (partnersAllowed ? loadPartners(admin, profile, authUserId, record) : [])),
  ])
  const entries = lists.flat()
  return { entries: opts.only === undefined ? entries : entries.filter((e) => e.id === opts.only), customersLink: !field && canAccessCustomerRecordsFromPermissionNames(perms), failed }
}
