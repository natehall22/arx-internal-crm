/**
 * Automatic customer messages — the rules (pure, client-safe). What each message is, when it is due, its key (one row per
 * key in `customer_messages` = it can never go out twice) and its words. The ONE sender and every database read live in
 * lib/customer-messages-db.ts; the channel (email today, SMS later) in lib/customer-message-channels.ts.
 *
 * Settings: `orgs.settings.customerMessages` (flat keys, owners only, Settings → Customer messages, mergeOrgSettings path
 * ['customerMessages']). Nothing stored = every message OFF. The whole module is also behind the `customerMessages`
 * feature switch (default OFF; lawn & landscape profile ON) — the original company is unchanged unless both are turned on.
 *
 * Every message is rendered for every channel at once (`email` + `sms` text), so SMS plugs in without new wording code.
 */
import { renderCustomerEmail, type EmailCompany } from '@/lib/customer-email-layout'
import { formatCents } from '@/lib/format'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'
import { hourInZone } from '@/lib/timezone'
import { visitWindowLabel, visitWindowPhrase, type VisitTime } from '@/lib/visit-window'

export const CUSTOMER_MESSAGES_SETTINGS_KEY = 'customerMessages'

export const MESSAGE_KINDS = ['visit_reminder', 'visit_on_the_way', 'visit_done', 'quote_follow_up', 'invoice_reminder'] as const
export type MessageKind = (typeof MESSAGE_KINDS)[number]

/**
 * Messages that are not automatic: a staff member's reply "To customer", a pay link a person texts (`pay_link`: crew lead or
 * office, lib/customer-messages-db.ts sendPayLinkText), and the answers a carrier requires to STOP / HELP /
 * START. They share the send log, the sender and the channels with the automatic kinds, but are never scheduled, never
 * listed in Settings, and never need an owner toggle.
 */
export const SYSTEM_KINDS = ['staff_reply', 'sms_compliance', 'pay_link'] as const
export type SystemKind = (typeof SYSTEM_KINDS)[number]
/**
 * Insurance claim updates (email only, each its own owner switch, OFF by default, only for a company with the `insurance`
 * switch on). Not in MESSAGE_KINDS on purpose: that list drives the generic Settings samples; these two are switched on from
 * Settings -> Insurance claims. Row kinds need migration 202612010132.
 */
export const CLAIM_MESSAGE_KINDS = ['claim_acv_received', 'claim_depreciation_filed'] as const // roofing-ok: insurance-gated
export type ClaimMessageKind = (typeof CLAIM_MESSAGE_KINDS)[number]
/** Every kind a `customer_messages` row can have. */
export type RowKind = MessageKind | SystemKind | ClaimMessageKind

/** Channels a message can go on (lib/customer-message-channels.ts has one sender each). */
export const MESSAGE_CHANNELS = ['email', 'sms'] as const
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number]

/** How an owner sends a message: by email (the default — nothing changes), by text, or both. */
export const MESSAGE_VIAS = ['email', 'text', 'both'] as const
export type MessageVia = (typeof MESSAGE_VIAS)[number]

export type CustomerMessageSettings = {
  visitReminder: boolean
  /** Days before the visit (1–7). */
  visitReminderDays: number
  /** Free text arrival window, e.g. "between 8 AM and 5 PM" ('' = not said). */
  visitWindow: string
  /** The gate / pets note every reminder carries ('' = none). Never the property's gate code. */
  visitNote: string
  onTheWay: boolean
  visitDone: boolean
  /** "Done" carries a link to the visit's photos when there are any. */
  visitDonePhotos: boolean
  quoteFollowUp: boolean
  /** Days after the quote was sent (1–60, ≤ 3 of them). */
  quoteFollowUpDays: number[]
  invoiceReminder: boolean
  /** Insurance claim updates (email only; the first payment arrived / the remaining payment was asked for). */
  claimAcvReceived: boolean // roofing-ok: insurance-gated
  claimDepreciationFiled: boolean // roofing-ok: insurance-gated
  /** Days from the due date (−30…120; 0 = on the due day, 7 = a week overdue; ≤ 4 of them). */
  invoiceReminderDays: number[]
  /** A receipt goes to the customer right after their payment is recorded (lib/payment-receipt.ts). Sent at once, never scheduled: no "how", no quiet hours. */
  paymentReceipt: boolean
  /** No message goes out from quietStart:00 to quietEnd:00 in the company's time zone (same hour = never quiet). Texts also never go before 8 AM or from 9 PM. */
  quietStart: number
  quietEnd: number
  /** How each message goes (only 'text' / 'both' once the `texting` switch is on and the company's number is ready). */
  visitReminderVia: MessageVia
  onTheWayVia: MessageVia
  visitDoneVia: MessageVia
  quoteFollowUpVia: MessageVia
  invoiceReminderVia: MessageVia
}

