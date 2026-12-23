import type { SupabaseClient } from '@supabase/supabase-js'

import { DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { hasCustomAgreementName, loadOrgProfile, t, type ResolvedOrgProfile } from '@/lib/org-profile'

/** What a change order says it modifies. The roofing profile keeps its own word (the PDF is unchanged for it). */
export const ROOFING_CHANGE_ORDER_DOCUMENT = DEFAULT_AGREEMENT_NAME
export const OTHER_CHANGE_ORDER_DOCUMENT = 'approved quote or agreement'

/**
 * Pure: the document a change order modifies. A company that named its agreement (Settings → Quotes & signing → Agreement
 * name) gets that name; otherwise roofing → "Installation Agreement", every other profile → the quote / agreement it approved.
 */
export function changeOrderDocumentNameFor(profile: Pick<ResolvedOrgProfile, 'id' | 'terms'>): string {
  if (hasCustomAgreementName(profile)) return t(profile, 'agreement')
  return profile.id === 'roofing' ? ROOFING_CHANGE_ORDER_DOCUMENT : OTHER_CHANGE_ORDER_DOCUMENT
}

/** Server: the document name for this company's change orders (`changeOrderDocumentNameFor`). */
export async function changeOrderDocumentName(client: SupabaseClient, orgId: string | null | undefined): Promise<string> {
  return changeOrderDocumentNameFor(await loadOrgProfile(client, orgId))
}
