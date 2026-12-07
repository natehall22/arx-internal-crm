import type { SupabaseClient } from '@supabase/supabase-js'

import { fetchLogoImage, signedOrgLogoUrl } from '@/lib/org-logo-serve'
import { readPaySheetSettings } from '@/lib/payroll-pay-sheet'
import type { Logo } from '@/lib/pdf/payroll-person-sheet'
import type { StatementLook } from '@/lib/pdf/payroll-statement'

export const LOGO_TIMEOUT_MS = 5000

/**
 * What the two pay documents (the pay sheet, the pay statement summary) are both drawn with: the company's own logo bytes, and its look.
 * Light on purpose: no PDF library is loaded here (the approve flow imports this).
 */
export async function loadLogo(admin: SupabaseClient, orgId: string): Promise<Logo> {
  try {
    const url = await signedOrgLogoUrl(admin, orgId)
    return url ? await fetchLogoImage(url, LOGO_TIMEOUT_MS) : null
  } catch {
    return null
  }
}

/**
 * The company's pay-document look (colors, plain-word labels, show-math switch from `orgs.settings.paySheet`) and its own logo: what the
 * pay sheet and the pay statement summary are both drawn with. Never throws: a failed read is the neutral look and no logo.
 */
export async function loadPayDocumentLook(admin: SupabaseClient, orgId: string): Promise<StatementLook> {
  try {
    const [{ data: org }, logo] = await Promise.all([admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(), loadLogo(admin, orgId)])
    const s = readPaySheetSettings(org?.settings)
    return { colors: s.colors, showMath: s.showMath, labels: s.labels, logo }
  } catch {
    return { ...readPaySheetSettings(null), logo: null }
  }
}

