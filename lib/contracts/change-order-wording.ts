import type { SupabaseClient } from '@supabase/supabase-js'

import { agreementNamesFor } from '@/lib/contracts/agreement-names'
import { agreementTitle, APPROVED_QUOTE_NAME, DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { loadOrgProfile } from '@/lib/org-profile'

/** What a change order says it modifies. The roofing profile keeps its own word (the PDF is unchanged for it). */
export const ROOFING_CHANGE_ORDER_DOCUMENT = DEFAULT_AGREEMENT_NAME
export const OTHER_CHANGE_ORDER_DOCUMENT = 'approved quote or agreement'

/**
 * Server: the document a change order modifies, by the name THAT agreement was signed under (never today's word: the sentence
 * is about the original). Signed under a company's own name → that name; otherwise, or with no agreement linked, roofing →
 * "Installation Agreement" and every other profile → the quote / agreement the customer approved.
 */
export async function changeOrderDocumentName(client: SupabaseClient, orgId: string | null | undefined, originalContractId?: string | null): Promise<string> {
  if (orgId && originalContractId) {
    const signedAs = (await agreementNamesFor(client, orgId, [originalContractId])).get(originalContractId)
    if (signedAs === APPROVED_QUOTE_NAME) return OTHER_CHANGE_ORDER_DOCUMENT
    // Repair / contingency titles are not a company's own name: those keep today's wording.
    if (signedAs && !['installation', 'repair', 'contingency'].some((type) => agreementTitle(type) === signedAs)) return signedAs
  }
  const profile = await loadOrgProfile(client, orgId)
  return profile.id === 'roofing' ? ROOFING_CHANGE_ORDER_DOCUMENT : OTHER_CHANGE_ORDER_DOCUMENT
}
