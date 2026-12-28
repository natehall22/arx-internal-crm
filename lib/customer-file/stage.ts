import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { isAccepted, isDraft, liveQuotes } from '@/lib/contracts/live-quotes'
import type { FileTab } from '@/lib/customer-file/access'
import { formatDateShort } from '@/lib/format'
import { WAITING_QUOTE_STATUSES } from '@/lib/proposal-tiles'
import { ymdInZone } from '@/lib/timezone'
import { approvalOneTimeCents } from '@/lib/quotes/recurring'
import { BASE_TERMS, type Terms } from '@/lib/industry-profiles'

/** The company's words for the steps (lib/org-profile.ts terms; default = today's words). */
export type StageTerms = Pick<Terms, 'inspection' | 'proposal' | 'install' | 'installed'>

/** The ONE answer to "is this company's sale an online quote approval?", for the stepper and Needs doing alike. */
export function saleIsByApproval(profile: { id: string; features: { quoteApproval?: boolean } }): boolean {
  return !!profile.features.quoteApproval && profile.id !== 'roofing'
}

/**
 * A quote on this deal could not be sold any more (it was approved, or signed where the sale is an approval), so "New quote"
 * starts a new deal first. A company that signs contracts (roofing) keeps adding quotes to a signed deal.
 */
export function dealTakesNoMoreQuotes(profile: Parameters<typeof saleIsByApproval>[0], o: { approvedQuoteOnly: boolean; signed: boolean; acceptedQuote: boolean }): boolean {
  return o.approvedQuoteOnly || (saleIsByApproval(profile) && (o.signed || o.acceptedQuote))
}

/** Where a deal's quotes stand, for the approval step's words. Display only: nothing is sold, billed or counted from this. */
export type QuoteStanding = 'accepted' | 'waiting' | 'declined' | null

export function quoteStanding(rows: Array<{ status: string | null; accepted_at?: string | null }>, o: { cancelled: boolean; voidedApproval: boolean }): QuoteStanding {
  const live = liveQuotes(rows)
  if (rows.length > 0 && live.length === 0) return 'declined'
  if (o.cancelled) return null
  if (!o.voidedApproval && live.some(isAccepted)) return 'accepted'
  return live.some((q) => !isDraft(q) && !isAccepted(q)) ? 'waiting' : null
}

/** Is the customer holding this quote with no answer yet? Sent or viewed (the Dashboard's rule), and not accepted. A won or lost deal's quotes wait on nobody. */
export function quoteWaits(q: { status: string | null; accepted_at?: string | null }, dealStatus: string | null): boolean {
  return dealStatus !== 'won' && dealStatus !== 'lost' && !isAccepted(q) && (WAITING_QUOTE_STATUSES as readonly string[]).includes(q.status ?? '')
}

/**
 * The quotes the header's "Follow up" is about: those waiting on this open deal (`quoteWaits`). None while a sale agreement is out
 * for signature, which is still "Get it signed".
 */
export function quotesToFollowUp<Q extends { opportunity_id?: string | null; status: string | null; accepted_at?: string | null }>(
  quotes: readonly Q[],
  agreements: ReadonlyArray<{ opportunity_id?: string | null; status?: string | null; agreement_type?: string | null }>,
  deal: { id: string; status: string | null }
): Q[] {
  const here = (r: { opportunity_id?: string | null }) => !r.opportunity_id || r.opportunity_id === deal.id
  const agreementOut = agreements.some((c) => here(c) && !['draft', 'completed', 'voided'].includes(c.status ?? '') && (SALE_AGREEMENT_TYPES as readonly string[]).includes(c.agreement_type ?? ''))
  return agreementOut ? [] : quotes.filter((q) => here(q) && quoteWaits(q, deal.status))
}

/**
 * When a quote went out, on the company's calendar: the first send (`sent_at`, else a link's send), and whether a link went
 * again on a later day. Null day = nobody recorded a send, so no date is said.
 */
export function quoteSent(sentAt: string | null | undefined, lastLinkAt: string | null | undefined, zone: string): { day: string | null; resent: boolean } {
  const dayOf = (v: string | null | undefined) => (v ? ymdInZone(new Date(v), zone) : null)
  const day = dayOf(sentAt || lastLinkAt)
  const last = dayOf(lastLinkAt)
  return { day, resent: !!day && !!last && last > day }
}

/** The one line for a waiting quote: "Awaiting approval · Sent Dec 20" (the file's one wording), or "Sent Dec 20, waiting for a signature". */
export function sentQuoteLine(sent: { day: string | null; resent: boolean }, byApproval: boolean): string {
  const when = sent.day ? `${sent.resent ? 'First sent' : 'Sent'} ${formatDateShort(sent.day)}` : 'Sent'
  return byApproval ? `Awaiting approval · ${when}` : `${when}, waiting for a signature`
}

