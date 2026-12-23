/**
 * The public inspection report link `/r/<share_token>` (security audit M3): when it opens, and how staff turn it off.
 *
 * - Host fence: a link opens only on its own company's web address (or the legacy shared address), like /m, /s and /pay.
 * - Turn off: staff replace the token (`rotateReportShareToken`). The link already sent, and every forward of it, stops
 *   working at once; the next send or copy uses the new link. No column, no migration.
 * - Expiry: optional company setting `orgs.settings.reportLinks.expiryMonths` (null = never, the default, so links already
 *   sent keep working). Counted from the report's last send (else its PDF, else its creation). Read at open time: an owner
 *   who lengthens the setting re-opens links that had run out (an owner's deliberate choice; nothing else revives one).
 *
 * Server parts here (pure rules: share-link-rules.ts); the page (`app/r/[token]/page.tsx`) and the route (`/api/inspection-reports/[id]/share-link`) use them.
 */
import { randomBytes } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { fenceAllowsOrg, type CompanyFence } from '@/lib/company-host'
import { readReportLinkSettings, reportLinkExpired, type DatedReport, type ReportLinkSettings } from '@/lib/inspection-report/share-link-rules'
import { orgDb } from '@/lib/supabase/org-db'

export { REPORT_LINK_SETTINGS_KEY, REPORT_LINK_EXPIRY_CHOICES, SHARE_TOKEN_RE, parseReportLinkPatch, readReportLinkSettings, reportLinkExpired, type ReportLinkSettings } from '@/lib/inspection-report/share-link-rules'

/** A new link token: 64 hex characters, the same shape the table's default makes. */
export function newShareToken(): string {
  return randomBytes(32).toString('hex')
}

/** May this report's link open on this request? Host fence first, then the company's expiry. */
export function reportLinkOpens(report: DatedReport & { org_id: string | null }, fence: CompanyFence, settings: ReportLinkSettings, now: Date = new Date()): boolean {
  if (!fenceAllowsOrg(fence, report.org_id)) return false
  return !reportLinkExpired(report, settings, now)
}

/** The company's report link settings (any read error = the default: never expire, so a sent link is never cut off by a blip). */
export async function loadReportLinkSettings(admin: SupabaseClient, orgId: string): Promise<ReportLinkSettings> {
  const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (error) {
    console.error('report link settings read failed (links stay open)', error.message)
    return { expiryMonths: null }
  }
  return readReportLinkSettings((data as { settings?: unknown } | null)?.settings)
}

/**
 * Turn off a report's link: replace its token, only while it still holds the token the caller saw (a second tap or another
 * tab answers `changed`, never makes a third link). The caller has already checked who may (route).
 */
export async function rotateReportShareToken(
  admin: SupabaseClient,
  orgId: string,
  reportId: string,
  currentToken: string
): Promise<{ ok: true; token: string } | { ok: false; reason: 'changed' | 'error' }> {
  const token = newShareToken()
  const { data, error } = await orgDb(admin, orgId)
    .from('inspection_reports')
    .update({ share_token: token })
    .eq('id', reportId)
    .eq('share_token', currentToken)
    .select('id')
  if (error) {
    console.error('report link turn off failed', error.message)
    return { ok: false, reason: 'error' }
  }
  if (!data || (data as unknown[]).length === 0) return { ok: false, reason: 'changed' }
  return { ok: true, token }
}
