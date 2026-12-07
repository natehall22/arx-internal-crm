/**
 * Who may be given a team override on a date: the screen-side twin of the rule `assign_management_comp_overlay`
 * enforces in SQL (an active manager with at least one active direct report effective that day), so the Add person
 * sheet never offers a team override the database will refuse.
 *
 * Payroll builds each override line from three effective-dated records (lib/job-derived-commission-lines.ts,
 * lib/management-comp-overlay.ts): the overlay assignment (who holds it, which lane, which dates), the plan's rate
 * version for that lane, and `user_manager_assignments` (whose sales roll up to whom). Pure: no database, no clock.
 */

export type ManagerAssignmentInput = {
  user_id: string
  manager_user_id: string
  effective_from: string
  effective_to: string | null
}

function isEffectiveOn(row: { effective_from: string; effective_to: string | null }, date: string): boolean {
  return row.effective_from <= date && (row.effective_to === null || row.effective_to >= date)
}

export function eligibleOverrideManagerIds(input: {
  managerAssignments: readonly ManagerAssignmentInput[]
  activeUserIds: ReadonlySet<string>
  onDate: string
}): Set<string> {
  const { managerAssignments, activeUserIds, onDate } = input
  return new Set(
    managerAssignments
      .filter((row) => activeUserIds.has(row.user_id) && isEffectiveOn(row, onDate))
      .map((row) => row.manager_user_id)
      .filter((managerUserId) => activeUserIds.has(managerUserId))
  )
}
