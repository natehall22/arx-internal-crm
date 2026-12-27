import type { StatTile } from '@/components/ui/stat-tiles'

/**
 * The Time (office pay-week list) ticker, counted from the very people the list below shows for the pay week on screen. These are points
 * in time for a week that may still be open, so there is deliberately NO change line: an unfinished pay week set against a finished one
 * would be a half week against a whole one. Hours are time, not dollars (no pay rates here).
 */
export type TimePerson = { paidSeconds: number; payrollHours: number | null; regularHours: number; overtimeHours: number; warnings: ReadonlyArray<{ code: string }> }

export const TIME_SHOW = ['look', 'nopayroll'] as const
export type TimeShow = (typeof TIME_SHOW)[number]
export function timeShowFromParam(v: string | null | undefined): TimeShow | null {
  return (TIME_SHOW as readonly string[]).includes(v ?? '') ? (v as TimeShow) : null
}

/** Payroll's hours do not match the clock (a typed hours box can disagree). */
const payrollOff = (p: TimePerson) => p.payrollHours !== null && Math.abs(p.payrollHours - (p.regularHours + p.overtimeHours)) > 0.01
export const notInPayroll = (p: TimePerson) => p.payrollHours === null && p.paidSeconds > 0
/** The list's own "needs a look first" flag (a shift the system stopped or an entry marked for review), or payroll disagreeing with the clock. */
export const needsLook = (p: TimePerson) => p.warnings.some((w) => w.code === 'needs_review') || payrollOff(p)

export function timeMatches(p: TimePerson, show: TimeShow | null): boolean {
  return show === 'look' ? needsLook(p) : show === 'nopayroll' ? notInPayroll(p) : true
}

/** `weekLabel` = the week on screen ("Dec 1 – Dec 7"), so paging back never reads "this pay week". */
export function timeTiles(people: readonly TimePerson[] | null, base = '/admin/time', weekLabel = 'this pay week'): StatTile[] {
  const n = (f: (p: TimePerson) => boolean) => (people ? people.filter(f).length : null)
  const hours = people ? Math.round((people.reduce((s, p) => s + p.paidSeconds, 0) / 3600) * 10) / 10 : null
  const looks = n(needsLook)
  return [
    { key: 'hours', label: 'Paid hours', value: hours === null ? null : `${hours.toLocaleString('en-US')} h`, hint: weekLabel },
    { key: 'people', label: 'People with time', value: people ? people.length : null },
    { key: 'look', label: 'Needs a look', value: looks, hint: 'flagged, or payroll differs', tone: looks ? 'warn' : undefined, href: `${base}?show=look` },
    { key: 'nopayroll', label: 'Not in payroll yet', value: n(notInPayroll), tone: n(notInPayroll) ? 'warn' : undefined, phoneOrder: -1, href: `${base}?show=nopayroll` },
  ]
}
