/** The one place a viewer + company become Settings gate flags — used by the hub (/admin) and every /admin/s/<page> page. */
import { canManageCanvassTerritories } from '@/lib/canvass-territory-manager-roles'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { mayOpenJobProfit } from '@/lib/job-profit-access'
import type { User } from '@/lib/types/database'
import type { ResolvedOrgProfile } from '@/lib/org-profile'
import type { SettingsFlags } from '@/lib/settings-registry'
import type { SupabaseClient } from '@supabase/supabase-js'

import { mayManageSavedForms } from '@/lib/signing/access'
import { canManageTemplates } from '@/lib/service-plans-access-rules'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'

export async function settingsFlagsFor(admin: SupabaseClient, profile: User, orgProfile: ResolvedOrgProfile): Promise<SettingsFlags> {
  // A failed permission read says no (the saved-forms entry stays hidden).
  const canFormTemplates = await mayManageSavedForms(admin, { id: profile.id, role: profile.role, custom_role_id: (profile as { custom_role_id?: string | null }).custom_role_id }).catch(() => false)
  const perms = await resolveEffectivePermissionNames(admin, profile.id, profile as never).catch(() => null)
  return {
    canJobProfit: !!perms && mayOpenJobProfit(profile, perms),
    features: orgProfile.features,
    terms: orgProfile.terms,
    profileId: orgProfile.id,
    hiddenHrefs: [...orgProfile.nav.hidden, ...orgProfile.settingsHidden],
    text: orgProfile.settingsText,
    canCost: ['admin', 'operations'].includes(profile.role),
    canPayroll: ['admin', 'owner', 'operations'].includes(profile.role),
    canSuperuser: ['admin', 'owner'].includes(profile.role),
    canWorkAreas: canManageCanvassTerritories(profile.role),
    canOwner: isOwnerProfile(profile),
    canSuperAdmin: isSuperAdmin(profile),
    canFormTemplates,
    canPlanTemplates: canManageTemplates(true, profile.role, isSuperAdmin(profile)),
  }
}
