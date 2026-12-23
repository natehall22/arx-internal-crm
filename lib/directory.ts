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
  /** The card the note points at (the rep who holds the number). */
  noteId?: string | null
}

export const KIND_LABELS: Record<DirectoryKind, string> = { staff: 'Staff', crew: 'Crews', sub: 'Subs', supplier: 'Suppliers', builder: 'Builders', partner: 'Referral partners' }
/** One card's own label (the chips name the lists). */
export const KIND_ONE: Record<DirectoryKind, string> = { staff: 'Staff', crew: 'Crew', sub: 'Sub', supplier: 'Supplier', builder: 'Builder', partner: 'Referral partner' }

const digitsOf = (v: string) => v.replace(/\D/g, '')
/** Lower case without accents, so "jose" finds "José". */
const fold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * Every typed word must appear in the name, detail or email; a query made of phone characters also matches the number's digits,
 * however either side is punctuated.
 */
export function searchDirectory<T extends Pick<DirectoryEntry, 'name' | 'detail' | 'phone' | 'email'>>(entries: readonly T[], query: string): T[] {
  const q = fold(query.trim())
  if (!q) return [...entries]
  const words = q.split(/\s+/)
  let digits = /^[\d\s()+.-]+$/.test(q) ? digitsOf(q) : ''
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1)
  return entries.filter((e) => {
    if (digits.length >= 3 && digitsOf(e.phone ?? '').includes(digits)) return true
    const hay = fold(`${e.name} ${e.detail} ${e.email ?? ''}`)
    return words.every((w) => hay.includes(w))
  })
}

/** Doing something right now (not just "has the app open" or offline): pinned under "Working now" and shown on the row. */
export function isWorkingNow(status: { tier: string; alert: boolean } | undefined): boolean {
  return !!status && (status.alert || ['on_job', 'on_break', 'appointment', 'knocking'].includes(status.tier))
}

export type DirectoryGroup<T> = { title: string | null; rows: T[] }

/** A-Z by name. On the whole list: "Working now" first, then one group per first letter. Filtered or searched: one plain A-Z list. */
export function directoryGroups<T extends { id: string; name: string }>(entries: readonly T[], opts: { sections: boolean; working: (entry: T) => boolean }): DirectoryGroup<T>[] {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name))
  if (!opts.sections) return [{ title: null, rows: sorted }]
  const now = sorted.filter(opts.working)
  const groups: DirectoryGroup<T>[] = now.length ? [{ title: 'Working now', rows: now }] : []
  for (const e of sorted) {
    if (opts.working(e)) continue
    const letter = /^[a-z]/i.test(e.name) ? e.name[0].toUpperCase() : '#'
    const group = groups.find((g) => g.title === letter)
    if (group) group.rows.push(e)
    else groups.push({ title: letter, rows: [e] })
  }
  return groups
}
