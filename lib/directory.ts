/**
 * The company directory on the Team page (/team and the AI connector's `find_contact`): pure shaping and search, client-safe.
 * Nothing is stored here; every entry comes from a list the CRM already has (lib/directory-db.ts).
 */
/** crew = a company's own crews; sub = subcontractors (which is which: lib/directory-db.ts). */
export type DirectoryKind = 'staff' | 'crew' | 'sub' | 'supplier' | 'builder' | 'partner'

export const DIRECTORY_KINDS: readonly DirectoryKind[] = ['staff', 'crew', 'sub', 'supplier', 'builder', 'partner']

export type DirectoryEntry = {
  /** Unique across kinds: `<kind>:<record id>` (the panel's ?open= value). */
  id: string
  kind: DirectoryKind
  name: string
  /** Role, company or contact person. */
  detail: string
  phone: string | null
  email: string | null
  /** Staff: the team they are on. */
  team?: string | null
  /** A page about this entry (builders only). */
  href?: string | null
  /** Why there is no number here (a referral partner another rep holds). */
  note?: string | null
}

export const KIND_LABELS: Record<DirectoryKind, string> = { staff: 'Staff', crew: 'Crews', sub: 'Subs', supplier: 'Suppliers', builder: 'Builders', partner: 'Referral partners' }
/** One card's own label (the chips name the lists). */
export const KIND_ONE: Record<DirectoryKind, string> = { staff: 'Staff', crew: 'Crew', sub: 'Sub', supplier: 'Supplier', builder: 'Builder', partner: 'Referral partner' }

const digitsOf = (v: string) => v.replace(/\D/g, '')

/**
 * Every typed word must appear in the name, detail or email; a query made of phone characters also matches the number's digits,
 * however either side is punctuated.
 */
export function searchDirectory<T extends Pick<DirectoryEntry, 'name' | 'detail' | 'phone' | 'email'>>(entries: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...entries]
  const words = q.split(/\s+/)
  let digits = /^[\d\s()+.-]+$/.test(q) ? digitsOf(q) : ''
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1)
  return entries.filter((e) => {
    if (digits.length >= 3 && digitsOf(e.phone ?? '').includes(digits)) return true
    const hay = `${e.name} ${e.detail} ${e.email ?? ''}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