export const DEFAULT_CUSTOMER_MESSAGE_SETTINGS: Readonly<CustomerMessageSettings> = Object.freeze({
  visitReminder: false,
  visitReminderDays: 1,
  visitWindow: '',
  visitNote: 'Please leave gates unlocked and keep pets inside.',
  onTheWay: false,
  visitDone: false,
  visitDonePhotos: true,
  quoteFollowUp: false,
  quoteFollowUpDays: [3, 7],
  invoiceReminder: false,
  claimAcvReceived: false,
  claimDepreciationFiled: false,
  invoiceReminderDays: [0, 7, 14],
  paymentReceipt: false,
  quietStart: 20,
  quietEnd: 8,
  visitReminderVia: 'email',
  onTheWayVia: 'email',
  visitDoneVia: 'email',
  quoteFollowUpVia: 'email',
  invoiceReminderVia: 'email',
})

export const LIMITS = {
  visitReminderDays: [1, 7],
  quoteDays: [1, 60],
  quoteSteps: 3,
  invoiceDays: [-30, 120],
  invoiceSteps: 4,
  window: 60,
  note: 200,
} as const

/** A step that comes due is still sent for this many days (a missed cron run or a short outage), never after. */
export const STEP_GRACE_DAYS = 3
/** A reminder for a visit today (moved late, or added this morning) is sent only before this local hour. */
export const SAME_DAY_REMINDER_BEFORE_HOUR = 11
/** "Done" waits this long, so a mis-tap can be reopened and photos added first. */
export const DONE_DELAY_MINUTES = 15
/** "On the way" is only worth sending this soon; later it is dropped. */
export const ON_THE_WAY_EXPIRES_MINUTES = 60
/** "Done" is dropped if it could not go out within this many hours (e.g. quiet hours + an outage). */
export const DONE_EXPIRES_HOURS = 36
/** Failed sends are tried this many times in all. */
export const MAX_SEND_ATTEMPTS = 3
/** At most this many automatic messages to one address in 24 hours (a bug can never flood a customer). */
export const MAX_PER_ADDRESS_PER_DAY = 4
/** At most this many sends per company per run (the rest wait for the next run; SMTP providers cap daily volume). */
export const MAX_SENDS_PER_RUN = 100
/** Visit photos linked from "done" stay viewable this long. */
export const PHOTO_LINK_DAYS = 90

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return t.length <= max ? t : null
}

function cleanDays(v: unknown, [lo, hi]: readonly [number, number], maxSteps: number): number[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > maxSteps) return null
  if (!v.every((d) => isInt(d) && d >= lo && d <= hi)) return null
  return Array.from(new Set(v as number[])).sort((a, b) => a - b)
}

