/**
 * Trade partner papers: the pure rules (client-safe, no I/O). Insurance, workers' comp, license and W-9 of a crew or subcontractor.
 * A date is the LAST day the paper is good, so it is out of date from the day after. Days are the company's calendar days.
 * Blank is "not on file", never "expired": it is shown, and it never warns or blocks. The database side is lib/trade-papers-db.ts.
 */
import { formatDate } from '@/lib/format'
import { calendarDaySpan } from '@/lib/job-trades'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'

export const PAPER_KINDS = ['insurance', 'workers_comp', 'license', 'w9'] as const
export type PaperKind = (typeof PAPER_KINDS)[number]
export const PAPER_LABEL: Readonly<Record<PaperKind, string>> = { insurance: 'Insurance', workers_comp: 'Workers’ comp', license: 'License', w9: 'W-9' }  // roofing-ok: a crew's own liability insurance, not a homeowner's claim
export const isPaperKind = (v: unknown): v is PaperKind => (PAPER_KINDS as readonly unknown[]).includes(v)

/** What is written down about one trade partner. `ours` = our own crew (they clock in with us): no papers are asked of them. */
export type PaperFacts = {
  insurance_expiry: string | null
  workers_comp_expiry: string | null
  license_number: string | null
  license_expiry: string | null
  w9_on_file: boolean
  ours?: boolean
}
/** What the schedule screens carry for one crew: the facts, or 'unread' when they could not be read. */
export type CrewPapers = Pick<PaperFacts, 'insurance_expiry' | 'workers_comp_expiry' | 'license_expiry' | 'ours'> | 'unread'

export const PAPER_SOON_DAYS = 30
export type PaperState = 'missing' | 'ok' | 'soon' | 'expired'

/** `day` = the day being asked about: today on the list, the crew's last day on the job when scheduling. */
export function paperState(lastGoodDay: string | null | undefined, day: string): PaperState {
  if (!lastGoodDay) return 'missing'
  if (lastGoodDay < day) return 'expired'
  return daysBetweenYmd(day, lastGoodDay) <= PAPER_SOON_DAYS ? 'soon' : 'ok'
}

type Dated = Exclude<PaperKind, 'w9'>
const DATED: ReadonlyArray<{ kind: Dated; column: 'insurance_expiry' | 'workers_comp_expiry' | 'license_expiry' }> = [
  { kind: 'insurance', column: 'insurance_expiry' },
  { kind: 'workers_comp', column: 'workers_comp_expiry' },
  { kind: 'license', column: 'license_expiry' },
]

/** One paper in words: "Good to Mar 3, 2027", "Ends Jan 12, 2027", "Ended Dec 1, 2026", "Not on file". */
export function paperWords(lastGoodDay: string | null | undefined, today: string): string {
  const s = paperState(lastGoodDay, today)
  return s === 'missing' ? 'Not on file' : `${s === 'expired' ? 'Ended' : s === 'soon' ? 'Ends' : 'Good to'} ${formatDate(lastGoodDay)}`
}

export type PapersSummary = { state: PaperState; text: string }

/**
 * The one pill on the list: the worst thing first (ended, then ending within 30 days, then what is not on file). A license is asked
 * for only through its date: many trades need none. Null = our own crew.
 */
export function papersSummary(f: PaperFacts, today: string): PapersSummary | null {
  if (f.ours) return null
  const all = DATED.map((d) => ({ ...d, date: f[d.column], state: paperState(f[d.column], today) }))
  const ended = all.filter((x) => x.state === 'expired')
  const more = (n: number) => (n > 1 ? ` +${n - 1}` : '')
  if (ended.length) return { state: 'expired', text: `${PAPER_LABEL[ended[0].kind]} ended${more(ended.length)}` }
  const soon = all.filter((x) => x.state === 'soon').sort((a, b) => String(a.date).localeCompare(String(b.date)))
  if (soon.length) {
    const left = daysBetweenYmd(today, soon[0].date as string)
    return { state: 'soon', text: `${PAPER_LABEL[soon[0].kind]} ends ${left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`}${more(soon.length)}` }
  }
  const gone = [f.insurance_expiry ? null : 'insurance', f.workers_comp_expiry ? null : 'workers_comp', f.w9_on_file ? null : 'w9'].filter(Boolean) as PaperKind[]
  if (gone.length) return { state: 'missing', text: gone.length === 3 ? 'None on file' : `No ${PAPER_LABEL[gone[0]].replace(/^[A-Z](?!-)/, (c) => c.toLowerCase())}${more(gone.length)}` }
  return { state: 'ok', text: 'All good' }
}

/** The last calendar day a crew booked from `start` for `installDays` is on the job. */
export const lastWorkDay = (start: string, installDays?: unknown): string => addDaysYmd(start, calendarDaySpan(installDays) - 1)

/**
 * The words to warn with when putting this crew on work whose last day is `lastDay`; null = nothing to say. A paper that ends before
 * the work does is out of date for that work, even when it is good today. A blank one is not a warning.
 */
export function papersNote(name: string, papers: CrewPapers | null | undefined, lastDay: string): string | null {
  if (!papers) return null
  if (papers === 'unread') return `Couldn’t check ${name}’s papers`
  if (papers.ours) return null
  const out = DATED.filter((d) => paperState(papers[d.column], lastDay) === 'expired')
  if (!out.length) return null
  const good = out.map((d, i) => `${PAPER_LABEL[d.kind].toLowerCase()}${i === 0 ? ' is only good' : ''} to ${formatDate(papers[d.column])}`)
  return `${name}’s ${good.join(', ')}`
}

/** Why an owner's "do not schedule" setting refuses it. */
export const papersRefusalText = (note: string) => `${note}. Your company does not schedule crews on out-of-date papers. Update the date in Settings, or pick another crew.`

/** What people may upload as a paper. */
export const PAPER_ACCEPT = 'application/pdf,image/*'
export const PAPER_MAX_BYTES = 20 * 1024 * 1024

export type PaperFile = { id: string; kind: PaperKind; filename: string; created_at: string; by: string | null; /** This person may open it (a W-9 carries a tax id). */ canOpen: boolean }
export type PapersRow = PaperFacts & { id: string; name: string; files: PaperFile[] }
/** GET /api/admin/subs/papers. */
export type PapersView = { on: false } | { on: true; today: string; rows: PapersRow[]; block: boolean; canSetBlock: boolean }
