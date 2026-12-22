/**
 * Who can read and write which job-thread message. Pure and client-safe.
 *
 * Mirrors the SQL function `message_visible_to` (migration 202610270010), which backs
 * browser-client reads (RLS) and search. The app reads through the service client, so
 * THIS file is the rule the server actually applies — `lib/threads/get-thread.ts` and
 * `post-message.ts` are the only readers/writers and both go through it.
 *
 * Audiences: team (everyone on the deal), sales (selling talk; ops reads it), production
 * (how to build it — never setters/inside sales), crew (leaves the building on the crew
 * link; only ops/owners write it), customer (said TO the customer: shown in their portal and emailed to them; read like
 * team by staff, written only by non-field roles). `restricted_pricing` hides a message from anyone
 * barred from sales docs (setters, canvassers, inside sales), whatever its audience.
 * `audience = null` is a legacy row: unchanged behaviour (anyone in the org).
 * private (owner decision 2026-11-23): written only by owners; read ONLY by owners, the people the owner listed on the message
 * (`visible_user_ids`) and the writer — whatever their role or job-board permission. A listed field role reads it (the owner's
 * explicit pick wins over the field-role deny). It ignores the deal-ownership and pricing rules, never reaches the customer or a
 * crew link, and is never moved onto or off another audience after the fact.
 */

import type { CategoryScope } from '@/lib/category-scope'

export const AUDIENCES = ['team', 'sales', 'production', 'crew', 'customer', 'private'] as const
export type Audience = (typeof AUDIENCES)[number]

export type Priority = 'fyi' | 'needs_reply' | 'urgent'

export type ThreadViewer = {
  userId: string
  orgId: string
  /** admin/owner role or super admin: reads and writes everything. */
  ownerLike: boolean
  /** Can open the job board (can_view_job_board / jobs:view). */
  jobBoard: boolean
  /** jobs:edit — ops who may write Production + Crew. */
  jobEdit: boolean
  /** jobs:financials:view — may open the Money tab. */
  jobFinancials: boolean
  /** manager / sales manager / regional manager / operations role. */
  managerLike: boolean
  /** rep / sales_rep / closer. */
  closerLike: boolean
  /** setter, canvasser, inside sales, call center: own deals only, no production, no pricing. */
  setterLike: boolean
  /** isBarredFromSalesDocAccess — no pricing-flagged messages. */
  pricingBarred: boolean
  /** Inside-sales / call-center worker: works the whole queue, never production or pricing. */
  insideSales?: boolean
  /**
   * THE field-role classification (`isFieldRoleLike`: setter, canvasser, inside sales, call center, field tech, by role slug or
   * custom-role name; no owner carve-out, same as SQL). Set by `resolveThreadViewer`; gates that must deny field roles first read it.
   */
  fieldRoleLike?: boolean
  /** Work categories this person may see (lib/category-scope.ts). Absent / not limited = everything. */
  categoryScope?: CategoryScope
}

/** A role the thread rules positively know. Anyone else (sub, custom-only roles) reads nothing: fail closed. */
export function isRecognizedViewer(v: ThreadViewer): boolean {
  return v.ownerLike || v.jobBoard || v.managerLike || v.closerLike || v.setterLike || v.insideSales === true
}

export type DealRef = {
  owner_user_id: string | null
  setter_user_id: string | null
  /** Appointment closer(s) on the deal: the person who runs the inspection may differ from opportunities.owner_user_id. */
  closer_user_ids?: string[]
  /** Appointment canvasser(s) / other people who set the deal. */
  extra_user_ids?: string[]
} | null

export type MessageGate = {
  audience: Audience | null
  restricted_pricing?: boolean | null
  /** Private messages only: the people (besides owners and the writer) who may read it. */
  visible_user_ids?: string[] | null
  /** The writer (activities.user_id): a private message is always readable by them. */
  user_id?: string | null
}

/** Private messages: owners, the listed people and the writer. Nobody else, whatever their role. */
export function canReadPrivate(v: ThreadViewer, m: MessageGate): boolean {
  return v.ownerLike || (!!m.user_id && m.user_id === v.userId) || (m.visible_user_ids ?? []).includes(v.userId)
}