/** Stored settings → a full, valid object (anything bad = its default). */
export function readCustomerMessageSettings(stored: unknown): CustomerMessageSettings {
  const s = asObject(stored)
  const d = DEFAULT_CUSTOMER_MESSAGE_SETTINGS
  const bool = (k: keyof CustomerMessageSettings) => (typeof s[k] === 'boolean' ? (s[k] as boolean) : (d[k] as boolean))
  const via = (k: keyof CustomerMessageSettings): MessageVia => ((MESSAGE_VIAS as readonly unknown[]).includes(s[k]) ? (s[k] as MessageVia) : (d[k] as MessageVia))
  const hour = (k: 'quietStart' | 'quietEnd') => (isInt(s[k]) && (s[k] as number) >= 0 && (s[k] as number) <= 23 ? (s[k] as number) : d[k])
  return {
    visitReminder: bool('visitReminder'),
    visitReminderDays:
      isInt(s.visitReminderDays) && s.visitReminderDays >= LIMITS.visitReminderDays[0] && s.visitReminderDays <= LIMITS.visitReminderDays[1] ? s.visitReminderDays : d.visitReminderDays,
    visitWindow: cleanText(s.visitWindow, LIMITS.window) ?? d.visitWindow,
    visitNote: cleanText(s.visitNote, LIMITS.note) ?? d.visitNote,
    onTheWay: bool('onTheWay'),
    visitDone: bool('visitDone'),
    visitDonePhotos: bool('visitDonePhotos'),
    quoteFollowUp: bool('quoteFollowUp'),
    quoteFollowUpDays: cleanDays(s.quoteFollowUpDays, LIMITS.quoteDays, LIMITS.quoteSteps) ?? [...d.quoteFollowUpDays],
    invoiceReminder: bool('invoiceReminder'),
    claimAcvReceived: bool('claimAcvReceived'),
    claimDepreciationFiled: bool('claimDepreciationFiled'),
    invoiceReminderDays: cleanDays(s.invoiceReminderDays, LIMITS.invoiceDays, LIMITS.invoiceSteps) ?? [...d.invoiceReminderDays],
    paymentReceipt: bool('paymentReceipt'),
    quietStart: hour('quietStart'),
    quietEnd: hour('quietEnd'),
    visitReminderVia: via('visitReminderVia'),
    onTheWayVia: via('onTheWayVia'),
    visitDoneVia: via('visitDoneVia'),
    quoteFollowUpVia: via('quoteFollowUpVia'),
    invoiceReminderVia: via('invoiceReminderVia'),
  }
}

/** The on/off switch and the "how" key of each automatic message. */
const KIND_KEYS: Record<MessageKind, { on: keyof CustomerMessageSettings; via: keyof CustomerMessageSettings }> = {
  visit_reminder: { on: 'visitReminder', via: 'visitReminderVia' },
  visit_on_the_way: { on: 'onTheWay', via: 'onTheWayVia' },
  visit_done: { on: 'visitDone', via: 'visitDoneVia' },
  quote_follow_up: { on: 'quoteFollowUp', via: 'quoteFollowUpVia' },
  invoice_reminder: { on: 'invoiceReminder', via: 'invoiceReminderVia' },
}

/** Does this message go out on this channel? Needs its switch ON and its "how" to include the channel. */
export function kindSentOn(s: CustomerMessageSettings, kind: MessageKind, channel: MessageChannel): boolean {
  const k = KIND_KEYS[kind]
  if (!(s[k.on] as boolean)) return false
  const v = s[k.via] as MessageVia
  return v === 'both' || (channel === 'email' ? v === 'email' : v === 'text')
}

const CLAIM_KIND_KEYS: Record<ClaimMessageKind, keyof CustomerMessageSettings> = {
  claim_acv_received: 'claimAcvReceived', // roofing-ok: insurance-gated
  claim_depreciation_filed: 'claimDepreciationFiled', // roofing-ok: insurance-gated
}

/** Is this claim update turned on (it only ever goes by email)? */
export function claimKindSentOn(s: CustomerMessageSettings, kind: ClaimMessageKind, channel: MessageChannel): boolean {
  return channel === 'email' && (s[CLAIM_KIND_KEYS[kind]] as boolean)
}

/** Any message turned on (for this channel, when given)? The sender skips a company with none. */
export function anyMessageOn(s: CustomerMessageSettings, channel?: MessageChannel): boolean {
  const kinds = Object.keys(KIND_KEYS) as MessageKind[]
  const claims = (Object.keys(CLAIM_KIND_KEYS) as ClaimMessageKind[]).some((k) => (channel ? claimKindSentOn(s, k, channel) : (s[CLAIM_KIND_KEYS[k]] as boolean)))
  return claims || (channel ? kinds.some((k) => kindSentOn(s, k, channel)) : kinds.some((k) => s[KIND_KEYS[k].on] as boolean))
}

const VIA_KEYS = ['visitReminderVia', 'onTheWayVia', 'visitDoneVia', 'quoteFollowUpVia', 'invoiceReminderVia'] as const
const BOOL_KEYS = ['visitReminder', 'onTheWay', 'visitDone', 'visitDonePhotos', 'quoteFollowUp', 'invoiceReminder', 'paymentReceipt', 'claimAcvReceived', 'claimDepreciationFiled'] as const

