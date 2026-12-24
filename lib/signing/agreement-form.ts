/**
 * Where the company's separate agreement stands on an approved quote (pure, client-safe). It is an ordinary form sent for signature
 * (lib/signing/requests/*); its state is read from the requests on the deal and never stored. Wording only: it holds nothing
 * back and counts nothing (sale, job and schedule run on the approval, lib/quotes/approve.ts).
 */
import { signingMatches } from '@/lib/signing-tiles'

export type AgreementFormState = 'not_sent' | 'sent' | 'signed' | 'declined' | 'expired' | 'unknown'
export type AgreementFormRequest = {
  id: string; title: string; status: string; created_at: string; expires_at: string | null; completed_at?: string | null; created_by?: string | null; template_id?: string | null
  signers: ReadonlyArray<{ is_company?: unknown; status?: unknown; signed_at?: unknown }>
}
/** What the quote page, customer file and job draw (made by lib/signing/agreement-form-db.ts). */
export type AgreementFormView = {
  quoteId: string
  /** The company's name for its agreement ("Contractor Agreement"), or "Agreement" when it set none. */
  name: string
  quoteNumber: string | null
  state: AgreementFormState
  /** "Not sent", "Sent", "Signed Dec 4, 2026", "Declined", "Expired". */
  label: string
  /** Opens that request in Forms (resend, signed PDF); only for a person who may read it. */
  openHref: string | null
  /** Set only for a person who may send forms, while there is something to send. */
  send: null | { customerId: string | null; opportunityId: string | null; jobId: string | null; name: string | null; email: string | null; title: string; templateId: string | null; quoteId: string }
  /** The company has no saved form yet: where an owner uploads it. */
  uploadHref: string | null
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

/** The title a send starts with: it names the quote it covers. */
export const agreementFormTitle = (name: string, quoteNumber: string | null) => `${name}${quoteNumber ? ` ${quoteNumber}` : ''}`

/**
 * Is this request the agreement for this quote? What the button stored when it was sent decides (`sentFor`, the quote's id). A form sent
 * another way counts only on the quote's own deal, when it was made from the agreement's saved form or its title starts with the agreement's
 * name, and only if it can't be another quote's: with several approved quotes on the deal it must also name this one's number.
 */
export function isAgreementForm(
  r: Pick<AgreementFormRequest, 'title' | 'template_id'>,
  a: { quoteId: string; name: string; quoteNumber: string | null; otherNumbers: readonly string[]; templateIds: readonly string[]; /** The quote id stored when it was sent; null = none. */ sentFor: string | null; onDeal: boolean }
): boolean {
  if (a.sentFor) return a.sentFor === a.quoteId
  if (!a.onDeal) return false
  const title = norm(r.title)
  if (!title.startsWith(norm(a.name)) && !(r.template_id && a.templateIds.includes(r.template_id))) return false
  return a.otherNumbers.length === 0 || (!!norm(a.quoteNumber) && title.endsWith(` ${norm(a.quoteNumber)}`))
}

/** Every customer signer has signed: the customer signed, whether or not our own countersignature is in yet. Null = not signed. */
function customerSignedAt(r: AgreementFormRequest): string | null {
  const theirs = r.signers.filter((s) => s.is_company !== true)
  if (r.status !== 'pending' && r.status !== 'completed') return null
  if (theirs.length === 0 || !theirs.every((s) => s.status === 'signed')) return null
  return theirs.map((s) => String(s.signed_at ?? '')).sort().slice(-1)[0] || r.completed_at || r.created_at
}

/** One answer from every matching request: signed wins, then a live one, then how the newest ended. A voided one counts as never sent. */
export function agreementFormState(requests: readonly AgreementFormRequest[], now: number = Date.now()): { state: Exclude<AgreementFormState, 'unknown'>; request: AgreementFormRequest | null; signedAt: string | null } {
  const newest = [...requests].sort((a, b) => b.created_at.localeCompare(a.created_at))
  for (const r of newest) {
    const signedAt = customerSignedAt(r)
    if (signedAt) return { state: 'signed', request: r, signedAt }
  }
  const live = newest.find((r) => signingMatches(r as never, 'waiting', null, now))
  if (live) return { state: 'sent', request: live, signedAt: null }
  const ended = newest.find((r) => signingMatches(r as never, 'stuck', null, now))
  return ended ? { state: ended.status === 'declined' ? 'declined' : 'expired', request: ended, signedAt: null } : { state: 'not_sent', request: null, signedAt: null }
}
