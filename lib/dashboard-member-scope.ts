import type { SupabaseClient } from '@supabase/supabase-js'

import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

/**
 * Who is on a leaderboard: the Sisu boards, the dashboard Team scoreboard and heats all resolve their people here.
 *
 * SINGLE SOURCE OF TRUTH (owner decision, Nathan 2026-12-15). Three scopes, all inside ONE company — never across
 * companies (every read is fenced to `orgId`; a `manager_user_id` that points outside the company is ignored):
 *  - `national` = every person in this company.
 *  - `team`     = a manager plus everyone under them (the whole chain below, via `users.manager_user_id`). A rep's team
 *                 is their manager's team; a person who manages anyone sees their own team; someone with no manager
 *                 and no reports is a team of one.
 *  - `region`   = the nearest regional manager at or above the person (role `regional_manager` /
 *                 `regional_setter_manager`), plus everyone under them. With no regional manager above, the top of the
 *                 person's chain stands in (`fallback: true`), so the board is never empty.
 * Every person may pick any of the three. Boards show names, ranks and counts only (never dollars).
 *
 * Replaced (2026-12-15) the old `team_id` / `region_id` model (`resolveDashboardMemberScope`): the org chart that
 * payroll overrides and bonus approvals already use is the manager chain.
 */

export const LEADERBOARD_SCOPES = ['team', 'region', 'national'] as const
export type LeaderboardScope = (typeof LEADERBOARD_SCOPES)[number]

export function isLeaderboardScope(value: unknown): value is LeaderboardScope {
  return typeof value === 'string' && (LEADERBOARD_SCOPES as readonly string[]).includes(value)
}

/** Roles that head a region. */
const REGIONAL_ROLES = new Set(['regional_manager', 'regional_setter_manager'])

/** The scope a person sees when they have not picked one: owners/admins the company, regional managers their region. */
export function defaultLeaderboardScope(role: string | null | undefined): LeaderboardScope {
  if (isOrgSuperuserRoleSlug(role)) return 'national'
  if (REGIONAL_ROLES.has(String(role ?? '').toLowerCase().trim())) return 'region'
  return 'team'
}

export type OrgPerson = {
  id: string
  full_name: string | null
  role: string
  manager_user_id: string | null
  show_in_reports: boolean | null
  active: boolean | null
  custom_role_id?: string | null
}

/**
 * Everyone in ONE company (inactive and hidden people too: they keep credit for a past period; the board decides who
 * is shown). Service-role client.
 */
export async function loadOrgPeople(admin: SupabaseClient, orgId: string): Promise<OrgPerson[]> {
  return fetchSupabaseAllPages<OrgPerson>((from, to) =>
    admin
      .from('users')
      .select('id, full_name, role, manager_user_id, show_in_reports, active, custom_role_id')
      .eq('org_id', orgId)
      .order('id', { ascending: true })
      .range(from, to) as never
  )
}

export type ResolvedScope = {
  scope: LeaderboardScope
  /** Ids on the board (the viewer is always one of them). */
  memberIds: Set<string>
  /** Head of the team / region (null for national). */
  rootId: string | null
  /** Region only: no regional manager above the viewer, so the top of their chain stood in. */
  fallback: boolean
}

/** Pure: who is in `scope` for this viewer, from the company's people. */
export function resolveScopeMembers(people: OrgPerson[], viewerId: string, scope: LeaderboardScope): ResolvedScope {
  const byId = new Map(people.map((p) => [p.id, p]))
  if (scope === 'national') return { scope, memberIds: new Set([viewerId, ...people.map((p) => p.id)]), rootId: null, fallback: false }

  const viewer = byId.get(viewerId)
  if (!viewer) return { scope, memberIds: new Set([viewerId]), rootId: viewerId, fallback: false }

  const children = new Map<string, string[]>()
  for (const p of people) {
    if (!p.manager_user_id || !byId.has(p.manager_user_id) || p.manager_user_id === p.id) continue
    const list = children.get(p.manager_user_id) ?? []
    list.push(p.id)
    children.set(p.manager_user_id, list)
  }
  const managerOf = (id: string): string | null => {
    const m = byId.get(id)?.manager_user_id
    return m && m !== id && byId.has(m) ? m : null
  }

  let rootId = viewerId
  let fallback = false
  if (scope === 'team') {
    if (!(children.get(viewerId)?.length)) rootId = managerOf(viewerId) ?? viewerId
  } else {
    // region: walk up (cycle-safe) to the nearest regional manager, else the top of the chain.
    const seen = new Set<string>()
    let cur: string | null = viewerId
    let top = viewerId
    let found: string | null = null
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      top = cur
      if (REGIONAL_ROLES.has(String(byId.get(cur)?.role ?? '').toLowerCase().trim())) {
        found = cur
        break
      }
      cur = managerOf(cur)
    }
    rootId = found ?? top
    fallback = !found
  }

  const memberIds = new Set<string>([viewerId, rootId])
  const visited = new Set<string>([rootId])
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift() as string
    for (const child of children.get(id) ?? []) {
      if (visited.has(child)) continue // cycle-safe
      visited.add(child)
      memberIds.add(child)
      queue.push(child)
    }
  }
  return { scope, memberIds, rootId, fallback }
}

/**
 * Who sees the dashboard Team scoreboard — the same people as before the manager-chain move (owner, 2026-12-16):
 * owners/admins, sales and regional managers, and anyone on a team (`team_id`). One helper for the page and team-stats.
 */
export function canSeeTeamScoreboard(profile: { role?: string | null; team_id?: string | null }): boolean {
  const role = String(profile.role ?? '').toLowerCase().trim()
  return isOrgSuperuserRoleSlug(role) || role === 'sales_manager' || role === 'regional_manager' || !!profile.team_id
}
