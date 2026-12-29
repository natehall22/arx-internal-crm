/**
 * Where every Needs you row lands (2026-12-23, Nathan: "take you right to the spot that needs work, with it highlighted").
 * THE one table: a row type with no entry here fails lib/__tests__/needs-target.test.ts. Pure, client-safe.
 *
 * - `spot`: the page opens with `?fix=row&row=<row key>&at=<spot>`; the element carrying `data-fix="<spot>"` is ringed
 *   (components/needs-you/FixSpotlight.tsx). The ring clears by the rule that listed the row: the server rebuilds the viewer's
 *   own list (lib/today-needs-server.ts) and the row, or that spot of it, is gone. Nothing here grants access: each page keeps
 *   its own permission check.
 * - `job`: a job page spot, cleared by the job's own rules (lib/needs-fix.ts).
 * - `inline`: fixed on Today itself (Done, Use this plan).
 * - `none`: nothing in the app can be fixed for this row; it is never ringed. `why` is what we tell the owner.
 */
export type RowSpotContext = {
  /** The part of the row key after its type. */
  id: string
  /** The link the queue already gave the row. */
  href: string
  /** The record's own day (visits, shifts): the page opens on it. */
  day?: string
  /** Exact spots, when one row stands for several records (pay plans, held quotes, a crew's visits). */
  spots?: string[]
}
type Spot = { at: string[]; href?: string }
export type RowTarget =
  | { kind: 'spot'; label: string; to: (c: RowSpotContext) => Spot }
  | { kind: 'job' }
  | { kind: 'inline' }
  | { kind: 'none'; why: string }

/** A `data-fix` token: one word, so several can share an element. */
export const fixSpot = (name: string): string => name.replace(/\s+/g, '_')

const one = (label: string, prefix: string, href?: (c: RowSpotContext) => string): RowTarget => ({
  kind: 'spot',
  label,
  to: (c) => ({ at: c.spots?.length ? c.spots : [fixSpot(`${prefix}:${c.id}`)], ...(href ? { href: href(c) } : {}) }),
})
/** A count: every row it counts carries the same token. */
const every = (label: string, token: string, href?: string): RowTarget => ({ kind: 'spot', label, to: (c) => ({ at: c.spots?.length ? c.spots : [token], ...(href ? { href } : {}) }) })

const visits = (c: RowSpotContext) => `/ops/schedule?view=visits${c.day ? `&from=${c.day}` : ''}`
const job: RowTarget = { kind: 'job' }
const inline: RowTarget = { kind: 'inline' }
// Only an outcome form is ringed (lib/data-health.ts `outcomeSpot`): a row that opens a deal or a lead keeps its plain link.
const outcome: RowTarget = { kind: 'spot', label: 'Log the outcome', to: (c) => ({ at: /^\/appointments\/(close-)?feedback\?/.test(c.href) ? [fixSpot(`outcome:${c.id}`)] : [] }) }

