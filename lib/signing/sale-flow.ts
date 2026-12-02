import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgFeatures } from '@/lib/org-features'
import { getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { builtInContractsAvailable, loadOrgProfile } from '@/lib/org-profile'

/**
 * Does this company have a flow that makes a sale from a quote or contract (the built-in contracts, or online quote
 * approval)? Then forms are the other kind of document and the screens say "Forms don't create a sale"; a company without one
 * sends its own agreements through the same screen (lib/signing/forms-copy.ts). A failed read says yes (the stricter wording).
 */
export async function loadHasSaleFlow(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const [profile, brand, features] = await Promise.all([loadOrgProfile(admin, orgId), getOrgBrand(admin, orgId), loadOrgFeatures(admin, orgId)])
    return builtInContractsAvailable(profile, usesOriginalCompanyAssets(brand)) || features.quoteApproval === true
  } catch {
    return true
  }
}
