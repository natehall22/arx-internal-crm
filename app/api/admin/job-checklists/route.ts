import { NextResponse } from 'next/server'

import { jobChecklistsReady, loadJobChecklistTemplates } from '@/lib/job-checklist-db'
import { JOB_CHECKLISTS_SETTINGS_KEY, cleanTemplateItems } from '@/lib/job-checklist'
import { mergeOrgSettings } from '@/lib/org-settings'
import { loadOrgTrades } from '@/lib/org-trades'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { writeAudit } from '@/lib/ai-connector/audit'

export const dynamic = 'force-dynamic'

/**
 * Settings → Jobs & plans → "Job checklists": one checklist template per type of work (the company's trades). A job starts from the
 * templates of its trades; changing a template never changes a job whose checklist was already started. Owners and admins (the same
 * gate as plan templates), this company only.
 */
async function answer(a: Exclude<Awaited<ReturnType<typeof servicePlanRouteAuth>>, Response>) {
  const [ready, trades, templates] = await Promise.all([jobChecklistsReady(a.admin, a.orgId), loadOrgTrades(a.admin, a.orgId), loadJobChecklistTemplates(a.admin, a.orgId)])
  return NextResponse.json({ ready, trades: trades.filter((t) => t.active || templates[t.slug]).map((t) => ({ slug: t.slug, label: t.label })), templates })
}

export async function GET() {
  const a = await servicePlanRouteAuth('templates')
  if (a instanceof Response) return a
  return answer(a)
}

/** PUT { trade, items: [{ label, kind }] } — replaces that trade's template (an empty list removes it). Other trades are untouched. */
export async function PUT(request: Request) {
  const a = await servicePlanRouteAuth('templates')
  if (a instanceof Response) return a
  const body = (await request.json().catch(() => null)) as { trade?: unknown; items?: unknown } | null
  const trades = await loadOrgTrades(a.admin, a.orgId)
  const trade = typeof body?.trade === 'string' ? trades.find((t) => t.slug === body.trade) : undefined
  if (!trade) return NextResponse.json({ error: 'Pick a type of work' }, { status: 400 })
  const clean = cleanTemplateItems(body?.items)
  if (!clean.ok) return NextResponse.json({ error: clean.error }, { status: 400 })
  const { error } = clean.value.length
    ? await mergeOrgSettings(a.admin, a.orgId, { [trade.slug]: clean.value }, { path: [JOB_CHECKLISTS_SETTINGS_KEY] })
    : await mergeOrgSettings(a.admin, a.orgId, {}, { path: [JOB_CHECKLISTS_SETTINGS_KEY], remove: [trade.slug] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  // Who changed which type of work's checklist, and when (the one audit writer; the save already stands, so a failed row is logged).
  await writeAudit(a.admin, { orgId: a.orgId, userId: a.userId, clientId: null, tool: 'job_checklists.save_template', result: 'ok', args: { trade: trade.slug, items: clean.value }, detail: `${trade.label}: ${clean.value.length ? clean.value.map((i) => i.label).join(', ') : 'removed'}` }).catch((e) =>
    console.error('[job-checklists] audit row not written', e instanceof Error ? e.message : e)
  )
  return answer(a)
}
