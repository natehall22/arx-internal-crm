/**
 * One label + one color for every status in the app. `statusMeta(domain, value)` never throws: an unknown or
 * legacy value renders as itself in neutral (never mislabelled). Job statuses delegate to lib/job-status.ts so
 * that module stays the single owner of the job lifecycle.
 */
import { alertClass, HUE_CLASS, statusClass, type Hue, type StatusKey } from '@/lib/color-code'
import { JOB_STATUS_CONFIG, JOB_STATUS_KEY, jobStatusConfig, type JobStatus } from '@/lib/job-status'

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'accent'

export type StatusDomain =
  | 'job'
  | 'lead'
  | 'opportunity'
  | 'proposal'
  | 'appointment'
  | 'work_order'
  | 'payroll_period'
  | 'supplier_order'
  | 'invoice'
  | 'signing'
  | 'prize_request'
  | 'contract'
  | 'referral'
  | 'permit'
  | 'permit_inspection'
  | 'payment'

/** `status` = a lifecycle color (lib/color-code.ts STATUSES); without it the pill wears its alert `tone`. */
type Entry = { label: string; tone: StatusTone; status?: StatusKey; /** A palette color of its own, when neither a lifecycle nor an alert level says it. */ hue?: Hue }

const REGISTRY: Record<Exclude<StatusDomain, 'job'>, Record<string, Entry>> = {
  lead: {
    new: { label: 'New', tone: 'info', status: 'lead' },
    contacted: { label: 'Contacted', tone: 'info', status: 'lead' },
    appointment: { label: 'Appointment set', tone: 'accent', status: 'scheduled' },
    inspection: { label: 'Inspection', tone: 'accent', status: 'scheduled' },
    lost: { label: 'Lost', tone: 'neutral', status: 'cancelled' },
  },
  opportunity: {
    open: { label: 'Open', tone: 'info', status: 'lead' },
    in_progress: { label: 'In progress', tone: 'accent', status: 'in_progress' },
    negotiation: { label: 'Negotiation', tone: 'accent' },
    won: { label: 'Won', tone: 'success', status: 'sold' },
    lost: { label: 'Lost', tone: 'neutral', status: 'cancelled' },
  },
  proposal: {
    draft: { label: 'Draft', tone: 'neutral' },
    sent: { label: 'Sent', tone: 'info', status: 'quote_sent' },
    viewed: { label: 'Viewed', tone: 'info', status: 'quote_sent' },
    accepted: { label: 'Accepted', tone: 'success', status: 'sold' },
    declined: { label: 'Declined', tone: 'danger', status: 'cancelled' },
  },
  appointment: {
    scheduled: { label: 'Scheduled', tone: 'info', status: 'scheduled' },
    confirmed: { label: 'Confirmed', tone: 'info', status: 'scheduled' },
    completed: { label: 'Completed', tone: 'success', status: 'done' },
    no_show: { label: 'No show', tone: 'danger', status: 'attention' },
    cancelled: { label: 'Cancelled', tone: 'neutral', status: 'cancelled' },
  },
  work_order: {
    pending: { label: 'Pending', tone: 'warning' },
    assigned: { label: 'Assigned', tone: 'info' },
    scheduled: { label: 'Scheduled', tone: 'info', status: 'scheduled' },
    in_progress: { label: 'In progress', tone: 'accent', status: 'in_progress' },
    completed: { label: 'Completed', tone: 'success', status: 'done' },
    cancelled: { label: 'Cancelled', tone: 'neutral', status: 'cancelled' },
    on_hold: { label: 'On hold', tone: 'warning', status: 'on_hold' },
  },
  payroll_period: {
    open: { label: 'Open', tone: 'info' },
    locked: { label: 'Locked', tone: 'warning' },
    paid: { label: 'Paid', tone: 'success', status: 'paid' },
  },
  supplier_order: {
    draft: { label: 'Draft', tone: 'neutral' },
    pending_approval: { label: 'Needs approval', tone: 'warning', status: 'attention' },
    approved: { label: 'Approved', tone: 'info' },
    submitted: { label: 'Sent', tone: 'info' },
    confirmed: { label: 'Confirmed', tone: 'success' },
    failed: { label: 'Failed', tone: 'danger' },
    cancelled: { label: 'Cancelled', tone: 'neutral', status: 'cancelled' },
  },
  invoice: {
    draft: { label: 'Draft', tone: 'neutral' },
    sent: { label: 'Sent', tone: 'info' },
    partially_paid: { label: 'Partially paid', tone: 'warning' },
    paid: { label: 'Paid', tone: 'success', status: 'paid' },
    void: { label: 'Void', tone: 'neutral', status: 'cancelled' },
  },
  signing: {
    pending: { label: 'Waiting', tone: 'warning' },
    sent: { label: 'Sent', tone: 'warning' },
    viewed: { label: 'Opened', tone: 'info' },
    completed: { label: 'Signed', tone: 'success', status: 'done' },
    signed: { label: 'Signed', tone: 'success', status: 'done' },
    declined: { label: 'Declined', tone: 'danger' },
    voided: { label: 'Voided', tone: 'neutral', status: 'cancelled' },
    expired: { label: 'Expired', tone: 'neutral' },
  },
  contract: {
    completed: { label: 'Signed', tone: 'success', status: 'done' },
    pending_customer: { label: 'Awaiting Customer', tone: 'warning' },
    voided: { label: 'Voided', tone: 'neutral', status: 'cancelled' },
  },
  referral: {
    qualified: { label: 'Qualified', tone: 'info' },
    installed: { label: 'Installed', tone: 'success', status: 'done' },
    paid: { label: 'Paid', tone: 'success', status: 'paid' },
    pending: { label: 'Pending', tone: 'warning' },
  },
  // How a job is paid. Ops reads it at a glance: insurance stays red and cash green.
  payment: {
    insurance: { label: 'Insurance', tone: 'danger' }, // roofing-ok: the job's own stored payment method, shown only when it is set
    cash: { label: 'Cash', tone: 'success' },
    finance: { label: 'Financed', tone: 'warning', hue: 'clay' }, // the orange ops chose
    unknown: { label: 'Payment method not set', tone: 'neutral' },
  },
  permit: {
    approved: { label: 'Approved', tone: 'success' },
    pending: { label: 'Pending', tone: 'warning' },
    denied: { label: 'Denied', tone: 'danger' },
  },
  /** The permit office's inspection under a permit (lib/job-permits.ts), never a sales visit. */
  permit_inspection: {
    scheduled: { label: 'Scheduled', tone: 'info', status: 'scheduled' },
    passed: { label: 'Passed', tone: 'success' },
    failed: { label: 'Failed', tone: 'danger' },
  },
  prize_request: {
    requested: { label: 'Waiting', tone: 'warning' },
    approved: { label: 'Approved', tone: 'info' },
    handed_out: { label: 'Delivered', tone: 'success', status: 'done' },
    declined: { label: 'Declined', tone: 'danger' },
    cancelled: { label: 'Cancelled', tone: 'neutral', status: 'cancelled' },
  },
}

