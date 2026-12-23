/** The admin Users page's filters (Role, Team, search) over the list the page already loaded. Client-safe. */
import { searchDirectory } from '@/lib/directory'

type FilterableUser = { full_name?: string | null; email?: string | null; phone?: string | null; role: string; custom_role_id?: string | null; team_id?: string | null }

/** role: a role slug, or `custom:<id>`; '' = all. team: a team id; '' = all. query: name, email or phone. */
export function filterUsers<T extends FilterableUser>(users: readonly T[], { role, team, query }: { role: string; team: string; query: string }): T[] {
  const picked = users.filter((u) => {
    if (role && (role.startsWith('custom:') ? u.custom_role_id !== role.slice('custom:'.length) : u.role !== role)) return false
    return !team || u.team_id === team
  })
  const searchable = picked.map((user) => ({ user, name: user.full_name ?? '', detail: '', email: user.email ?? null, phone: user.phone ?? null }))
  return searchDirectory(searchable, query).map((entry) => entry.user)
}