/**
 * Closers (rep / sales_rep / closer; never an owner or super admin) see only their OWN records: deals they are on, jobs they sold, the
 * customers of those. A job-board grant (jobs:view) does not widen that (owner decision 2026-12-22, Nathan). Same role set as
 * `isCloserScoped` (lib/deal-scope.ts), which answers it for a raw profile; lib/closer-scope.ts holds the record rule.
 */
export function isOwnRecordsOnly(v: Pick<ThreadViewer, 'closerLike' | 'ownerLike'>): boolean {
  return v.closerLike && !v.ownerLike
}

/** Sees every deal / customer / job of the company (owners, the job board, managers), unless own-records-only. */
export function seesCompanyRecords(v: Pick<ThreadViewer, 'closerLike' | 'ownerLike' | 'jobBoard' | 'managerLike'>): boolean {
  if (v.ownerLike) return true
  return !isOwnRecordsOnly(v) && (v.jobBoard || v.managerLike)
}

/**
 * The job board company-wide (owners, ops): photo / document sharing, job reminders and the like on ANY job. A closer's jobs:view
 * grant never counts here (they see only jobs they sold).
 */
export function seesCompanyJobBoard(v: Pick<ThreadViewer, 'closerLike' | 'ownerLike' | 'jobBoard'>): boolean {
  return v.ownerLike || (v.jobBoard && !isOwnRecordsOnly(v))
}

/**
 * The job board on a record the caller has ALREADY proven is the viewer's to open (their own deal's job, a job past `jobHiddenFrom`):
 * there a closer's jobs:view grant counts. Never use it on a job that was not checked first.
 */
export function jobBoardOnCheckedRecord(v: Pick<ThreadViewer, 'ownerLike' | 'jobBoard'>): boolean {
  return v.ownerLike || v.jobBoard
}

export function ownsDeal(v: Pick<ThreadViewer, 'userId'>, deal: DealRef): boolean {
  return (
    !!deal &&
    (deal.owner_user_id === v.userId ||
      deal.setter_user_id === v.userId ||
      (deal.closer_user_ids ?? []).includes(v.userId) ||
      (deal.extra_user_ids ?? []).includes(v.userId))
  )
}

function ownsDealAsCloser(v: ThreadViewer, deal: DealRef): boolean {
  return v.closerLike && !!deal && (deal.owner_user_id === v.userId || (deal.closer_user_ids ?? []).includes(v.userId))
}

/**
 * Field roles — setters, canvassers, inside sales / call center — NEVER see Production/Crew, the Job tab, pricing or financials,
 * whatever job-board permission a custom role or a per-user grant gave them. This deny is checked BEFORE every positive grant
 * (the resolver also strips every jobs: and ops: permission from theirs; this is the second lock, and the SQL `message_visible_to`
 * mirrors it).
 */
export function isFieldRole(v: ThreadViewer): boolean {
  return !v.ownerLike && (v.setterLike || v.insideSales === true || v.pricingBarred)
}

/** True when the viewer may see the Production/Crew sides of this deal. */
export function canSeeProduction(v: ThreadViewer, deal: DealRef): boolean {
  if (isFieldRole(v)) return false
  if (v.ownerLike) return true
  return seesCompanyRecords(v) || ownsDealAsCloser(v, deal)
}

export function canReadMessage(v: ThreadViewer, deal: DealRef, m: MessageGate): boolean {
  if (m.audience === null) return true // legacy
  if (v.ownerLike) return true
  if (m.audience === 'private') return canReadPrivate(v, m) // before the role checks: a listed field role / custom role reads it
  if (!isRecognizedViewer(v)) return false
  if (m.restricted_pricing && v.pricingBarred) return false
  if (m.audience === 'production' || m.audience === 'crew') return canSeeProduction(v, deal)
  // team | sales | customer
  // Setters/canvassers and closers read team/sales talk on their own deals only.
  if (v.setterLike || v.closerLike) return deal === null ? true : ownsDeal(v, deal)
  return true
}

/** A row on a known deal is checked against that deal; a row with no deal ('none') is only for people not scoped to their own deals. */
export function canReadRowOnDeal(v: ThreadViewer, ref: DealRef | 'none', m: MessageGate): boolean {
  if (m.audience === 'private') return canReadPrivate(v, m) // not scoped to a deal
  if (ref === 'none') return !(v.setterLike || v.closerLike) && canReadMessage(v, null, m)
  return canReadMessage(v, ref, m)
}

