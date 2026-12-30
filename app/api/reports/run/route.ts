/**
 * POST { template?: string, spec?: ReportSpec-ish, format?: 'json' | 'csv' | 'xlsx', title?: string (the sheet's heading), compare?: true }
 * `compare` adds `previous`: the same report for the earlier period (lib/reporting/compare.ts), for "up or down".
 * Runs a report through lib/reporting/run.ts (org fence + role scope + finance-only fields).
 * CSV and Excel need the reports:export permission.
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canAccessJobBoardFromPermissionNames, canAccessReportsFromPermissionNames } from '@/lib/permissions'
import { getOrgBrand } from '@/lib/org-brand'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { earlierPeriod } from '@/lib/reporting/compare'
import { reportSheet } from '@/lib/reporting/export-sheet'
import { offeredDatasets, offeredTemplates, reportInPlan } from '@/lib/reporting/offered'
import { ReportAccessError, buildReportContext, featureRefusal, resultToCsv, runReport, visibleColumns, withBuilders } from '@/lib/reporting/run'
import { parseSpec } from '@/lib/reporting/report-spec'
import { templateByKey } from '@/lib/reporting/templates'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { createServiceClient } from '@/lib/supabase/service'
import { sheetToXlsx, XLSX_MIME } from '@/lib/xlsx-export'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const perms = await resolveEffectivePermissionNames(admin, profile.id, profile)
  if (!canAccessReportsFromPermissionNames(perms)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const tpl = typeof body?.template === 'string' ? templateByKey(body.template) : undefined
  const parsed = parseSpec(body?.spec ?? tpl?.spec)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const ctx = await withBuilders(admin, await buildReportContext(admin, profile))
  const file = body?.format === 'csv' || body?.format === 'xlsx'
  if (file && !ctx.canExport) return NextResponse.json({ error: 'Not authorized to export reports' }, { status: 403 })

  if (!reportInPlan(ctx, parsed.spec)) {
    const refusal = featureRefusal(ctx, 'That report is part of the full reports, which your company does not have.')
    return NextResponse.json({ error: refusal.message, code: ctx.planUnread ? 'plan_unread' : 'feature_off' }, { status: refusal.status })
  }

  try {
    // Taken before the run, so a rolling earlier period can never reach into the days the report itself read.
    const asOf = new Date()
    const result = await runReport(admin, ctx, parsed.spec)
    const fileName = (tpl?.key ?? parsed.spec.dataset).replace(/[^a-z0-9_-]/gi, '')
    if (body?.format === 'xlsx') {
      // The same result the CSV is made from, so the same rows for the same person.
      const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : tpl?.title ?? fileName
      const sheet = reportSheet(result, parsed.spec, { file: fileName, title, company: (await getOrgBrand(admin, profile.org_id as string)).name }, ctx.timeZone ?? DEFAULT_TIMEZONE)
      return new NextResponse(sheetToXlsx(sheet) as unknown as BodyInit, {
        headers: { 'Content-Type': XLSX_MIME, 'Content-Disposition': `attachment; filename="${fileName}.xlsx"`, 'Cache-Control': 'no-store' },
      })
    }
    if (body?.format === 'csv') {
      return new NextResponse(resultToCsv(result), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${fileName}.csv"`,
          'Cache-Control': 'no-store',
        },
      })
    }
    // The comparison is extra: if it cannot be read, the report still answers, with no up-or-down line.
    const earlier = body?.compare === true && !result.future ? earlierPeriod(parsed.spec, ctx.timeZone ?? DEFAULT_TIMEZONE, asOf) : null
    const previous = earlier
      ? await runReport(admin, ctx, parsed.spec, { bounds: earlier.bounds }).then(
          (p) => ({
            value: p.summary?.value ?? null, records: p.scanned, truncated: p.truncated, from: earlier.from, to: earlier.to, name: earlier.name,
            // Each name's own figure, for up or down beside it in a ranking.
            ...(parsed.spec.groupBy && !parsed.spec.groupBy.startsWith('@') ? { groups: Object.fromEntries(p.rows.map((r) => [String(r.group), Number(r.value) || 0])) } : {}),
          }),
          (e) => { console.error('[reports/run] earlier period failed', e); return null },
        )
      : null
    return NextResponse.json({ spec: parsed.spec, result, previous, canExport: ctx.canExport, finance: ctx.finance })
  } catch (error) {
    if (error instanceof ReportAccessError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error('[reports/run] failed', error)
    return NextResponse.json({ error: 'Could not run the report' }, { status: 500 })
  }
}

/** GET — what this viewer can pick from: templates, datasets (finance-only columns removed), export right. */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const perms = await resolveEffectivePermissionNames(admin, profile.id, profile)
  if (!canAccessReportsFromPermissionNames(perms)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const ctx = await withBuilders(admin, await buildReportContext(admin, profile))
  // Forecast and Labor hours are company-wide: not offered to a closer or a category-limited person (their routes refuse them too).
  const companyWide = seesEveryRecord(recordScopeOf(profile))
  // Datasets of a feature the company switched off (Settings → Features) are not offered (Reports home + Explore);
  // runReport refuses them by the same rule (datasetOffered), so a direct POST or a saved schedule can't run them either.
  const full = ctx.features?.fullReports !== false
  const datasets = offeredDatasets(ctx).map((d) => ({ key: d.key, label: d.label, description: d.description, columns: visibleColumns(ctx, d) }))
  // Starter templates follow the company's industry profile (null = all); Explore still offers every allowed dataset.
  const templates = offeredTemplates(ctx)
  return NextResponse.json({ templates, datasets, canExport: ctx.canExport, finance: ctx.finance, timeZone: ctx.timeZone, weekStartDay: ctx.weekStartDay, forecast: full && ctx.finance && companyWide, full, scope: ctx.scope, role: profile.role ?? null, overview: ctx.overview ?? null, labor: full && !!ctx.features?.timeTracking && canAccessJobBoardFromPermissionNames(perms) && companyWide, payYear: ctx.finance && !!ctx.features?.payroll && isPayWeekEnabled() && isPayrollAdminRole(profile.role) })
}
