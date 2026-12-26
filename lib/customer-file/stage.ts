import type { FileTab } from '@/lib/customer-file/access'
import { BASE_TERMS, type Terms } from '@/lib/industry-profiles'

/** The company's words for the steps (lib/org-profile.ts terms; default = today's words). */
export type StageTerms = Pick<Terms, 'inspection' | 'proposal' | 'install' | 'installed'>

/** The progress stepper in the file header (7 steps: payroll is not a step anyone works; "sent to payroll" shows in the Money section). Clicking a step jumps to the tab that owns it. */
export type StageInput = {
  inspectionSet: boolean
  hasProposal: boolean
  signed: boolean
  /** The sale step is an online quote approval, not a signature: the step reads "Approval", "Awaiting approval" or "Approved". Absent = "Signed", as always. */
  byApproval?: boolean
  /** The customer has been given a quote (lib/contracts/live-quotes.ts `hasGivenQuote`): only then is an approval being waited on. */
  quoteGiven?: boolean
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
}

export function buildStages(i: StageInput, terms: StageTerms = BASE_TERMS): StageStep[] {
  const j = i.job
  const sold = !!i.recurring && !j // only ever won + no job + active plan
  const done = [
    true,
    i.inspectionSet || sold,
    i.hasProposal || sold,
    i.signed || sold,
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
    const approval = state === 'done' ? 'Approved' : state === 'current' && i.quoteGiven ? 'Awaiting approval' : 'Approval'
    return key === 'signed' && i.byApproval ? { key, label: approval, tab, state, byApproval: true } : { key, label, tab, state }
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
    signed: cur.byApproval ? 'Get it approved' : 'Get it signed',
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
