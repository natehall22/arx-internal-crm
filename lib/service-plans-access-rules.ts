/**
 * Who edits plan templates and packages and pushes them to plans: admins (users.role 'admin' or 'owner') and owners
 * (`isSuperAdmin`) only (Nathan, 2026-12-03) — never everyone with jobs:edit. Pure and client-safe: the server routes
 * (servicePlanRouteAuth), the package page and the Settings cards (lib/settings-flags.ts) all use THIS one predicate.
 */
export function canManageTemplates(feature: boolean, role: string | null | undefined, isOwner: boolean): boolean {
  return feature && (isOwner || role === 'admin' || role === 'owner')
}
