/**
 * The fingerprint of the agreement terms a customer signed (server only): sha256 of the exact clause list of the contract's
 * agreement type, from the company's brand kit at signing (`order_form_contracts.terms_sha256`, migration 202612070060). A PDF
 * made later (finalize / regenerate) refuses when the company's current terms no longer match it — the PDF must print what was signed.
 */
import { createHash } from 'crypto'

import type { ContractTermsSet } from '@/lib/org-brand-kit'

export function contractTermsSha256(terms: ContractTermsSet, agreementType: string | null | undefined): string {
  const clauses = agreementType === 'contingency' ? terms.contingency : agreementType === 'repair' ? terms.repair : terms.installation
  return createHash('sha256').update(JSON.stringify(clauses), 'utf8').digest('hex')
}