/** A save from Settings: `{ customerMessages: { … } }` → the keys to merge (flat), or a plain-words refusal. */
export function parseCustomerMessageSettingsPatch(body: unknown): { set: Partial<CustomerMessageSettings> } | { error: string } {
  const patch = asObject(asObject(body).customerMessages)
  const set: Partial<CustomerMessageSettings> = {}
  for (const [k, v] of Object.entries(patch)) {
    if ((BOOL_KEYS as readonly string[]).includes(k)) {
      if (typeof v !== 'boolean') return { error: 'Use on or off' }
      ;(set as Record<string, unknown>)[k] = v
    } else if (k === 'visitReminderDays') {
      if (!isInt(v) || v < LIMITS.visitReminderDays[0] || v > LIMITS.visitReminderDays[1]) return { error: 'Visit reminders go 1 to 7 days before' }
      set.visitReminderDays = v
    } else if (k === 'visitWindow') {
      const t = cleanText(v, LIMITS.window)
      if (t === null) return { error: `Arrival window: ${LIMITS.window} characters at most` }
      set.visitWindow = t
    } else if (k === 'visitNote') {
      const t = cleanText(v, LIMITS.note)
      if (t === null) return { error: `Note: ${LIMITS.note} characters at most` }
      set.visitNote = t
    } else if (k === 'quoteFollowUpDays') {
      const days = cleanDays(v, LIMITS.quoteDays, LIMITS.quoteSteps)
      if (!days) return { error: 'Quote follow-ups: 1 to 3 days, each 1 to 60' }
      set.quoteFollowUpDays = days
    } else if (k === 'invoiceReminderDays') {
      const days = cleanDays(v, LIMITS.invoiceDays, LIMITS.invoiceSteps)
      if (!days) return { error: 'Invoice reminders: 1 to 4 days, each from 30 before to 120 after the due date' }
      set.invoiceReminderDays = days
    } else if ((VIA_KEYS as readonly string[]).includes(k)) {
      if (!(MESSAGE_VIAS as readonly unknown[]).includes(v)) return { error: 'Pick email, text, or both' }
      ;(set as Record<string, unknown>)[k] = v
    } else if (k === 'quietStart' || k === 'quietEnd') {
      if (!isInt(v) || v < 0 || v > 23) return { error: 'Quiet hours: pick an hour' }
      set[k] = v
    } else {
      return { error: `Unknown setting: ${k}` }
    }
  }
  if (Object.keys(set).length === 0) return { error: 'Nothing to save' }
  return { set }
}

// ── Keys ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The one key per message. Same key = the same message: never sent twice. */
export const messageKey = {
  /** One reminder per customer per visit day, however many visits / properties that day. */
  visitReminder: (channel: MessageChannel, customerId: string, visitDay: string) => `visit_reminder:${channel}:${customerId}:${visitDay}`,
  /** Once per visit per day (a second tap is a no-op). */
  onTheWay: (channel: MessageChannel, visitId: string, day: string) => `visit_on_the_way:${channel}:${visitId}:${day}`,
  /** Once per visit, ever (reopened + done again = no second email). */
  visitDone: (channel: MessageChannel, visitId: string) => `visit_done:${channel}:${visitId}`,
  quoteFollowUp: (channel: MessageChannel, proposalId: string, step: number) => `quote_follow_up:${channel}:${proposalId}:${step}`,
  invoiceReminder: (channel: MessageChannel, invoiceId: string, step: number) => `invoice_reminder:${channel}:${invoiceId}:${step}`,
  /** Once per job per stage, ever (a stage entered again after a correction is not a second email). */
  claimUpdate: (kind: ClaimMessageKind, jobId: string) => `${kind}:email:${jobId}`,
}

// ── Time ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The hour (0–23) of an instant in a zone: the one copy lives in lib/timezone.ts. */
export { hourInZone }

export function isQuietHour(hour: number, s: Pick<CustomerMessageSettings, 'quietStart' | 'quietEnd'>): boolean {
  const { quietStart: a, quietEnd: b } = s
  if (a === b) return false
  return a > b ? hour >= a || hour < b : hour >= a && hour < b
}

/**
 * Is a reminder for a visit on `visitDay` due today? 'ahead' = within the lead days (1…N before); 'today' = the visit is
 * today and it is still morning (moved or added late — the reminder that would have gone out never did); else null.
 */