/** What the header and the Sales summary say about the sale: an approval company's says where the approval step stands. */
export function agreementState(steps: StageStep[], o: { signed: boolean; approvedQuoteOnly: boolean; proposalWord: string }): string {
  if (o.approvedQuoteOnly) return `${o.proposalWord} approved`
  if (o.signed) return 'Signed'
  const sale = steps.find((s) => s.key === 'signed' && s.byApproval)
  return sale?.label === 'Awaiting approval' || sale?.label === 'Plan active' ? sale.label : sale?.label === 'Approved' ? `${o.proposalWord} approved` : 'Not signed'
}

/** An approved quote with no job. `oneTime` false = recurring service only, which never makes a job. `barred` = the viewer may not open quotes. */
export type ApprovedNoJob = { quoteId: string; oneTime: boolean; barred?: boolean }

/**
 * The accepted quote to open, among those with one-time money (else any): the one behind a completed approval, else the newest
 * accepted. The approval record says what was one-time (a plan-only approval keeps an estimate in `total_cents`); a quote
 * accepted without one goes by its own total.
 */
export function approvedNoJob(
  accepted: Array<{ id: string; total?: number | string | null; accepted_at?: string | null }>,
  approvals: Array<{ id?: string; proposal_id: string; total_cents: number; snapshot: { planOnly?: boolean } | null; approved_at?: string | null }>,
  completedApprovalIds: string[] = []
): ApprovedNoJob | null {
  const all = accepted.map((q) => {
    const a = approvals.find((x) => x.proposal_id === q.id)
    return {
      quoteId: q.id,
      oneTime: a ? approvalOneTimeCents({ total_cents: a.total_cents, snapshot: a.snapshot ?? {} }) > 0 : Number(q.total) > 0,
      completed: !!a?.id && completedApprovalIds.includes(a.id),
      at: Date.parse(q.accepted_at ?? a?.approved_at ?? '') || 0,
    }
  })
  const oneTime = all.filter((q) => q.oneTime)
  const [pick] = (oneTime.length ? oneTime : all).sort((a, b) => Number(b.completed) - Number(a.completed) || b.at - a.at)
  return pick ? { quoteId: pick.quoteId, oneTime: pick.oneTime } : null
}

/** What to say about it, on the Sales card and the deal page alike: never a schedule, and a link only to a quote they may open. */
export function approvedNoJobStep(a: ApprovedNoJob, proposalWord: string): { title: string; body: string; href?: string; label?: string } {
  const title = `${proposalWord} approved`
  if (!a.oneTime) return { title, body: 'Recurring service only, so there is no job to schedule.' }
  if (a.barred) return { title, body: 'There is no job for it yet.' }
  return { title, body: 'Open it to see what was approved.', href: `/proposals/${a.quoteId}`, label: `Open the approved ${proposalWord.toLowerCase()}` }
}

/** The header's next step for it: look at the approved quote. */
export function approvedNoJobNext(a: ApprovedNoJob, terms: StageTerms = BASE_TERMS): { label: string; tab: FileTab; href: string } | null {
  const { href, label } = approvedNoJobStep(a, terms.proposal)
  return href && label ? { label, tab: 'sales', href } : null
}

/** The progress stepper in the file header (7 steps: payroll is not a step anyone works; "sent to payroll" shows in the Money section). Clicking a step jumps to the tab that owns it. */
export type StageInput = {
  inspectionSet: boolean
  /** `visitSkipped`: past the visit step with no visit on record. */
  inspectionSkipped?: boolean
  hasProposal: boolean
  signed: boolean
  /** The sale step is an online quote approval, not a signature: the step reads "Approval", "Awaiting approval" or "Approved". Absent = "Signed", as always. */
  byApproval?: boolean
  /** `quoteStanding` of the deal's quotes; read only when the sale is by approval. */
  quote?: QuoteStanding
  /** Won, no job, and the customer has an active recurring service plan (a plan sold on the spot has no quote or contract): past every pre-sale step, the plan's visits are the schedule, so nothing is left to "do". Absent = false; every other deal is unchanged. */
  recurring?: boolean
  job: null | {
    status: string
    scheduled: boolean
    completed: boolean
    paid: boolean
    cancelled: boolean
  }
}

export type StageStep = {
  key: string
  label: string
  tab: FileTab
  state: 'done' | 'current' | 'todo'
  /** Set on the sale step when the sale is a quote approval (the label changes with where it stands). */
  byApproval?: boolean
  /** Set on the current sale step when a quote is out with the customer: the next step is to follow up on it. */
  sent?: boolean
  /** Every quote was declined: the thing to do is a new one, not an approval. */
  declined?: boolean
  /** Passed (`state` is done, so it is never the next step) without it having happened: drawn unchecked. */
  skipped?: boolean
}

