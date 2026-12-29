import type { SupabaseClient } from '@supabase/supabase-js'

import type { PortalCompany } from '@/components/portal/PortalShell'
import { CUSTOMER_INK, quoteColor, readCustomerButton, settingsOfRow } from '@/lib/company-look'
import { orgLogoHref } from '@/lib/files/files-object'
import { getDocumentBrand } from '@/lib/org-brand'

/** The company's own logo and customer button color. Nothing readable = no logo (the name shows) and near-black buttons. */
export async function loadCompanyFace(admin: SupabaseClient, orgId: string): Promise<{ logoHref: string | null; color: string; /** The color of its paper (invoice): the one a quote starts in. */ paperColor: string }> {
  try {
    // org-scope-ok: orgs is keyed by its own id (this company)
    const { data: org } = await admin.from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
    return { logoHref: orgLogoHref(orgId, (org ?? {}) as Parameters<typeof orgLogoHref>[1]), color: readCustomerButton((org as { settings?: unknown } | null)?.settings), paperColor: org ? quoteColor(settingsOfRow(org)) : CUSTOMER_INK }
  } catch {
    return { logoHref: null, color: '', paperColor: CUSTOMER_INK }
  }
}

/** The company's own name, contact and logo for every portal screen (identity from the org row only). */
export async function loadPortalCompany(admin: SupabaseClient, orgId: string): Promise<PortalCompany> {
  const brand = await getDocumentBrand(admin, orgId)
  return { name: brand.casualName || brand.name, phone: brand.phone, email: brand.email, ...(await loadCompanyFace(admin, orgId)) }
}