export function visitReminderTiming(today: string, visitDay: string, leadDays: number, hour: number): 'ahead' | 'today' | null {
  const d = daysBetweenYmd(today, visitDay)
  if (d >= 1 && d <= leadDays) return 'ahead'
  if (d === 0 && hour < SAME_DAY_REMINDER_BEFORE_HOUR) return 'today'
  return null
}

/** The visit days a reminder may be for today: today … today + leadDays. */
export function visitReminderRange(today: string, leadDays: number): { from: string; to: string } {
  return { from: today, to: addDaysYmd(today, leadDays) }
}

/**
 * Which step (days after an anchor) is due, `daysSince` days after it: the latest step reached, and only within
 * STEP_GRACE_DAYS of it — an old quote / invoice when the switch is turned on gets nothing, and two steps never go out on
 * one run.
 */
export function dueStep(daysSince: number, steps: readonly number[]): number | null {
  const reached = steps.filter((s) => s <= daysSince)
  if (reached.length === 0) return null
  const s = Math.max(...reached)
  return daysSince < s + STEP_GRACE_DAYS ? s : null
}

/** "today" / "tomorrow" / "Thursday, November 20". */
export function dayPhrase(today: string, day: string): string {
  const d = daysBetweenYmd(today, day)
  if (d === 0) return 'today'
  if (d === 1) return 'tomorrow'
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`))
}

/** "November 3" (no weekday). */
export function shortDate(day: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`))
}

// ── Words ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type RenderedMessage = { subject: string; html: string; text: string; sms: string }

export type MessageContext = { company: EmailCompany; customerName: string | null; unsubscribeUrl: string | null }

function hi(name: string | null): string {
  const first = (name || '').trim().split(/\s+/)[0]
  return first ? `Hi ${first},` : 'Hello,'
}

function finish(ctx: MessageContext, subject: string, sms: string, body: Omit<Parameters<typeof renderCustomerEmail>[0], 'company' | 'unsubscribeUrl'>): RenderedMessage {
  const { html, text } = renderCustomerEmail({ ...body, company: ctx.company, unsubscribeUrl: ctx.unsubscribeUrl })
  return { subject, html, text, sms: `${ctx.company.name}: ${sms}` }
}

/** `arrive` = the visit's own arrival window (company-zone wall-clock), when the office set one. */
export type ReminderVisit = { address: string | null; what: string; arrive?: Pick<VisitTime, 'arriveStart' | 'arriveEnd'> | null }

export function renderVisitReminder(
  ctx: MessageContext,
  v: { today: string; day: string; visits: ReminderVisit[]; window: string; note: string }
): RenderedMessage {
  const when = dayPhrase(v.today, v.day)
  const one = v.visits.length === 1
  // A visit's own arrival window wins over the company-wide text. One shared window = the sentence says it. Different windows (or
  // only some visits with one) = each stop's own "Arrives" row and NO company-wide text, which could contradict a row.
  const own = Array.from(new Set(v.visits.map((x) => visitWindowLabel(x.arrive))))
  const shared = own.length === 1 && own[0] ? visitWindowPhrase(v.visits[0].arrive) : ''
  const anyOwn = own.some(Boolean)
  const timing = shared ? ` ${shared}` : !anyOwn && v.window ? ` ${v.window}` : ''
  const lead = `We’ll be at ${one ? 'your property' : 'your properties'} ${when}${timing}.`
  const rows = v.visits.flatMap((x, i) => [
    ...(v.visits.length > 1 ? [{ label: `Stop ${i + 1}`, value: x.address ?? '' }] : x.address ? [{ label: 'Where', value: x.address }] : []),
    { label: 'What', value: x.what },
    ...(!shared && visitWindowLabel(x.arrive) ? [{ label: 'Arrives', value: visitWindowLabel(x.arrive) }] : []),
  ])
  const subject = `Reminder: we’ll see you ${when}`
  return finish(ctx, subject, `${lead}${v.note ? ` ${v.note}` : ''}`, {
    preheader: lead,
    heading: `See you ${when}`,
    paragraphs: [hi(ctx.customerName), lead, ...(v.note ? [v.note] : [])],
    rows: [{ label: 'When', value: `${when === 'today' || when === 'tomorrow' ? `${when[0].toUpperCase()}${when.slice(1)}, ${shortDate(v.day)}` : when}${timing}` }, ...rows],
    footnote: `Need to change it? Reply to this email${ctx.company.phone ? ` or call ${ctx.company.phone}` : ''}.`,
  })
}

