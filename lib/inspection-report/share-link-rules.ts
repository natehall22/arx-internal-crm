/**
 * Pure rules for the public inspection report link (client-safe). Server parts: lib/inspection-report/share-link.ts.
 */
export const REPORT_LINK_SETTINGS_KEY = 'reportLinks'

/** Choices the owner picks from (months). null = links never run out. */
export const REPORT_LINK_EXPIRY_CHOICES = [3, 6, 12, 24] as const

export type ReportLinkSettings = { expiryMonths: number | null }

export const SHARE_TOKEN_RE = /^[a-f0-9]{48,80}$/i

export function readReportLinkSettings(stored: unknown): ReportLinkSettings {
  const obj = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {}
  const raw = obj[REPORT_LINK_SETTINGS_KEY]
  const t = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const m = t.expiryMonths
  return { expiryMonths: typeof m === 'number' && (REPORT_LINK_EXPIRY_CHOICES as readonly number[]).includes(m) ? m : null }
}

/** An owner's save `{ expiryMonths: 12 | null }` → the value to store, or why not. */
export function parseReportLinkPatch(body: unknown): { set: ReportLinkSettings } | { error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  if (!('expiryMonths' in b)) return { error: 'Nothing to save' }
  const m = b.expiryMonths
  if (m === null) return { set: { expiryMonths: null } }
  if (typeof m === 'number' && (REPORT_LINK_EXPIRY_CHOICES as readonly number[]).includes(m)) return { set: { expiryMonths: m } }
  return { error: `Pick never or ${REPORT_LINK_EXPIRY_CHOICES.join(', ')} months` }
}

export type DatedReport = { last_sent_at?: string | null; pdf_generated_at?: string | null; created_at?: string | null }

/** Has this report's link run out under the company's setting? Months are calendar months from the last send. */
export function reportLinkExpired(report: DatedReport, settings: ReportLinkSettings, now: Date = new Date()): boolean {
  if (settings.expiryMonths == null) return false
  const from = report.last_sent_at ?? report.pdf_generated_at ?? report.created_at
  const t = from ? Date.parse(from) : NaN
  if (!Number.isFinite(t)) return false
  const until = new Date(t)
  until.setUTCMonth(until.getUTCMonth() + settings.expiryMonths)
  return now.getTime() > until.getTime()
}