/** Audiences the viewer may WRITE on this deal, in composer order. Crew is never a default. */
/** `customerChannel` = the company has the customer portal or automatic customer emails on: only then is "To customer" offered. */
export function writableAudiences(v: ThreadViewer, deal: DealRef, customerChannel = false): Audience[] {
  const out: Audience[] = []
  if (!v.ownerLike && !isRecognizedViewer(v)) return out
  if ((v.setterLike || v.closerLike) && deal && !ownsDeal(v, deal)) return out
  out.push('team')
  out.push('sales')
  if (canSeeProduction(v, deal) && (v.ownerLike || v.jobEdit || v.jobBoard || ownsDealAsCloser(v, deal))) out.push('production')
  if (!isFieldRole(v) && (v.ownerLike || v.jobEdit)) out.push('crew')
  // "To customer": an email the customer also sees in their portal. Field roles (setters, canvassers, inside sales) do not write it.
  if (customerChannel && !isFieldRole(v)) out.push('customer')
  // Private: owners only (the owner picks who else may read it).
  if (v.ownerLike) out.push('private')
  return out
}

export type Surface = 'sales' | 'job' | 'overview' | 'other'

/**
 * A message the customer wrote (portal or text, `via`) or one already said TO the customer: replying to it is a conversation with them.
 * Only while it is still audience team (where a customer's own message lands) or customer: a message re-filed to sales / production / crew
 * is internal again and keeps the normal inherit + lock rule.
 */
export function isCustomerThreadMessage(m: { audience?: Audience | null; via?: 'sms' | 'portal' | null } | null | undefined): boolean {
  if (!m) return false
  if (m.audience === 'customer') return true
  return (m.via === 'portal' || m.via === 'sms') && (!m.audience || m.audience === 'team')
}

/**
 * The audience a reply to `parent` starts as, or null when the parent does not decide it (the normal rules apply).
 * A reply to a customer's message or to a "To customer" message starts as 'customer' — but only when the person may write it
 * (`writable` has it: company switch on, not a field role) and there is a customer to send to. Otherwise it stays internal.
 */
export function customerReplyStart(parent: { audience?: Audience | null; via?: 'sms' | 'portal' | null } | null | undefined, writable: readonly Audience[], hasCustomer = true): Audience | null {
  if (!isCustomerThreadMessage(parent)) return null
  return hasCustomer && writable.includes('customer') ? 'customer' : 'team'
}

/** When a reply ends or a message to the customer is sent, the composer goes back to its starting audience — however "To customer" was chosen. Other audiences are left alone. */
export function audienceAfterCustomerSend(current: Audience, start: Audience, writable: readonly Audience[]): Audience {
  if (current !== 'customer') return current
  return writable.includes(start) && start !== 'customer' ? start : 'team'
}

/** The composer only auto-starts "To customer" for a reply when it is untouched and empty: a typed draft or a picked audience is never flipped. */
export function composerReplyStart(parent: Parameters<typeof customerReplyStart>[0], writable: readonly Audience[], hasCustomer: boolean, untouchedAndEmpty: boolean): 'customer' | null {
  return untouchedAndEmpty && customerReplyStart(parent, writable, hasCustomer) === 'customer' ? 'customer' : null
}

/**
 * What the composer tells the person about a "To customer" message, from what really happens: shown in the portal (portal on), emailed
 * (customer emails on AND an automatic email type on, the same rule as `sendCustomerReply`), or neither (texting-only company: saved on
 * the thread, goes out only if Text is picked).
 */
export function customerNotice(o: { portal: boolean; email: boolean }): string {
  if (o.portal && o.email) return "To customer — they'll see this in their portal and get an email. Nothing internal, please."
  if (o.portal) return "To customer — they'll see this in their portal. No email goes out. Nothing internal, please."
  if (o.email) return 'To customer — they get this by email. Nothing internal, please.'
  return 'To customer — saved on the thread; nothing is emailed. Pick Text to send it by text. Nothing internal, please.'
}