/** `arrive` = the visit's own arrival window (shown as a row, and in the text message), when the office set one. */
export function renderOnTheWay(ctx: MessageContext, v: { address: string | null; what: string; arrive?: Pick<VisitTime, 'arriveStart' | 'arriveEnd'> | null }): RenderedMessage {
  const lead = `Our crew is on the way${v.address ? ` to ${v.address}` : ''}.`
  const window = visitWindowLabel(v.arrive)
  return finish(ctx, 'We’re on our way', window ? `${lead} Arrival window: ${window}.` : lead, {
    preheader: lead,
    heading: 'We’re on our way',
    paragraphs: [hi(ctx.customerName), lead],
    rows: [{ label: 'What', value: v.what }, ...(window ? [{ label: 'Arrival window', value: window }] : [])],
    footnote: ctx.company.phone ? `Questions? Call ${ctx.company.phone}.` : null,
  })
}

export function renderVisitDone(ctx: MessageContext, v: { address: string | null; what: string; day: string; photosUrl: string | null }): RenderedMessage {
  const lead = `We finished${v.address ? ` at ${v.address}` : ''} on ${shortDate(v.day)}.`
  return finish(ctx, 'Your visit is done', `${lead}${v.photosUrl ? ` Photos: ${v.photosUrl}` : ''}`, {
    preheader: lead,
    heading: 'All done',
    paragraphs: [hi(ctx.customerName), lead, 'Thank you for having us.'],
    rows: [{ label: 'What', value: v.what }],
    button: v.photosUrl ? { label: 'See the photos', href: v.photosUrl } : null,
    footnote: `Anything not right? Reply to this email${ctx.company.phone ? ` or call ${ctx.company.phone}` : ''}.`,
  })
}

export function renderQuoteFollowUp(
  ctx: MessageContext,
  v: { word: string; number: string | null; total: number | null; sentOn: string; signUrl: string | null }
): RenderedMessage {
  const word = v.word.toLowerCase()
  const name = `${word}${v.number ? ` #${v.number}` : ''}`
  const lead = `Just checking in on the ${name} we sent you on ${shortDate(v.sentOn)}.`
  const ask = v.signUrl ? `You can look it over and sign online with the button below.` : `If it looks good, reply to this email and we’ll get you on the schedule.`
  return finish(ctx, `Following up on your ${name}`, `${lead}${v.signUrl ? ` Sign online: ${v.signUrl}` : ' Reply to this message with any questions.'}`, {
    preheader: lead,
    heading: `Any questions about your ${word}?`,
    paragraphs: [hi(ctx.customerName), lead, ask],
    rows: v.total != null && v.total > 0 ? [{ label: 'Total', value: formatCents(Math.round(v.total * 100)) }] : [],
    button: v.signUrl ? { label: `Review and sign`, href: v.signUrl } : null,
    footnote: `Questions? Reply to this email${ctx.company.phone ? ` or call ${ctx.company.phone}` : ''}.`,
  })
}

export function renderInvoiceReminder(
  ctx: MessageContext,
  v: { invoiceNumber: string; balanceCents: number; dueDay: string; daysPastDue: number; payUrl: string | null }
): RenderedMessage {
  const amount = formatCents(v.balanceCents)
  const lead =
    v.daysPastDue < 0
      ? `Invoice ${v.invoiceNumber} for ${amount} is due on ${shortDate(v.dueDay)}.`
      : v.daysPastDue === 0
        ? `Invoice ${v.invoiceNumber} for ${amount} is due today.`
        : `Invoice ${v.invoiceNumber} for ${amount} was due on ${shortDate(v.dueDay)} and is still open.`
  const subject = v.daysPastDue > 0 ? `Past due: invoice ${v.invoiceNumber}` : `Reminder: invoice ${v.invoiceNumber}`
  return finish(ctx, subject, `${lead}${v.payUrl ? ` Pay online: ${v.payUrl}` : ''}`, {
    preheader: lead,
    heading: v.daysPastDue > 0 ? 'Friendly reminder: invoice past due' : 'Invoice reminder',
    paragraphs: [hi(ctx.customerName), lead, v.payUrl ? 'You can pay online with the button below.' : 'Reply to this email if you have any questions about it.'],
    rows: [
      { label: 'Invoice', value: v.invoiceNumber },
      { label: 'Balance', value: amount },
      { label: 'Due', value: shortDate(v.dueDay) },
    ],
    button: v.payUrl ? { label: `Pay ${amount}`, href: v.payUrl } : null,
    footnote: 'Already paid? Thank you — please ignore this email.',
  })
}