const JOB_TONE: Record<JobStatus, StatusTone> = {
  sold: 'info',
  materials: 'warning',
  scheduled: 'accent',
  in_progress: 'accent',
  complete: 'success',
  collected: 'neutral',
  on_hold: 'warning',
  cancelled: 'danger',
}

const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

export function statusMeta(domain: StatusDomain, value: string | null | undefined): Entry {
  if (!value) return { label: 'Unknown', tone: 'neutral' }
  if (domain === 'job') {
    const known = value in JOB_STATUS_CONFIG
    return known
      ? { label: jobStatusConfig(value).label, tone: JOB_TONE[value as JobStatus], status: JOB_STATUS_KEY[value as JobStatus] }
      : { label: jobStatusConfig(value).label, tone: 'neutral' }
  }
  return REGISTRY[domain][value] ?? { label: titleCase(value), tone: 'neutral' }
}

/** Alert levels; the colors come from lib/color-code.ts. */
export const TONE_CLASS: Record<StatusTone, string> = {
  neutral: HUE_CLASS.gray.pill,
  info: alertClass('info').pill,
  success: alertClass('success').pill,
  warning: alertClass('warning').pill,
  danger: alertClass('problem').pill,
  accent: HUE_CLASS.gold.pill,
}

/** The pill classes for any stored status value: its lifecycle color, else its alert level. */
export function statusPillClass(domain: StatusDomain, value: string | null | undefined): string {
  const { status, tone, hue } = statusMeta(domain, value)
  if (hue) return HUE_CLASS[hue].pill
  return status ? statusClass(status).pill : TONE_CLASS[tone]
}
