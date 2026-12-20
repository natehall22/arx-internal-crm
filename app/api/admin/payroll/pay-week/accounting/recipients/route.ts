/**
 * "Send approved pay to" (orgs.settings.payrollAccounting): CRM people of this company and/or typed addresses. Payroll admins only.
 *   GET  — the saved list and the active people to pick from.
 *   POST { userIds, emails } — save (validated, company-scoped, audited) through saveAccountingRecipients.
 */
import { NextRequest, NextResponse } from 'next/server'

import { loadAccountingRecipientsView, saveAccountingRecipients } from '@/lib/payroll-accounting-email'
import { requirePayrollAdminApi } from '@/lib/payroll-admin-api'

export const dynamic = 'force-dynamic'

export async function GET() {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  try {
    const view = await loadAccountingRecipientsView(a.admin, a.profile.org_id, a.profile.id)
    if ('error' in view) return NextResponse.json({ error: view.error }, { status: view.status })
    return NextResponse.json(view, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('GET accounting recipients', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const a = await requirePayrollAdminApi()
  if ('error' in a) return a.error
  const body = (await request.json().catch(() => null)) as { userIds?: unknown; emails?: unknown } | null
  try {
    const res = await saveAccountingRecipients(a.admin, { orgId: a.profile.org_id, actorUserId: a.profile.id, userIds: body?.userIds, emails: body?.emails })
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
    return NextResponse.json({ ok: true, ...res.recipients })
  } catch (e) {
    console.error('POST accounting recipients', e)
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }
}