/** Insurance claim update: the stage in plain words and what comes next. No amounts, no notes, no internal words. */
export function renderClaimUpdate(ctx: MessageContext, v: { now: string; next: string }): RenderedMessage {
  return finish(ctx, v.now, `${v.now}. ${v.next}`, {
    preheader: v.now,
    heading: v.now,
    paragraphs: [hi(ctx.customerName), `${v.now}.`, v.next],
    footnote: `Questions? Reply to this email${ctx.company.phone ? ` or call ${ctx.company.phone}` : ''}.`,
  })
}

// ── Settings screen: plain words + sample previews ──────────────────────────────────────────────────────────────────

function list(days: number[], unit: (d: number) => string): string {
  const parts = days.map(unit)
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

const hourLabel = (h: number) => (h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`)

/** What each message does, in one sentence, from the current settings (the Settings screen shows it under each switch). */
export function describeMessages(s: CustomerMessageSettings, proposalWord = 'Quote'): Record<MessageKind, string> {
  const quote = proposalWord.toLowerCase()
  return {
    visit_reminder: `${s.visitReminderDays === 1 ? 'The day before' : `${s.visitReminderDays} days before`} each visit, one email per customer per day with the date${s.visitWindow ? ', the arrival window' : ''}, what we’re doing${s.visitNote ? ' and your note' : ''}. A moved visit gets a new reminder; a skipped one gets none.`,
    visit_on_the_way: 'When the crew taps “On my way” on their phone list. Sent right away, even in quiet hours (the crew is already coming).',
    visit_done: `${DONE_DELAY_MINUTES} minutes after the crew marks a visit done that day${s.visitDonePhotos ? ', with a link to the visit’s photos when there are any' : ''}. Not sent for visits marked done on a later day.`,
    quote_follow_up: `${list(s.quoteFollowUpDays, (d) => `${d} day${d === 1 ? '' : 's'}`)} after a ${quote} is sent, while it isn’t signed or turned down. Stops as soon as it is.`,
    invoice_reminder: `${list(s.invoiceReminderDays, (d) => (d === 0 ? 'on the due date' : d < 0 ? `${-d} day${d === -1 ? '' : 's'} before it` : `${d} day${d === 1 ? '' : 's'} after it`))}, with a pay link when online payments are on. Stops when it’s paid. Customers on automatic payments only hear once their card has been tried and failed.`,
  }
}

export function quietHoursPhrase(s: Pick<CustomerMessageSettings, 'quietStart' | 'quietEnd'>): string {
  return s.quietStart === s.quietEnd ? 'Messages can go out at any hour.' : `Nothing is sent between ${hourLabel(s.quietStart)} and ${hourLabel(s.quietEnd)} (your time zone); it waits until morning.`
}

/** Sample messages for the Settings preview, with the company's own brand and the current settings. */
export function sampleMessages(company: EmailCompany, s: CustomerMessageSettings, today: string, proposalWord = 'Quote'): Record<MessageKind, RenderedMessage> {
  const ctx: MessageContext = { company, customerName: 'Jane Smith', unsubscribeUrl: 'https://example.com/m/sample' }
  const day = addDaysYmd(today, s.visitReminderDays)
  return {
    visit_reminder: renderVisitReminder(ctx, { today, day, visits: [{ address: '123 Oak Street', what: 'Weekly lawn care' }], window: s.visitWindow, note: s.visitNote }),
    visit_on_the_way: renderOnTheWay(ctx, { address: '123 Oak Street', what: 'Weekly lawn care' }),
    visit_done: renderVisitDone(ctx, { address: '123 Oak Street', what: 'Weekly lawn care', day: today, photosUrl: s.visitDonePhotos ? 'https://example.com/m/sample' : null }),
    quote_follow_up: renderQuoteFollowUp(ctx, { word: proposalWord, number: '1042', total: 1850, sentOn: addDaysYmd(today, -(s.quoteFollowUpDays[0] ?? 3)), signUrl: null }),
    invoice_reminder: renderInvoiceReminder(ctx, { invoiceNumber: 'INV-26-00042', balanceCents: 18500, dueDay: addDaysYmd(today, -(s.invoiceReminderDays.find((d) => d > 0) ?? 7)), daysPastDue: s.invoiceReminderDays.find((d) => d > 0) ?? 7, payUrl: 'https://example.com/pay/sample' }),
  }
}

/**
 * A reply a staff member wrote "To customer" in the Customer File thread. The words are the staff member's own; the
 * frame is the company's (name, logo, address) and a button to the customer's account when the portal is on.
 */
export function renderCustomerReply(ctx: MessageContext, v: { body: string; accountUrl: string | null }): RenderedMessage {
  const subject = `A message from ${ctx.company.name}`
  return finish(ctx, subject, v.body.slice(0, 280), {
    preheader: v.body.slice(0, 120),
    heading: subject,
    paragraphs: [hi(ctx.customerName), v.body],
    button: v.accountUrl ? { label: 'Open my account', href: v.accountUrl } : null,
    footnote: `Reply to this email${ctx.company.phone ? ` or call ${ctx.company.phone}` : ''}.`,
  })
}

// ── Per-customer timing (customers.message_overrides) ────────────────────────────────────────────────────────────────

/** The kinds an office may turn off for one customer (the schedule messages; receipts and replies are not scheduled). */
export const OVERRIDE_OFF_KINDS = ['visit_reminder', 'visit_on_the_way', 'visit_done', 'quote_follow_up', 'invoice_reminder'] as const
export type OverrideOffKind = (typeof OVERRIDE_OFF_KINDS)[number]
/** The two step lists a customer may thin out. */
export const OVERRIDE_DAY_KINDS = ['quote_follow_up', 'invoice_reminder'] as const
export type OverrideDayKind = (typeof OVERRIDE_DAY_KINDS)[number]

/**
 * A customer's own timing, on top of the company's: kinds turned off for them, and for the step messages the steps
 * they DROP (day numbers). Storing the dropped steps, not the kept ones, means a company changing its own steps never
 * silently drops all of a customer's follow-ups: a new step is sent unless it was dropped. Empty = the company's timing. Whole-customer "don't email" stays `customers.messages_off_at`.
 */
export type CustomerOverrides = { off?: OverrideOffKind[]; skipDays?: Partial<Record<OverrideDayKind, number[]>> }

/** Clean anything stored or sent into a CustomerOverrides, or null when nothing is left. Unknown keys are dropped. */
export function cleanOverrides(raw: unknown): CustomerOverrides | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as { off?: unknown; skipDays?: unknown }
  const out: CustomerOverrides = {}
  if (Array.isArray(r.off)) {
    const off = OVERRIDE_OFF_KINDS.filter((k) => (r.off as unknown[]).includes(k))
    if (off.length) out.off = off
  }
  if (r.skipDays && typeof r.skipDays === 'object' && !Array.isArray(r.skipDays)) {
    const skipDays: Partial<Record<OverrideDayKind, number[]>> = {}
    for (const k of OVERRIDE_DAY_KINDS) {
      const v = (r.skipDays as Record<string, unknown>)[k]
      if (!Array.isArray(v)) continue
      const list = Array.from(new Set(v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n)))).sort((a, b) => a - b)
      if (list.length) skipDays[k] = list
    }
    if (Object.keys(skipDays).length) out.skipDays = skipDays
  }
  return out.off || out.skipDays ? out : null
}

/**
 * Why this customer's own timing says no to this message, or null. `step` is the company step the row is for (quote /
 * invoice); a customer who dropped that step does not get it.
 */
export function overrideRefusal(overrides: CustomerOverrides | null | undefined, kind: RowKind, step?: unknown): 'customer_turned_off' | 'customer_fewer_steps' | null {
  if (!overrides) return null
  if ((overrides.off as readonly string[] | undefined)?.includes(kind)) return 'customer_turned_off'
  const skip = (overrides.skipDays as Record<string, number[] | undefined> | undefined)?.[kind]
  if (skip && typeof step === 'number' && skip.includes(step)) return 'customer_fewer_steps'
  return null
}
