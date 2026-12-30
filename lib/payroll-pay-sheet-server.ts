import type { SupabaseClient } from '@supabase/supabase-js'
import { zipSync } from 'fflate'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { getOrgBrand } from '@/lib/org-brand'
import { loadLogo } from '@/lib/payroll-pay-look'
import { ymdInZone } from '@/lib/service-plans'
import { buildPaySheet, type PaySheet, type PaySheetColors, paySheetFilename, readPaySheetSettings } from '@/lib/payroll-pay-sheet'
import type { PayWeek } from '@/lib/payroll-pay-week'
import { paidAsOn } from '@/lib/paid-as'
import { loadPaidAsOrNone } from '@/lib/paid-as-db'
import { buildPersonPaySheetPdf, type Logo } from '@/lib/pdf/payroll-person-sheet'

export type RenderedSheet = { filename: string; pdf: Buffer; userId?: string; /** What the sheet says about tax, for the email it goes with. */ taxLine?: string }
export type PaySheetEntry = { userId: string; filename: string; sheet: PaySheet }
export type PaySheetBundle = { companyName: string; colors: PaySheetColors; generatedOn: string; entries: PaySheetEntry[] }

/**
 * THE pay sheet data: one `PaySheet` per person (everyone with something on the check, or one person), built once by `buildPaySheet`.
 * The in-page view reads this as JSON and the PDF is drawn from the same objects, so the two can never show different numbers.
 * "Preview made" is today's date on the company's own clock.
 */
export async function loadPaySheets(admin: SupabaseClient, orgId: string, week: PayWeek, opts: { userId?: string; now?: Date; employeeCopy?: boolean } = {}): Promise<PaySheetBundle> {
  const [brand, { data: org }, tz, paidAs] = await Promise.all([getOrgBrand(admin, orgId), admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(), loadOrgTimeZone(admin, orgId), loadPaidAsOrNone(admin, orgId, opts.userId)])
  const settings = readPaySheetSettings(org?.settings)
  const entries = week.people
    .filter((p) => (opts.userId ? p.userId === opts.userId : p.total > 0 || p.lines.length > 0))
    .map((p) => ({ userId: p.userId, filename: paySheetFilename(p.name, week.period.payDate), sheet: buildPaySheet(week, p, settings, { employeeCopy: opts.employeeCopy, paidAs: paidAsOn(paidAs.byUser.get(p.userId), week.period.weekEnding) }) }))
  return { companyName: brand.name, colors: settings.colors, generatedOn: ymdInZone(opts.now ?? new Date(), tz), entries }
}

/** The week's pay sheets as PDFs. An open week renders as a PREVIEW. */
/** `employeeCopy`: the copy that leaves the CRM in a person's own inbox (pay preview): see buildPaySheet. */
export async function renderPaySheets(admin: SupabaseClient, orgId: string, week: PayWeek, opts: { userId?: string; now?: Date; employeeCopy?: boolean } = {}): Promise<RenderedSheet[]> {
  const [bundle, logo] = await Promise.all([loadPaySheets(admin, orgId, week, opts), loadLogo(admin, orgId)])
  return bundle.entries.map((e) => ({ userId: e.userId, filename: e.filename, ...(e.sheet.taxLine ? { taxLine: e.sheet.taxLine } : {}), pdf: buildPersonPaySheetPdf(e.sheet, { companyName: bundle.companyName, colors: bundle.colors, logo, generatedOn: bundle.generatedOn }) }))
}

export function zipSheets(sheets: RenderedSheet[]): Uint8Array {
  const files: Record<string, Uint8Array> = {}
  for (const s of sheets) {
    let name = s.filename
    for (let i = 2; files[name]; i++) name = s.filename.replace(/\.pdf$/, `_${i}.pdf`) // two people with one name
    files[name] = new Uint8Array(s.pdf)
  }
  return zipSync(files, { level: 0 })
}
