import type { SupabaseClient } from '@supabase/supabase-js'

import { signedOrgLogoUrl } from '@/lib/org-logo-serve'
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
    if (!url) return null
    // A slow or stuck download must not hold up approving a week or sending its emails: give up and draw no logo.
    const res = await fetch(url, { signal: AbortSignal.timeout(LOGO_TIMEOUT_MS) })
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return { data: bytes, format: 'PNG' }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { data: bytes, format: 'JPEG' }
    return null // other formats (svg, webp) are not drawn; the company name stands alone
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