export function buildStages(i: StageInput, terms: StageTerms = BASE_TERMS): StageStep[] {
  const j = i.job
  const sold = !!i.recurring && !j // only ever won + no job + active plan
  const done = [
    true,
    i.inspectionSet || sold,
    i.hasProposal || sold,
    i.signed || sold || (!!i.byApproval && i.quote === 'accepted'),
    (!!j && j.scheduled && !j.cancelled) || sold,
    !!j && j.completed,
    !!j && j.paid,
  ]
  const defs: Array<[string, string, FileTab]> = [
    ['lead', 'Lead', 'sales'],
    ['inspection', terms.inspection, 'sales'],
    ['proposal', terms.proposal, 'sales'],
    ['signed', 'Signed', 'sales'],
    ['scheduled', 'Scheduled', 'job'],
    ['installed', terms.installed, 'job'],
    ['paid', 'Paid', 'money'],
  ]
  // The current step is the first one not done.
  // A recurring plan has no install to finish or collect on this deal: no step is "current".
  const firstOpen = sold ? -1 : done.findIndex((d) => !d)
  return defs.map(([key, label, tab], idx) => {
    const state: StageStep['state'] = done[idx] ? 'done' : idx === firstOpen ? 'current' : 'todo'
    // Never "Approved" before it is: a quote-approval company's sale step is named by where it stands.
    const out = key === 'signed' && state === 'current' && i.quote === 'waiting' ? { sent: true } : {}
    const passed = key === 'inspection' && state === 'done' && i.inspectionSkipped ? { skipped: true } : {}
    if (key !== 'signed' || !i.byApproval) return { key, label, tab, state, ...out, ...passed }
    // A plan sold on the spot has no quote to approve.
    const approval = sold && i.quote !== 'accepted' ? 'Plan active' : state === 'done' ? 'Approved' : state === 'current' && i.quote === 'waiting' ? 'Awaiting approval' : 'Approval'
    return { key, label: approval, tab, state, byApproval: true, ...out, ...(state !== 'done' && i.quote === 'declined' ? { declined: true } : {}) }
  })
}

/** "Schedule ▸"-style next action for the header, by what's open. */
export function nextAction(steps: StageStep[], cancelled: boolean, terms: StageTerms = BASE_TERMS): { label: string; tab: FileTab } | null {
  if (cancelled) return null
  const cur = steps.find((s) => s.state === 'current')
  if (!cur) return null
  const label: Record<string, string> = {
    lead: `Set the ${terms.inspection.toLowerCase()}`,
    inspection: `Do the ${terms.inspection.toLowerCase()}`,
    proposal: `Build the ${terms.proposal.toLowerCase()}`,
    signed: cur.declined ? `Build a new ${terms.proposal.toLowerCase()}` : cur.sent ? `Follow up on ${terms.proposal.toLowerCase()}` : cur.byApproval ? 'Get it approved' : 'Get it signed',
    scheduled: `Schedule the ${terms.install.toLowerCase()}`,
    installed: `Mark ${terms.installed.toLowerCase()}`,
    paid: 'Collect payment',
  }
  return { label: label[cur.key] ?? cur.label, tab: cur.tab }
}

/**
 * ONE answer to "is the visit (inspection / estimate visit) done?", read by the progress stepper and the Sales tab's Deal
 * card so they cannot disagree: an outcome was logged, an appointment on the deal was completed, or the deal is already past it (a quote exists, a contract is signed,
 * a job exists).
 */
export function visitDone(i: { outcome: string | null | undefined; hasProposal: boolean; signed: boolean; hasJob: boolean; appointmentCompleted?: boolean }): boolean {
  return !!i.outcome || !!i.appointmentCompleted || i.hasProposal || i.signed || i.hasJob
}

/** `visitDone` only because the deal moved past it: no outcome, and no live or completed appointment was ever on it. */
export function visitSkipped(i: Parameters<typeof visitDone>[0] & { appointmentBooked?: boolean }): boolean {
  return visitDone(i) && !i.outcome && !i.appointmentCompleted && !i.appointmentBooked
}

/**
 * The Overview's quote line, by status (a signed contract also counts as an accepted quote: signing accepts only the linked
 * quote, so a deal can have a signed contract and other quotes still "open"). "1 · open", "1 · accepted", "3 · 1 accepted, 1 open, 1 declined".
 */
export function proposalCountLabel(count: number, acceptedCount: number, signed: boolean, declinedCount = 0): string {
  if (count <= 0) return '0'
  const accepted = Math.min(count, Math.max(acceptedCount, signed ? 1 : 0))
  const declined = Math.min(count - accepted, declinedCount)
  const open = count - accepted - declined
  if (count === 1) return accepted ? '1 · accepted' : declined ? '1 · declined' : '1 · open'
  const parts = [accepted && `${accepted} accepted`, open && `${open} open`, declined && `${declined} declined`].filter(Boolean)
  return `${count} · ${parts.join(', ')}`
}
