/**
 * Soft wash sold at the door (2026-12-19, Nathan; the original company first). Pure, client-safe rules. The sale is NOT a second sales system:
 * it is a ONE-VISIT service plan sold on a plan-only quote that the customer signs on the existing `/q/<token>` page
 * (lib/quotes/approve.ts). Approval makes a one-off plan (`service_plans.one_off`) through `ensureQuotePlans`, whose one visit
 * is assigned to the company's soft-wash sub and shows on that sub's existing crew-day link (no sub picked = the visit stays unassigned).
 *
 * Company switch `softWash` (lib/org-features.ts, default OFF, requires `servicePlans`). The setup lives in
 * `orgs.settings.softWash` (no migration), written ONLY by `/api/admin/soft-wash` (owners) through `mergeOrgSettings` path
 * ['softWash']: the plan template the quote line uses, the ONE soft-wash sub, the days they work, how many washes a day, the
 * standard price (custom prices may only go UP from it), and the short agreement wording.
 *
 * Split (owner decision): sub 50%, rep 25%, company 25%, of the price before tax (`softWashShareCents`). The money side lives in
 * lib/soft-wash-money.ts (Done → sub owed + pay link email) and lib/payroll-recurring-commission.ts (the rep's 25%, paid in full only).
 * The rep is credited as the deal's closer (`opportunities.owner_user_id`); the plan keeps `sold_by_user_id` + `quote_approval_id`.
 */
import { longDayLabel } from '@/lib/door-sale-cancel'
import { formatMoney } from '@/lib/format'
import { addDaysYmd, isYmd, weekdayOfYmd } from '@/lib/service-plans'

export const SOFT_WASH_SETTINGS_KEY = 'softWash'
/** The proposal's `estimate_source_key` prefix (unique per company): one sale per request key, ever. */
export const SOFT_WASH_KEY_PREFIX = 'softwash:'
export const SOFT_WASH_STANDARD_CENTS = 30_000
/** A custom price above this is almost surely a typo (an extra zero). */
export const SOFT_WASH_MAX_CENTS = 500_000
/** Split in basis points of the price before tax (owner decision 2026-12-19). The ONE source of the split; read via `softWashShareCents`. */
export const SOFT_WASH_SPLIT_BP = { sub: 5000, rep: 2500, company: 2500 } as const

/** Pure: one party's share of a soft wash price, in whole cents (half-up). $300 → sub $150, rep $75. */
export function softWashShareCents(priceCents: number, who: keyof typeof SOFT_WASH_SPLIT_BP): number {
  if (!Number.isFinite(priceCents) || priceCents <= 0) return 0
  return Math.round((Math.round(priceCents) * SOFT_WASH_SPLIT_BP[who]) / 10_000)
}

/** Pure: what is still owed, per sub (the "Sub owed" card's totals), biggest first. Paid rows are left out. */
export function subOwedTotals(rows: ReadonlyArray<{ subId: string | null; subName: string | null; owedCents: number; paidAt: string | null }>): Array<{ subId: string | null; subName: string; owedCents: number; washes: number }> {
  const by = new Map<string, { subId: string | null; subName: string; owedCents: number; washes: number }>()
  for (const r of rows) {
    if (r.paidAt || !(r.owedCents > 0)) continue
    const k = r.subId ?? ''
    const t = by.get(k) ?? { subId: r.subId, subName: r.subName ?? 'Sub', owedCents: 0, washes: 0 }
    t.owedCents += r.owedCents
    t.washes += 1
    by.set(k, t)
  }
  return Array.from(by.values()).sort((a, b) => b.owedCents - a.owedCents || a.subName.localeCompare(b.subName))
}

/** Pure: is this proposal key a door soft wash sale's (`softwash:<request key>`)? The ONE test of "this came from a soft wash sale". */
export function isSoftWashKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith(SOFT_WASH_KEY_PREFIX)
}
/** A quote that is sent but not yet signed holds its day for this long (so two reps cannot sell the same last slot). */
export const SOFT_WASH_HOLD_MS = 24 * 60 * 60 * 1000
/** The visit generator makes visits up to 42 days out (today included); a wash day must be inside that window. */
export const SOFT_WASH_LAST_DAY_OFFSET = 41

export const SOFT_WASH_DEFAULT_TERMS =
  'Payment is due after the wash. When the wash is done we email you a link to pay by card or bank. If the weather moves your wash day, we will contact you to pick a new one.'

const TERMS_PAY_LINK = 'we email you a link to pay by card or bank'
const TERMS_SAVED_CARD = 'charge the card you saved for it, once, after the work is done'

