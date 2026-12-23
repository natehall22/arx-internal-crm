import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { REPORT_EDIT_ROLES } from '@/lib/inspection-report/types'
import { assertRepCanAccessReport, authErrorResponse, fetchReportForOrg, opportunityAccessResponse } from '@/lib/inspection-report/server'
import { rotateReportShareToken } from '@/lib/inspection-report/share-link'

export const dynamic = 'force-dynamic'

/**
 * POST — "Turn off link": the report's public /r link (and every forward of it) stops working at once; a new link is made
 * for the next send or copy. Same people who may send the report. Body `{ token }` = the link the screen shows, so a second
 * tap or a stale tab never turns off a link it hasn't seen (409).
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { profile } = await requireAuthApi()
    if (!REPORT_EDIT_ROLES.has(profile.role)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
    const admin = createServiceClient()
    const report = await fetchReportForOrg(admin, params.id, profile.org_id)
    if (!report) return NextResponse.json({ error: 'Report not found' }, { status: 404 })
    const access = await assertRepCanAccessReport(admin, profile, report)
    if (!access.ok) return opportunityAccessResponse(access)

    const body = (await request.json().catch(() => null)) as { token?: unknown } | null
    if (typeof body?.token !== 'string' || body.token !== report.share_token) {
      return NextResponse.json({ error: 'This link was already turned off. Refresh to see the new one.' }, { status: 409 })
    }
    const r = await rotateReportShareToken(admin, profile.org_id, report.id, report.share_token)
    if (!r.ok) {
      return r.reason === 'changed'
        ? NextResponse.json({ error: 'This link was already turned off. Refresh to see the new one.' }, { status: 409 })
        : NextResponse.json({ error: 'Could not turn off the link. Try again.' }, { status: 500 })
    }
    // The record of who did it, on the deal's history (like a send).
    const { error: noteError } = await admin.from('activities').insert({
      org_id: profile.org_id,
      opportunity_id: report.opportunity_id,
      user_id: profile.id,
      type: 'note',
      body: 'Inspection report link turned off. The link sent before no longer opens; a new link is used from now on.',
    })
    if (noteError) console.error('report link turn off: history note failed', noteError.message)
    return NextResponse.json({ ok: true, shareToken: r.token })
  } catch (err) {
    const auth = authErrorResponse(err)
    if (auth) return auth
    console.error('inspection-report share-link POST:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
