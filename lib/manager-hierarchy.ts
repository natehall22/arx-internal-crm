/**
 * The org hierarchy (`users.manager_user_id`), walked DOWN in memory. Pure: the caller loads `id, manager_user_id` once,
 * company-scoped, and passes the map. (Walking UP from one person is `isUserInManagerHierarchy` in
 * lib/payroll-statement-access.ts.)
 */

/**
 * Everyone under `rootId` at any depth (direct and indirect reports). `userMap`: user id → their manager_user_id.
 * Cycle-safe (each person is visited once). `maxDepth` caps how many levels down are followed (default: no cap).
 * A cycle that leads back to the root can put the root itself in the result; callers add or drop the root as they need.
 */
export function collectDescendants(
  rootId: string,
  userMap: Map<string, string | null>,
  maxDepth: number = Infinity
): Set<string> {
  const childrenOf = new Map<string, string[]>()
  userMap.forEach((managerId, userId) => {
    if (!managerId) return
    const list = childrenOf.get(managerId)
    if (list) list.push(userId)
    else childrenOf.set(managerId, [userId])
  })
  const result = new Set<string>()
  let level = [rootId]
  for (let depth = 0; depth < maxDepth && level.length > 0; depth++) {
    const next: string[] = []
    for (const current of level) {
      for (const child of childrenOf.get(current) ?? []) {
        if (result.has(child)) continue
        result.add(child)
        next.push(child)
      }
    }
    level = next
  }
  return result
}
