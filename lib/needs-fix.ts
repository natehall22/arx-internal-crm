/**
 * "Fix it" links (2026-12-23, Nathan): a Needs you item opens the record with `?fix=<issue-key>`, the spot that needs work is
 * highlighted, and the highlight clears when the SAME rule that listed it passes (lib/needs-fix-server.ts). Pure, client-safe.
 * The key in the URL only says where to scroll and what to say; the server decides what is actually open and who may see it.
 *
 * Each target element carries `data-fix="<key> <key>"`; components/needs-you/FixSpotlight.tsx does the highlighting.
 */
export type FixNeeds = 'edit' | 'billing' | 'view'
type Issue = {
  /** Finishes "Melony – …". No amounts: ops sees these too. */
  problem: string
  /** The highlight's label. */
  label: string
  /** The one button. */
  action: string
  /** What the viewer needs to be able to do about it. */
  needs: FixNeeds
}

export const FIX_ISSUES = {
  // Today's job queues (lib/job-queue-rules.ts)
  no_install_date: { problem: 'needs a date', label: 'Needs a date', action: 'Set date', needs: 'edit' },
  install_past_due: { problem: 'install day passed, not started', label: 'Start it or move the date', action: 'Move date', needs: 'edit' },
  materials_to_order: { problem: 'materials not ordered', label: 'Order the materials', action: 'Order', needs: 'edit' },
  awaiting_payment: { problem: 'finished, waiting on payment', label: 'Collect the payment', action: 'Collect', needs: 'billing' },
  invoice_overdue: { problem: 'invoice is overdue', label: 'This invoice is overdue', action: 'Collect', needs: 'billing' },
  crew_not_done: { problem: 'crew not marked done', label: 'Mark it done or move it', action: 'Update crew', needs: 'edit' },
  // Job profit's "unreviewed" (not a Needs you row): cost lines nobody has approved.
  unreviewed_costs: { problem: 'cost not approved', label: 'Needs approval', action: 'Approve', needs: 'view' },
  // Data health (lib/data-health.ts codes)
  materials_not_ordered: { problem: 'crew soon, materials not ordered', label: 'Order the materials', action: 'Order', needs: 'edit' },
  permit_pending: { problem: 'permit not approved', label: 'Needs permit approval', action: 'Update permit', needs: 'edit' },
  permit_reinspect: { problem: 'permit inspection failed', label: 'Set a re-inspection date', action: 'Set re-inspection date', needs: 'edit' },
  permit_result: { problem: 'permit inspection has no result', label: 'Add the permit inspection result', action: 'Add the result', needs: 'edit' },
  permit_expiring: { problem: 'permit expiring or expired', label: 'Check this permit’s end date', action: 'Open permit', needs: 'edit' },
  crew_past_due: { problem: 'crew not marked done', label: 'Mark the crew done or move it', action: 'Update crew', needs: 'edit' },
  trade_done_no_photos: { problem: 'finished crew is missing photos', label: 'Needs final photos', action: 'Add photos', needs: 'edit' },
  crews_done_job_open: { problem: 'crews done, job still open', label: 'Mark the job complete', action: 'Complete job', needs: 'edit' },
  completed_no_costs: { problem: 'done, no costs entered', label: 'Needs its costs', action: 'Add costs', needs: 'edit' },
  collected_but_short: { problem: 'marked collected but still short', label: 'Record the missing payment', action: 'Record payment', needs: 'billing' },
  paid_not_marked_collected: { problem: 'paid, not marked collected', label: 'Mark it collected', action: 'Mark collected', needs: 'billing' },
  no_closer: { problem: 'no closer is credited', label: 'Needs a closer', action: 'Fix credit', needs: 'view' }, // roofing-ok: the words of data health's own sale-credit rows
  no_setter: { problem: 'no setter is credited', label: 'Needs a setter or self-generated', action: 'Fix credit', needs: 'view' }, // roofing-ok: the words of data health's own sale-credit rows
  self_gen_setter_conflict: { problem: 'own lead and a setter, pick one', label: 'Fix the sale credit', action: 'Fix credit', needs: 'view' }, // roofing-ok: the words of data health's own sale-credit rows
  no_signed_contract: { problem: 'no signed agreement is linked', label: 'No signed agreement linked', action: 'Open', needs: 'view' },
  missing_commission_base: { problem: 'commission amount is blank', label: 'Commission amount is blank', action: 'Review', needs: 'view' },
  commission_base_mismatch: { problem: 'commission amount does not match the agreement', label: 'Commission amount does not match', action: 'Review', needs: 'view' },
  sale_amount_mismatch: { problem: 'sale amount does not match the agreement', label: 'Sale amount does not match', action: 'Review', needs: 'view' },
  no_deal_linked: { problem: 'not linked to a sale', label: 'No sale linked', action: 'Open', needs: 'view' },
} as const satisfies Record<string, Issue>

export type FixKey = keyof typeof FIX_ISSUES

export function isFixKey(v: unknown): v is FixKey {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(FIX_ISSUES, v)
}

export type FixCaps = { edit: boolean; billing: boolean }
export const canFix = (key: FixKey, caps: FixCaps): boolean => {
  const needs: FixNeeds = FIX_ISSUES[key].needs
  return needs === 'view' || caps[needs]
}

/** THE link to the spot that needs work. */
export const jobFixHref = (jobId: string, key: FixKey): string => `/ops/jobs/${jobId}?fix=${key}`

export type JobFixState = {
  /** Still wrong on this job, for this viewer. */
  open: FixKey[]
  /** Every key this viewer was checked for (a key outside this list is never called "done"). */
  checked: FixKey[]
  /** The exact records still wrong under a key (`data-fix-item`): crew lines, invoices. */
  items?: Partial<Record<FixKey, string[]>>
}

/** What to say on arrival for the key in the URL. */
export function fixOutcome(requested: string | null | undefined, state: JobFixState): 'open' | 'done' | 'none' {
  if (!isFixKey(requested) || !state.checked.includes(requested)) return 'none'
  return state.open.includes(requested) ? 'open' : 'done'
}

/** The "Fix it" part of an address, to carry through a redirect: a job spot (`?fix=<issue>`) or a Needs you row (`?fix=row`). Else ''. */
export function fixQuery(search: Record<string, string | string[] | undefined> | undefined): string {
  const { fix, row, at } = search ?? {}
  if (isFixKey(fix)) return `?fix=${fix}`
  return fix === 'row' && typeof row === 'string' && typeof at === 'string' ? `?${new URLSearchParams({ fix, row, at })}` : ''
}
