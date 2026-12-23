/**
 * Company holidays for the Schedule (2026-12-23 review: a job was booked on Christmas Day with no warning). Pure, client-safe.
 *
 * Stored at `orgs.settings.scheduling.holidays` = { off: [federal keys turned off], extra: [{ date, name }] }. Nothing stored =
 * every US federal holiday (the list in lib/door-sale-cancel.ts, the ONE copy), each with its observed weekday when it falls on a
 * weekend. Owners edit it at Settings → Crews & subcontractors. The boards shade these days and ask before a drop lands on one.
 */
import { federalHolidayList, observedDay } from '@/lib/door-sale-cancel'

export type CompanyHolidaySettings = { off: string[]; extra: Array<{ date: string; name: string }> }

const YMD = /^\d{4}-\d{2}-\d{2}$/
export const FEDERAL_HOLIDAY_KEYS = federalHolidayList(2000).map((h) => ({ key: h.key, name: h.name }))
const FEDERAL_KEY_SET = new Set(FEDERAL_HOLIDAY_KEYS.map((h) => h.key))
const FIXED = new Set(['new_year', 'juneteenth', 'independence', 'veterans', 'christmas'])
export const MAX_EXTRA_HOLIDAYS = 60

/** Tolerant read of what is stored (bad entries dropped). */
export function readHolidaySettings(raw: unknown): CompanyHolidaySettings {
  const r = (raw ?? {}) as { off?: unknown; extra?: unknown }
  const off = Array.isArray(r.off) ? r.off.filter((k): k is string => typeof k === 'string' && FEDERAL_KEY_SET.has(k)) : []
  const extra = Array.isArray(r.extra)
    ? r.extra
        .filter((x): x is { date: string; name: string } => !!x && typeof (x as { date?: unknown }).date === 'string' && YMD.test((x as { date: string }).date) && typeof (x as { name?: unknown }).name === 'string')
        .map((x) => ({ date: x.date, name: x.name.trim().slice(0, 60) || 'Company holiday' }))
    : []
  return { off: Array.from(new Set(off)), extra: extra.slice(0, MAX_EXTRA_HOLIDAYS) }
}

/** Strict check for a save: null = not valid. */
export function parseHolidaySettings(input: unknown): CompanyHolidaySettings | null {
  const r = input as { off?: unknown; extra?: unknown } | null
  if (!r || typeof r !== 'object' || !Array.isArray(r.off) || !Array.isArray(r.extra)) return null
  if (r.off.some((k) => typeof k !== 'string' || !FEDERAL_KEY_SET.has(k))) return null
  if (r.extra.length > MAX_EXTRA_HOLIDAYS) return null
  for (const x of r.extra as unknown[]) {
    const e = x as { date?: unknown; name?: unknown } | null
    if (!e || typeof e.date !== 'string' || !YMD.test(e.date) || typeof e.name !== 'string' || !e.name.trim() || e.name.length > 60) return null
  }
  return readHolidaySettings(r)
}

/** Every company holiday between two days (inclusive): day → name. */
export function companyHolidays(settings: CompanyHolidaySettings, from: string, to: string): Record<string, string> {
  const out: Record<string, string> = {}
  const off = new Set(settings.off)
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const h of federalHolidayList(y)) {
      if (off.has(h.key)) continue
      if (h.date >= from && h.date <= to) out[h.date] = h.name
      const obs = FIXED.has(h.key) ? observedDay(h.date) : null
      if (obs && obs >= from && obs <= to && !out[obs]) out[obs] = `${h.name} (observed)`
    }
  }
  for (const e of settings.extra) if (e.date >= from && e.date <= to) out[e.date] = e.name
  return out
}
