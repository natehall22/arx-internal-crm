/** HQ's rules: setup steps, the next check-in call, and what needs one of us today. Pure and client-safe; days are YYYY-MM-DD in HQ's zone. */
import { addMonthsYmd } from '@/lib/checkups-settings'
import { addDaysToDateOnly } from '@/lib/date-only'

/** In order. Each is a day on the HQ card (blank = not done). */
export const SETUP_STEPS = [
  { key: 'moved_on', label: 'Move their data' },
  { key: 'set_up_on', label: 'Set up their CRM' },
  { key: 'trained_on', label: 'Train their people' },
  { key: 'first_bill_on', label: 'First bill sent' },
] as const
export type SetupKey = (typeof SETUP_STEPS)[number]['key']
export type SetupDays = Record<SetupKey, string | null>

/** Days without a move before setup counts as stuck. */
export const STUCK_DAYS = 7
/** "This week" and "quiet" are the same 7 days (lib/hq/facts.ts counts them), so a company is never both quiet and used this week. */
export const LATELY_DAYS = 7

export type Flag = { kind: 'call' | 'bill' | 'setup' | 'quiet'; text: string }

export type CustomerState = {
  /** null = no HQ card yet (a company nobody has filled in here). */
  card: { startDate: string | null; steps: SetupDays; madeOn: string; lastCallOn: string | null; /** Was already running when the card was made. */ alreadyOn: string | null; /** No longer a customer since. */ endedOn: string | null; /** Came back on, after having left. */ backOn: string | null } | null
  /** null = their CRM is not made yet. */
  usage: { people: number; peopleLately: number; lastUsedOn: string | null } | null
}

export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000)

/**
 * The next check-in call: a month after the last one (or after the start date) for the first 12 months, then three months. A call before
 * the start date does not move it. Calls that fell due before the card was made are nobody's debt: the first one counted is the first due
 * on or after that day. For someone who left and came back it counts from the day they came back. No start date = none planned.
 */
export function nextCallOn(startDate: string | null, lastCallOn: string | null, madeOn: string, backOn: string | null = null): string | null {
  if (!startDate) return null
  const from = [lastCallOn, backOn].reduce<string>((last, d) => (d && d > last ? d : last), startDate)
  const quarterlyFrom = addMonthsYmd(startDate, 12)
  let next = from
  // Always counted from `from`, so the 31st stays the 31st after a short month.
  for (let months = 0; next === from || next < madeOn; next = addMonthsYmd(from, months)) months += next >= quarterlyFrom ? 3 : 1
  return next
}

/** The first step not done, or null when setup is finished (or never applied: the company was already running). */
export function openStep(steps: SetupDays, alreadyOn: string | null = null): (typeof SETUP_STEPS)[number] | null {
  return alreadyOn ? null : SETUP_STEPS.find((s) => !steps[s.key]) ?? null
}

export function setupLabel(state: CustomerState): string {
  if (!state.card) return 'Not filled in yet'
  const step = openStep(state.card.steps, state.card.alreadyOn)
  if (!step) return 'Done'
  return `Next: ${step.label.charAt(0).toLowerCase()}${step.label.slice(1)}`
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

/** What needs one of us, most pressing first. Nothing, once they are no longer a customer. */
export function flagsFor(state: CustomerState, today: string): Flag[] {
  const out: Flag[] = []
  const { card, usage } = state
  if (card?.endedOn) return out
  const step = card ? openStep(card.steps, card.alreadyOn) : null
  const started = !!card?.startDate && card.startDate <= today
  if (card) {
    const call = nextCallOn(card.startDate, card.lastCallOn, card.madeOn, card.backOn)
    if (call && call <= today) out.push({ kind: 'call', text: call === today ? 'Check-in call today' : `Check-in call is ${days(daysBetween(call, today))} late` })
    if (step?.key === 'first_bill_on') {
      // Only the bill is left: it waits for the start date, then it is due.
      if (started) out.push({ kind: 'bill', text: card.startDate === today ? 'First bill is due' : `First bill is ${days(daysBetween(card.startDate as string, today))} late` })
    } else if (step && started) {
      out.push({ kind: 'setup', text: `Already started, still to do: ${step.label.toLowerCase()}` })
    } else if (step) {
      const lastMove = SETUP_STEPS.reduce((last, s) => { const d = card.steps[s.key]; return d && d > last ? d : last }, card.backOn && card.backOn > card.madeOn ? card.backOn : card.madeOn)
      const still = daysBetween(lastMove, today)
      if (still >= STUCK_DAYS) out.push({ kind: 'setup', text: `Setup has not moved for ${days(still)}: ${step.label.toLowerCase()}` })
    }
  }
  // Quiet matters once they should be using it: set up, started, or never filled in here.
  if (usage && (!card || !step || started)) {
    if (usage.people === 0) {
      if (card) out.push({ kind: 'quiet', text: 'Nobody has been added to their CRM yet' })
    } else if (!usage.lastUsedOn) out.push({ kind: 'quiet', text: 'Nobody has used it yet' })
    else if (usage.peopleLately === 0) out.push({ kind: 'quiet', text: `Nobody has used it for ${days(Math.max(LATELY_DAYS, daysBetween(usage.lastUsedOn, today)))}` })
  }
  return out
}

export function priceLabel(cents: number | null): string {
  if (cents === null) return 'No price yet'
  const dollars = cents / 100
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} a month`
}

/** "$399", "1,299.50" → cents. undefined = not a price. Blank = null (no price yet). */
export function parsePrice(raw: unknown): number | null | undefined {
  const s = typeof raw === 'string' ? raw.trim().replace(/^\$/, '').replace(/,/g, '') : ''
  if (raw === null || (typeof raw === 'string' && s === '')) return null
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return undefined
  return Math.round(Number(s) * 100)
}

/** A real calendar day as YYYY-MM-DD (Feb 30 is not one). */
export function isDay(v: unknown): v is string {
  return typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && addDaysToDateOnly(addDaysToDateOnly(v, 1), -1) === v
}

/** "Jan 4, 2027" */
export function dayLabel(ymd: string): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`))
}
