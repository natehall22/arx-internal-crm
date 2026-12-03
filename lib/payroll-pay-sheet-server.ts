import type { SupabaseClient } from '@supabase/supabase-js'
import { zipSync } from 'fflate'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { getOrgBrand } from '@/lib/org-brand'
import { signedOrgLogoUrl } from '@/lib/org-logo-serve'
import { ymdInZone } from '@/lib/service-plans'
import { buildPaySheet, type PaySheet, type PaySheetColors, paySheetFilename, readPaySheetSettings } from '@/lib/payroll-pay-sheet'
import type { PayWeek } from '@/lib/payroll-pay-week'
import { buildPersonPaySheetPdf, type Logo } from '@/lib/pdf/payroll-person-sheet'

async function loadLogo(admin: SupabaseClient, orgId: string): Promise<Logo> {
  try {
    const url = await signedOrgLogoUrl(admin, orgId)
    if (!url) return null
    const res = await fetch(url)
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return { data: bytes, format: 'PNG' }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { data: bytes, format: 'JPEG' }
    return null // other formats (svg, webp) are not drawn; the company name stands alone
  } catch {
    return null
  }
}

export type RenderedSheet = { filename: string; pdf: Buffer }
export type PaySheetEntry = { userId: string; filename: string; sheet: PaySheet }
export type PaySheetBundle = { companyName: string; colors: PaySheetColors; generatedOn: string; entries: PaySheetEntry[] }

/**
 * THE pay sheet data: one `PaySheet` per person (everyone with something on the check, or one person), built once by `buildPaySheet`.
 * The in-page view reads this as JSON and the PDF is drawn from the same objects, so the two can never show different numbers.
 * "Preview made" is today's date on the company's own clock.
 */
export async function loadPaySheets(admin: SupabaseClient, orgId: string, week: PayWeek, opts: { userId?: string; now?: Date } = {}): Promise<PaySheetBundle> {
  const [brand, { data: org }, tz] = await Promise.all([getOrgBrand(admin, orgId), admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(), loadOrgTimeZone(admin, orgId)])
  const settings = readPaySheetSettings(org?.settings)
  const entries = week.people
    .filter((p) => (opts.userId ? p.userId === opts.userId : p.total > 0 || p.lines.length > 0))
    .map((p) => ({ userId: p.userId, filename: paySheetFilename(p.name, week.period.payDate), sheet: buildPaySheet(week, p, settings) }))
  return { companyName: brand.name, colors: settings.colors, generatedOn: ymdInZone(opts.now ?? new Date(), tz), entries }
}

/** The week's pay sheets as PDFs. An open week renders as a PREVIEW. */
export async function renderPaySheets(admin: SupabaseClient, orgId: string, week: PayWeek, opts: { userId?: string; now?: Date } = {}): Promise<RenderedSheet[]> {
  const [bundle, logo] = await Promise.all([loadPaySheets(admin, orgId, week, opts), loadLogo(admin, orgId)])
  return bundle.entries.map((e) => ({ filename: e.filename, pdf: buildPersonPaySheetPdf(e.sheet, { companyName: bundle.companyName, colors: bundle.colors, logo, generatedOn: bundle.generatedOn }) }))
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
