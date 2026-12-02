import type { SupabaseClient } from '@supabase/supabase-js'

import { readOrgFeatureSettings, resolveOrgFeatures } from '@/lib/org-features'
import { getOrgBrandResult, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { builtInContractsAvailable, resolveOrgProfile } from '@/lib/org-profile'

/**
 * Does this company have a flow that makes a sale from a quote or contract (the built-in contracts, or online quote
 * approval)? Then forms are the other kind of document and the screens say "Forms don't create a sale"; a company without one
 * sends its own agreements through the same screen (lib/signing/forms-copy.ts). Reads are STRICT (the loaders that fall back
 * to defaults would hide a failed read): any read that is not ok says yes, the stricter wording.
 */
export async function loadHasSaleFlow(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const [settings, brand] = await Promise.all([readOrgFeatureSettings(admin, orgId), getOrgBrandResult(admin, orgId)])
    if (!brand.ok) return true
    return builtInContractsAvailable(resolveOrgProfile(settings), usesOriginalCompanyAssets(brand.brand)) || resolveOrgFeatures(settings, settings.entitlements).quoteApproval === true
  } catch {
    return true
  }
}