/** Pure: the agreement's terms when the company asks for a card at signing (`doorCardsOn`). Never used while that is off. */
export function withSavedCardTerms(terms: string): string {
  return terms.includes(TERMS_PAY_LINK) ? terms.replace(TERMS_PAY_LINK, `${TERMS_PAY_LINK}, or ${TERMS_SAVED_CARD}`) : `${terms} We may also ${TERMS_SAVED_CARD}.`
}

export type SoftWashSettings = {
  /** The service plan template the quote line points at (per visit, allows a typed price). */
  templateId: string | null
  /** The ONE soft-wash sub (`sub_contractors.id`): the visit is assigned to them. Optional: null = the visit stays unassigned. */
  subId: string | null
  /** Days of the week the sub washes (0 = Sunday … 6 = Saturday). */
  weekdays: number[]
  /** Washes the sub takes on one day. */
  maxPerDay: number
  /** The standard price in cents ($300). A custom price for a big house may only be this or more. */
  priceCents: number
  /** The agreement's terms paragraph shown on the signing page and the signed PDF. */
  terms: string
}

export const DEFAULT_SOFT_WASH_SETTINGS: Readonly<SoftWashSettings> = Object.freeze({
  templateId: null,
  subId: null,
  weekdays: [1, 2, 3, 4, 5],
  maxPerDay: 3,
  priceCents: SOFT_WASH_STANDARD_CENTS,
  terms: SOFT_WASH_DEFAULT_TERMS,
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function cleanWeekdays(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null
  const out = Array.from(new Set(v.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))).sort((a, b) => a - b)
  return out.length > 0 ? out : null
}

/** Pure: the whole `orgs.settings` (or just its `softWash` object) → the setup, every field at its default when missing or bad. */
export function readSoftWashSettings(settings: unknown): SoftWashSettings {
  const whole = obj(settings)
  const s = SOFT_WASH_SETTINGS_KEY in whole ? obj(whole[SOFT_WASH_SETTINGS_KEY]) : whole
  const price = Number(s.priceCents)
  const max = Number(s.maxPerDay)
  return {
    templateId: typeof s.templateId === 'string' && UUID_RE.test(s.templateId) ? s.templateId : null,
    subId: typeof s.subId === 'string' && UUID_RE.test(s.subId) ? s.subId : null,
    weekdays: cleanWeekdays(s.weekdays) ?? [...DEFAULT_SOFT_WASH_SETTINGS.weekdays],
    maxPerDay: Number.isInteger(max) && max >= 1 && max <= 20 ? max : DEFAULT_SOFT_WASH_SETTINGS.maxPerDay,
    priceCents: Number.isInteger(price) && price >= 100 && price <= SOFT_WASH_MAX_CENTS ? price : SOFT_WASH_STANDARD_CENTS,
    terms: typeof s.terms === 'string' && s.terms.trim() ? s.terms.trim().slice(0, 1500) : SOFT_WASH_DEFAULT_TERMS,
  }
}

/**
 * Is the setup complete enough to sell? A plan type is enough (owner, 2026-12-20): the sub is optional. With no sub picked, a signed
 * wash's visit is made UNASSIGNED (nothing goes to any sub or crew; the office assigns it on the Visits board) and the day limit counts
 * every soft wash visit that day (lib/soft-wash-capacity.ts).
 */
export function softWashReady(s: SoftWashSettings): boolean {
  return !!s.templateId
}

/** Pure: an owner's PATCH body → what to set / remove at path ['softWash'], or why not. Ids are checked against the company by the route. */
export function parseSoftWashPatch(body: unknown): { set: Record<string, unknown>; remove: string[] } | { error: string } {
  const b = obj(obj(body)[SOFT_WASH_SETTINGS_KEY] ?? body)
  const set: Record<string, unknown> = {}
  const remove: string[] = []
  for (const k of ['templateId', 'subId'] as const) {
    if (!(k in b)) continue
    if (b[k] === null || b[k] === '') remove.push(k)
    else if (typeof b[k] === 'string' && UUID_RE.test(b[k] as string)) set[k] = b[k]
    else return { error: k === 'templateId' ? 'Pick the soft wash plan type' : 'Pick the soft wash sub' }
  }
  if ('weekdays' in b) {
    const w = cleanWeekdays(b.weekdays)
    if (!w) return { error: 'Pick at least one work day' }
    set.weekdays = w
  }
  if ('maxPerDay' in b) {
    const n = Number(b.maxPerDay)
    if (!Number.isInteger(n) || n < 1 || n > 20) return { error: 'Washes a day must be 1 to 20' }
    set.maxPerDay = n
  }
  if ('priceCents' in b) {
    const n = Number(b.priceCents)
    if (!Number.isInteger(n) || n < 100 || n > SOFT_WASH_MAX_CENTS) return { error: 'Enter a standard price' }
    set.priceCents = n
  }
  if ('terms' in b) {
    if (b.terms === null || b.terms === '') remove.push('terms')
    else if (typeof b.terms === 'string' && b.terms.trim().length <= 1500) set.terms = b.terms.trim()
    else return { error: 'The terms are too long (1,500 characters)' }
  }
  return { set, remove }
}

/**
 * Pure: the days a rep may offer, from `today` (the company's day) — tomorrow through the visit window, on the sub's work days,
 * with fewer than `maxPerDay` washes already booked or held. `booked` maps a day to its count.
 */
export function softWashOpenDays(today: string, s: Pick<SoftWashSettings, 'weekdays' | 'maxPerDay'>, booked: ReadonlyMap<string, number>): string[] {
  const out: string[] = []
  for (let i = 1; i <= SOFT_WASH_LAST_DAY_OFFSET; i++) {
    const d = addDaysYmd(today, i)
    if (!s.weekdays.includes(weekdayOfYmd(d))) continue
    if ((booked.get(d) ?? 0) >= s.maxPerDay) continue
    out.push(d)
  }
  return out
}

export type SoftWashSaleInput = {
  leadId: string
  name: string
  phone: string | null
  email: string
  date: string
  /** Null = the standard price. */
  priceCents: number | null
  requestKey: string
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** Pure: the rep's request → clean values, or why not (the price floor is checked by `softWashPriceRefusal`). */
export function readSoftWashSaleInput(body: unknown): SoftWashSaleInput | { error: string } {
  const b = obj(body)
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null)
  const leadId = text(b.leadId, 64)
  if (!leadId || !UUID_RE.test(leadId)) return { error: 'Open the house first' }
  const key = typeof b.requestKey === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(b.requestKey) ? b.requestKey : null
  if (!key) return { error: 'Close this and try again' }
  const name = text(b.name, 120)
  if (!name || name.length < 2) return { error: 'Enter the customer’s name' }
  const email = text(b.email, 254)
  if (!email || !EMAIL_RE.test(email)) return { error: 'Enter the customer’s email (the pay link goes there)' }
  const phone = text(b.phone, 40)
  if (!isYmd(b.date)) return { error: 'Pick the wash day' }
  let priceCents: number | null = null
  if (b.priceCents !== undefined && b.priceCents !== null && b.priceCents !== '') {
    const n = Number(b.priceCents)
    if (!Number.isInteger(n)) return { error: 'Enter the price in whole cents' }
    priceCents = n
  }
  return { leadId, name, phone, email: email.toLowerCase(), date: b.date as string, priceCents, requestKey: key }
}

/** Pure: a custom price must be at least the standard price (very large houses only go up). Null = fine. */
export function softWashPriceRefusal(priceCents: number | null, s: Pick<SoftWashSettings, 'priceCents'>): string | null {
  if (priceCents === null) return null
  if (priceCents < s.priceCents) return `The price can’t be less than ${dollars(s.priceCents)}`
  if (priceCents > SOFT_WASH_MAX_CENTS) return `Check the price (more than ${dollars(SOFT_WASH_MAX_CENTS)})`
  return null
}

/** "$300" (whole dollars) or "$312.50": the shared money format (lib/format.ts). */
export function dollars(cents: number): string {
  return formatMoney(cents / 100, { whole: cents % 100 === 0 })
}

/** "Tuesday, January 6, 2027" for a calendar day (no time zone shift: the day is a plain date). */
export const washDayLabel = longDayLabel

/** The line detail the customer reads on `/q`, the PDF and the email: the day, the price, when it is due. */
export function softWashDetail(ymd: string, priceCents: number): string {
  return `${dollars(priceCents)} · one wash on ${washDayLabel(ymd)} · due after the wash`
}

export const SOFT_WASH_TERMS_LINE = 'Due after the wash.'

/** Pure: who may sell at the door. Crew (field tech) and subs never sell; every sales and door role may. */
export function roleMaySellSoftWash(role: string | null | undefined): boolean {
  const r = String(role ?? '').toLowerCase()
  return r !== '' && r !== 'field_tech' && r !== 'subcontractor' && r !== 'sub'
}

/**
 * The customer quote pages (`/q/<token>` and `/api/q/<token>/*`) are served when online quotes are on, OR when only the door soft
 * wash is on — then only soft wash quotes (`softWashOnlyQuotes`), so turning soft wash on for a roofing company never opens online
 * approval of its other proposals.
 */
export function customerQuotePagesOn(f: { quoteApproval: boolean; softWash: boolean }): boolean {
  return f.quoteApproval || f.softWash
}
export function softWashOnlyQuotes(f: { quoteApproval: boolean; softWash: boolean }): boolean {
  return !f.quoteApproval && f.softWash
}
