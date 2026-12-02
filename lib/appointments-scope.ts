import type { SupabaseClient } from '@supabase/supabase-js'

import { NO_FEEDBACK_TYPES } from '@/lib/appointment-tiles'
import { categoryScopeOf, filterByLeadScope } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { isInsideSalesRoleLike } from '@/lib/inside-sales-follow-up'
import { resolveCanReassignAppointment } from '@/lib/permissions'

type Profile = { org_id: string; role: string; custom_role_id?: string | null } & Record<string, unknown>

/**
 * WHO sees WHICH appointments, in one place (the list API and the ticker's counts both use it, so a tile can never count a row the
 * list below it would not show): reps see their own (closer or setter); scheduling managers see all; inside sales also see the
 * insurance calls (calls have no closer); a person limited to some work categories sees only leads inside them.
 */
export async function appointmentVisibility(admin: SupabaseClient, userId: string, profile: Profile) {
  const canReassign = await resolveCanReassignAppointment(admin, profile as never)
  // The custom role's NAME decides "inside sales" (a setter on a call-center role), so it is loaded HERE, once, whatever profile shape the
  // caller has (the list route joins it, requireAuthApi does not): both callers always get the same answer. A failed read = no name
  // (stricter: inside sales only ever ADDS the insurance calls).
  const joined = Array.isArray(profile.custom_role) ? profile.custom_role[0] : (profile.custom_role as { name?: string; display_name?: string } | null | undefined)
  let customRole: { name?: string | null; display_name?: string | null } | null = joined ?? null
  if (!customRole && profile.custom_role_id) {
    const { data } = await admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).eq('org_id', profile.org_id).maybeSingle()
    customRole = (data as { name: string | null; display_name: string | null } | null) ?? null
  }
  const { permissionNames } = await resolveEffectivePermissionNames(admin, userId, { role: profile.role, custom_role_id: profile.custom_role_id })
  return {
    canReassign,
    /** Narrow a `scheduled_appointments` query (already company-scoped by the caller) to what this person may see. */
    apply<Q extends { or: (filters: string) => Q }>(query: Q): Q {
      if (canReassign) return query
      const insideSales = isInsideSalesRoleLike({
        role: profile.role,
        customRoleName: customRole?.name || null,
        customRoleDisplayName: customRole?.display_name || null,
        permissionNames,
      })
      return query.or(
        insideSales
          ? `closer_user_id.eq.${userId},canvasser_user_id.eq.${userId},appointment_type.eq.insurance_call`
          : `closer_user_id.eq.${userId},canvasser_user_id.eq.${userId}`
      )
    },
    /** Category limit (no limit = rows unchanged). */
    scopeRows<T extends { lead_id?: string | null }>(rows: readonly T[]): Promise<T[]> {
      return filterByLeadScope(admin, profile.org_id, categoryScopeOf(profile as never), rows, (a) => a.lead_id)
    },
  }
}

/**
 * "Needs feedback" as a database filter: still scheduled, in the past, and a kind of visit that takes the inspection feedback form.
 * An appointment with NO type counts (older rows were all inspections). The same rule, as code, is `needsFeedback` in
 * lib/appointment-tiles.ts (same NO_FEEDBACK_TYPES list): the list API and the ticker count both come from it.
 */
export function applyNeedsFeedback<Q extends { lt: (c: string, v: string) => Q; eq: (c: string, v: string) => Q; or: (f: string) => Q }>(query: Q, nowIso: string): Q {
  return query
    .lt('scheduled_for', nowIso)
    .eq('status', 'scheduled')
    .or(`appointment_type.is.null,appointment_type.not.in.(${Array.from(NO_FEEDBACK_TYPES).join(',')})`)
}