/** The composer's "Replying to…" line when the reply target is a conversation with the customer. */
export function customerReplyLine(toCustomer: boolean, o: { portal: boolean; email: boolean; byText?: boolean }): string {
  if (!toCustomer) return "Internal reply — the customer won't see this"
  if (o.byText) return "Replying to the customer — they'll get this by text"
  if (o.portal) return "Replying to the customer — they'll see this in their portal"
  if (o.email) return "Replying to the customer — they'll get this by email"
  return 'Replying to the customer — saved on the thread; pick Text to send it'
}

export const INTERNAL_NOTICE = "Internal note — the customer won't see this"

/** First match wins (notes-messaging spec §7.2). Crew is never chosen automatically. */
export function defaultAudience(
  v: ThreadViewer,
  input: { surface: Surface; replyTo?: { audience: Audience | null; via?: 'sms' | 'portal' | null } | null; dealSold?: boolean; lastUsed?: Audience | null; customerChannel?: boolean; hasCustomer?: boolean },
  deal: DealRef
): Audience {
  const allowed = writableAudiences(v, deal, input.customerChannel ?? false)
  const pick = (a: Audience): Audience => (allowed.includes(a) ? a : 'team')
  // A reply to the customer's own message (or to one sent to them) starts as "To customer" when this person may write it.
  const toCustomer = customerReplyStart(input.replyTo, allowed, input.hasCustomer ?? true)
  if (toCustomer) return toCustomer
  // Any other reply inherits the thread's audience.
  if (input.replyTo?.audience && input.replyTo.audience !== 'customer' && allowed.includes(input.replyTo.audience)) return input.replyTo.audience
  if (v.setterLike) return 'team'
  if (input.surface === 'job') return pick('production')
  if (input.surface === 'sales') return v.closerLike && !input.dealSold ? pick('sales') : 'team'
  if (input.lastUsed && allowed.includes(input.lastUsed) && input.lastUsed !== 'crew' && input.lastUsed !== 'private') return input.lastUsed
  if (v.ownerLike || v.jobEdit) return 'team'
  return 'team'
}

const PRICING_PATTERNS: RegExp[] = [
  /\$\s?\d[\d,]*(\.\d+)?/,
  /\b\d[\d,]*(\.\d+)?\s?(k|grand|bucks)\b/i,
  /\b(price|pricing|priced|quotes?|quoted|bid)\b/i,
  /\b(discount|discounted)\b|\d+\s?%\s?off|off the (price|total)\b/i,
  /\b(commission|override|payout|margin|profit)\b/i,
  /\b(financ(e|ing|ed)|dealer fee|deposit)\b/i,
  /\bper square\b|\bsq\s?@/i,
]

/** Client + server check; the composer shows "Looks like pricing" and sets the flag by default. */
export function looksLikePricing(text: string): boolean {
  return PRICING_PATTERNS.some((re) => re.test(text))
}

/** Edit own any time; delete own within 15 min; owners hide anything (audited, never hard-deleted). */
export const DELETE_WINDOW_MS = 15 * 60 * 1000
export function canDeleteMessage(
  v: ThreadViewer,
  m: { user_id: string | null; created_at: string },
  now = Date.now()
): boolean {
  if (v.ownerLike) return true
  return m.user_id === v.userId && now - new Date(m.created_at).getTime() <= DELETE_WINDOW_MS
}

export function canPin(v: ThreadViewer, m: { user_id: string | null }): boolean {
  return v.ownerLike || v.jobEdit || v.managerLike || (v.closerLike && m.user_id === v.userId)
}

/** Re-classify someone else's message: owners any; ops to Production/Team (Crew needs jobEdit); sales managers Sales<->Team. */
export function canReclassify(v: ThreadViewer, to: Audience, from?: Audience | null): boolean {
  // Nothing is moved onto or off the customer audience after the fact: it is what the customer was (or was not) sent.
  if (to === 'customer' || from === 'customer') return false
  // Private has its own people list and is never widened (or narrowed) after the fact: write a new note instead.
  if (to === 'private' || from === 'private') return false
  if (v.ownerLike) return true
  if (to === 'crew' || to === 'production') return v.jobEdit
  if (to === 'team') return v.jobEdit || v.managerLike
  return v.managerLike
}

/** People who could read a message — the @mention picker and notification fan-out only offer these. */
export function viewerCanBeMentioned(candidate: ThreadViewer, deal: DealRef, m: MessageGate): boolean {
  return canReadMessage(candidate, deal, m)
}
