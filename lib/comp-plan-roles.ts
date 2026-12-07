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
 * COMP_PLAN_ROLE_OPTIONS = the shared server-side labels (pay week, Needs you); what a company's own comp plans screen
 * shows is its `orgs.settings.compPlanRoles` (readCompPlanRoleSetting below), else the plain list.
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
  return COMP_PLAN_ROLE_LABELS.has(role) || PLAIN_ROLE_OPTIONS.some((o) => o.role === role)
}

export function compPlanRoleLabel(role: string): string {
  return COMP_PLAN_ROLE_LABELS.get(role) ?? role
}

/**
 * A company's own names for roles on its comp plans screen: `orgs.settings.compPlanRoles` (company data, not a
 * per-company code branch — Nathan 2026-12-07, "treat ARX like any subscriber"). `roles` = the roles offered under
 * "Who it's for", in order, with the company's label and an optional short note; `newPlanRoles` = what a new plan starts
 * ticked with. Not set = the plain list below (door-knocking roles only with canvassing, Field Tech with crews) and a new
 * plan for anyone. Label only: pay comes from each person's assignment, never from these.
 */
export type CompPlanRoleSetting = { roles?: Array<{ role: string; label: string; note?: string | null }>; newPlanRoles?: string[] } | null | undefined

/** The setting from raw `orgs.settings`, keeping only well-formed rows (a bad value is the same as none). */
export function readCompPlanRoleSetting(settings: unknown): CompPlanRoleSetting {
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).compPlanRoles : null
  if (!raw || typeof raw !== 'object') return null
  const r = raw as { roles?: unknown; newPlanRoles?: unknown }
  const roles = Array.isArray(r.roles)
    ? r.roles
        .filter((x): x is { role: string; label: string; note?: string | null } => Boolean(x) && typeof (x as { role?: unknown }).role === 'string' && typeof (x as { label?: unknown }).label === 'string')
        .map((x) => ({ role: x.role, label: x.label, note: typeof x.note === 'string' && x.note.trim() ? x.note : null }))
    : []
  const newPlanRoles = Array.isArray(r.newPlanRoles) ? r.newPlanRoles.filter((x): x is string => typeof x === 'string') : []
  return { roles, newPlanRoles }
}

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

/** The roles a company's comp plans screen offers: its own list when it has one, else the plain list for its switches. */
export function compPlanRoleOptionsFor(ctx: { canvassing: boolean; fieldCrews: boolean; setting?: CompPlanRoleSetting }): CompPlanRoleOption[] {
  const own = ctx.setting?.roles ?? []
  if (own.length > 0) return own.map((o) => ({ role: o.role as UserRole, label: o.label, ...(o.note ? { note: o.note } : {}) }))
  const f = { canvassing: ctx.canvassing, servicePlans: ctx.fieldCrews, timeTracking: false }
  return PLAIN_ROLE_OPTIONS.filter((o) => roleOffered(o.role, f))
}

/** Role name for any role slug: the company's own label, else the plain name, else the shared label (unknown slugs read as the slug). */
export function compPlanRoleLabelFor(role: string, setting?: CompPlanRoleSetting): string {
  return setting?.roles?.find((o) => o.role === role)?.label ?? PLAIN_ROLE_OPTIONS.find((o) => o.role === role)?.label ?? compPlanRoleLabel(role)
}

/** The "Who it's for" list a NEW plan starts with: the company's own choice, else none (= anyone). */
export function defaultApplicableRoles(setting?: CompPlanRoleSetting): string[] {
  return [...(setting?.newPlanRoles ?? [])]
}
