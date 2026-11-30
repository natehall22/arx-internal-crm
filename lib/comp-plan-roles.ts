/**
 * Which `users.role` slugs a comp plan may be tagged as applying to.
 *
 * `comp_plans.applicable_roles` is a labelling/filter aid only — payroll pays from the
 * explicit `user_comp_plans` assignment, never from this array (see
 * lib/payroll-export.ts and app/api/user/comp-plan/route.ts, neither of which reads it).
 * Editing this list therefore cannot change anyone's pay; it only changes what an admin
 * can tick in the builder.
 *
 * Every value here is typed as `UserRole`, so TypeScript rejects invented role strings.
 * Labels carry the published ARX comp-ladder rung name where one exists; the raw slug is
 * always shown next to it so an admin can tell `canvasser` (the role field marketers
 * actually hold today) from `setter`.
 */

import type { UserRole } from '@/lib/types/database'
import { roleOffered } from '@/lib/role-presets'

export type CompPlanRoleOption = {
  role: UserRole
  /** Ladder rung name shown to the admin. */
  label: string
  /** Optional one-line clarification under the label. */
  note?: string
}

export const COMP_PLAN_ROLE_OPTIONS: CompPlanRoleOption[] = [
  { role: 'canvasser', label: 'Field Marketer', note: 'Ladder rung 1 — base %; weekly floor is a separate program' },
  { role: 'setter', label: 'Senior Field Marketer', note: 'Ladder rung 2 — base % + inspection %' },
  { role: 'sales_rep', label: 'Closer', note: 'Ladder rung 3 — the role closers hold today' },
  { role: 'closer', label: 'Closer (alt slug)', note: 'No users hold this slug today' },
  { role: 'setter_manager', label: 'Setter Manager', note: 'Ladder rung 4 — base % + inspection % + team override' },
  { role: 'sales_manager', label: 'Sales Manager', note: 'Ladder rung 5 — base % + self-gen + inspection % + override' },
  { role: 'regional_setter_manager', label: 'Regional Setter Manager' },
  { role: 'regional_manager', label: 'Regional Manager' },
  { role: 'inside_sales', label: 'Inside Sales' },
  { role: 'call_center', label: 'Call Center' },
  { role: 'operations', label: 'Operations' },
]

const COMP_PLAN_ROLE_LABELS = new Map<string, string>(
  COMP_PLAN_ROLE_OPTIONS.map((o) => [o.role, o.label])
)

export function isKnownCompPlanRole(role: string): boolean {
  return COMP_PLAN_ROLE_LABELS.has(role)
}

export function compPlanRoleLabel(role: string): string {
  return COMP_PLAN_ROLE_LABELS.get(role) ?? role
}

/**
 * Roles that flip a plan to `is_manager_plan` (unlocking the personal-sales and
 * team-override options). `regional_setter_manager` is included — it was missing from the
 * builder's inline list even though it is a real role slug elsewhere in the system.
 */
export const COMP_PLAN_MANAGER_ROLES: readonly UserRole[] = [
  'sales_manager',
  'setter_manager',
  'regional_manager',
  'regional_setter_manager',
]

const MANAGER_ROLE_SET = new Set<string>(COMP_PLAN_MANAGER_ROLES)

export function isCompPlanManagerRole(role: string): boolean {
  return MANAGER_ROLE_SET.has(role)
}

/**
 * The roles a company's own Comp plans screen offers under "Applies to". The original company keeps the published
 * ladder list exactly (COMP_PLAN_ROLE_OPTIONS, with its rung notes). Everyone else gets plain names for the roles they
 * can actually use (Field Tech first when the company has crews; door-knocking roles only when canvassing is on) — no
 * ladder rungs, no notes. Label only: pay comes from each person's assigned plan.
 */
