/**
 * Development agreements (pure, client-safe). The builder signs ONE agreement per development, at the start; every lot job in it
 * is covered. The signing itself is the existing send-any-PDF engine (lib/signing/requests/*); this file only reads its status.
 * Status is never stored: it comes from the signature request (completed = signed, pending and not expired = sent, anything else = needed).
 */
import { developmentKey } from '@/lib/properties'

export type AgreementState = 'signed' | 'sent' | 'needed'
export type AgreementStatus = { state: AgreementState; /** The company's calendar day it was signed (YYYY-MM-DD). */ signedYmd: string | null; requestId: string | null }
export const AGREEMENT_NEEDED: AgreementStatus = { state: 'needed', signedYmd: null, requestId: null }

export type AgreementRequestFacts = { id: string; status: string; expires_at: string; completed_at: string | null; created_at: string; /** false = no non-company signer (the builder) has signed: staff signing their own side does not cover a development. */ builder_signed?: boolean }

/** One development's status from every request ever sent for it: signed wins, then a live pending one (newest), else needed. */
export function agreementStatusFrom(requests: readonly AgreementRequestFacts[], ymd: (iso: string) => string, now: Date = new Date()): AgreementStatus {
  const signed = requests.filter((r) => r.status === 'completed' && r.builder_signed !== false).sort((a, b) => (a.completed_at ?? a.created_at).localeCompare(b.completed_at ?? b.created_at))[0]
  if (signed) return { state: 'signed', signedYmd: ymd(signed.completed_at ?? signed.created_at), requestId: signed.id }
  const waiting = requests.filter((r) => r.status === 'pending' && new Date(r.expires_at).getTime() > now.getTime()).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  return waiting ? { state: 'sent', signedYmd: null, requestId: waiting.id } : AGREEMENT_NEEDED
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = (ymd: string) => {
  const [, m, d] = ymd.split('-').map(Number)
  return `${MONTHS[m - 1] ?? ''} ${d}`
}

/** "Agreement signed Nov 30" / "Sent, waiting" / "No signed agreement" (also for an expired, declined or voided request: the status only knows signed / waiting / neither). */
export function agreementLabel(s: AgreementStatus): string {
  if (s.state === 'signed') return s.signedYmd ? `Agreement signed ${dayLabel(s.signedYmd)}` : 'Agreement signed'
  return s.state === 'sent' ? 'Sent, waiting' : 'No signed agreement'
}

/** "Covered by development agreement (signed Nov 30)" for a lot job; null when not signed. */
export function coveredLabel(s: AgreementStatus): string | null {
  return s.state === 'signed' ? `Covered by development agreement${s.signedYmd ? ` (signed ${dayLabel(s.signedYmd)})` : ''}` : null
}

/** The ONE "send the development agreement" link: the send-a-form screen with the builder and development prefilled. Callers decide WHO may use it (maySendForms). */
export const developmentAgreementHref = (customerId: string, development: string): string => `/signing/new?customerId=${customerId}&development=${encodeURIComponent(development)}`

/** The map key for one builder + development. */
export const agreementKey = (customerId: string, community: string): string => `${customerId}|${developmentKey(community)}`

/** Lot job steps (Scheduled → Done → Invoiced → Paid): no quote, signature or deposit. Returns the index of the step the lot is IN. */
export const LOT_STAGES = ['Scheduled', 'Done', 'Invoiced', 'Paid'] as const
export function lotPipelineIndex(f: { scheduled: boolean; done: boolean; invoiced: boolean; paid: boolean }): number {
  if (f.paid) return 3
  if (f.invoiced) return 2
  if (f.done) return 1
  return 0
}