export const ROW_TARGETS: Record<string, RowTarget> = {
  // Jobs (lib/needs-fix.ts rules)
  job,
  'jobs-to-schedule': job,
  'unscheduled-jobs': job,
  'overdue-installs': job,
  'orders-to-send': job,
  'awaiting-payment': job,
  'crew-not-done': job,
  lots: one('Schedule these lots', 'lots'),
  // Visits: the week with that visit open
  'skipped-visits': one('This visit was skipped', 'visit', visits),
  'carried-over-visits': one('Finish or move this visit', 'visit', visits),
  'unassigned-visits': one('Needs a crew', 'visit', visits),
  'todays-visits': one('This crew’s visits', 'crew-visits', visits),
  'today-appointments': { kind: 'none', why: 'it is the day’s schedule, not work to fix' },
  'crews-this-week': { kind: 'none', why: 'it is a schedule, not work to fix' },
  'checkups-due': one('Checkup due', 'checkup'),
  'texts-waiting': one('Answer this text', 'text'),
  'door-collections': one('Confirm this money', 'door'),
  'open-shifts': one('Needs a finish time', 'shift', (c) => `/admin/time${c.day ? `?day=${c.day}` : ''}`),
  plan: one('Needs a pay plan', 'user'),
  'ended-plans': one('Pay plan ended', 'user'),
  'customer-messages-blocked': one('Fill this in', 'company'),
  'quickbooks-reconnect': every('Reconnect QuickBooks', 'quickbooks'),
  'quickbooks-stuck': one('Retry or skip this', 'qb'),
  'sisu-review': one('Review this', 'sisu'),
  'ai-changes': one('Approve or decline', 'ai', (c) => `/ai-changes/${c.id}`),
  'contracts-to-finish': one('Finish this sale', 'contract'),
  'unsigned-proposals': one('Waiting for a signature', 'quote'),
  'leads-waiting': one('Log the call', 'lead'),
  'no-outcome': outcome,
  'outcomes-to-log': outcome,
  appointment: outcome,
  'insurance-claims': one('The claim’s next step', 'claim'), // roofing-ok: insurance-gated, only companies with the switch have this queue
  'unpaid-invoices': one('This invoice is overdue', 'invoice'),
  waiting: one('Waiting for your reply', 'message'),
  signature: one('Not signed yet', 'signing'),
  'count:pay-approvals': every('Waiting for approval', 'count:pay-approvals'),
  'count:quote-approvals': every('Approval on hold', 'count:quote-approvals'),
  'count:ai-drafts': every('Approve or decline', 'count:ai-drafts'),
  'count:service-due': every('Needs you', 'count:service-due'),
  'count:rig-check': every('Rig not checked', 'count:rig-check'),
  'count:low-stock': every('Low on stock', 'count:low-stock'),
  'count:overdue-invoices': every('Overdue', 'count:overdue-invoices'),
  // Reminders are finished where they are.
  'my-reminders': inline,
  'all-reminders': inline,
  failed: { kind: 'none', why: 'a list that could not load' },
  'draws-waiting': { kind: 'none', why: 'the link opens the job at its funding plan, where the line has its own next step' },
  'bills-due': { kind: 'none', why: 'the link opens the job at its bills, where the bill has its own next step' },
  'count:margin-under-target': { kind: 'none', why: 'a job’s margin is a result, and the report does not mark which jobs are under' },
  'storm-hits': { kind: 'none', why: 'a call list that drops off by age, whatever is done' },
  'payment-reversals': { kind: 'none', why: 'the fix is a payroll line and nothing marks the reversal reviewed' },
  'commission-changes-waiting': { kind: 'none', why: 'the system writes these itself' },
}

/** `count:pay-approvals` is its own type; every other key is `<type>` or `<type>:<id>`. */
export function rowType(key: string): string {
  if (key.startsWith('count:')) return key
  const i = key.indexOf(':')
  return i < 0 ? key : key.slice(0, i)
}

export const rowTarget = (key: string): RowTarget | undefined => ROW_TARGETS[rowType(key)]

export const rowSpotLabel = (key: string): string => {
  const t = rowTarget(key)
  return t?.kind === 'spot' ? t.label : 'Needs work'
}

/** The link that lands on the row's spot. A row with nothing to ring keeps its own link. */
export function aimRow(key: string, href: string, extra: { day?: string; spots?: string[] } = {}): string {
  const t = rowTarget(key)
  if (t?.kind !== 'spot') return href
  const type = rowType(key)
  const id = key.slice(type.length + 1)
  const { at, href: page } = t.to({ id, href, ...extra })
  const [base, hash] = (page ?? href).split('#')
  if (!base || at.length === 0) return href
  return `${base}${base.includes('?') ? '&' : '?'}fix=row&row=${encodeURIComponent(key)}&at=${encodeURIComponent(at.join(' '))}${hash ? `#${hash}` : ''}`
}

/** The spots named in an aimed link. */
export function spotsOfHref(href: string): string[] {
  const q = href.split('#')[0].split('?')[1]
  return q ? (new URLSearchParams(q).get('at') ?? '').split(' ').filter(Boolean) : []
}