const PLAIN_ROLE_OPTIONS: CompPlanRoleOption[] = [
  { role: 'field_tech', label: 'Field Tech' },
  { role: 'owner', label: 'Owner' },
  { role: 'admin', label: 'Admin' },
  { role: 'canvasser', label: 'Canvasser' }, // roofing-ok: offered only when canvassing is on (roleOffered)
  { role: 'setter', label: 'Setter' }, // roofing-ok: offered only when canvassing is on (roleOffered)
  { role: 'sales_rep', label: 'Salesperson' },
  { role: 'inside_sales', label: 'Inside Sales' },
  { role: 'call_center', label: 'Call Center' },
  { role: 'setter_manager', label: 'Setter Manager' }, // roofing-ok: offered only when canvassing is on (roleOffered)
  { role: 'sales_manager', label: 'Sales Manager' },
  { role: 'regional_setter_manager', label: 'Regional Setter Manager' }, // roofing-ok: offered only when canvassing is on (roleOffered)
  { role: 'regional_manager', label: 'Regional Manager' },
  { role: 'operations', label: 'Office / Operations' },
]

export function compPlanRoleOptionsFor(ctx: { original: boolean; canvassing: boolean; fieldCrews: boolean }): CompPlanRoleOption[] {
  if (ctx.original) return COMP_PLAN_ROLE_OPTIONS
  const f = { canvassing: ctx.canvassing, servicePlans: ctx.fieldCrews, timeTracking: false }
  return PLAIN_ROLE_OPTIONS.filter((o) => roleOffered(o.role, f))
}

/** Role name for any role slug: the original company's ladder label, else the plain name (unknown slugs read as the slug). */
export function compPlanRoleLabelFor(role: string, original: boolean): string {
  if (original) return compPlanRoleLabel(role)
  return PLAIN_ROLE_OPTIONS.find((o) => o.role === role)?.label ?? compPlanRoleLabel(role)
}

/**
 * Bonus tiers sit on commission plans. Hourly plans pay no commission lines (lib/comp-plan-payability.ts), so the section
 * would sit unused there; tiers already saved on the plan always stay visible so nothing is hidden from the owner.
 * (Sit-count tiers need door knocking: the basis list handles that in the screen.)
 */
export function showBonusTiersSection(a: { planType: string; hasTiers: boolean; original: boolean }): boolean {
  return a.original || a.hasTiers || a.planType !== 'hourly'
}

/** What the save error says when the database function behind "assign plan" is the old, role-checking one (migration not applied yet). */
export function assignPlanErrorMessage(raw: string | undefined | null): string {
  if (raw && /not compatible with the recipient role/i.test(raw)) {
    return 'This plan is tagged for other roles, and the database still needs its update before it can be assigned to this person. Pick a plan tagged for their role, or ask support to finish the update.'
  }
  return raw || 'Failed to assign comp plan'
}

/** The "Applies to" list a NEW plan starts with: the original company's historic sales role; everyone else = anyone. */
export function defaultApplicableRoles(original: boolean): string[] {
  return original ? ['sales_rep'] : []
}

/**
 * Plans an admin may assign: every active primary plan ("Applies to" is only a label — pay comes from the assignment).
 * Plans tagged for the person's role sort first; a plan tagged for other roles stays selectable, with a note.
 */
export function assignablePlans<P extends { is_active: boolean; plan_purpose: string; applicable_roles: string[] | null; name: string }>(
  plans: P[],
  role: string | undefined,
  /** The original company keeps its old strict list (only plans tagged with the person's role, in saved order, no notes). */
  strict = false
): { plan: P; note: string[] | null }[] {
  if (strict) {
    return plans
      .filter((p) => p.is_active && p.plan_purpose !== 'management_overlay' && (!role || (p.applicable_roles ?? []).includes(role)))
      .map((plan) => ({ plan, note: null }))
  }
  const rows = plans
    .filter((p) => p.is_active && p.plan_purpose !== 'management_overlay')
    .map((plan) => {
      const roles = plan.applicable_roles ?? []
      const fits = roles.length === 0 || !role || roles.includes(role)
      return { plan, note: fits ? null : roles, rank: fits && roles.length > 0 && role ? 0 : fits ? 1 : 2 }
    })
  return rows.sort((a, b) => a.rank - b.rank || a.plan.name.localeCompare(b.plan.name)).map(({ plan, note }) => ({ plan, note }))
}

