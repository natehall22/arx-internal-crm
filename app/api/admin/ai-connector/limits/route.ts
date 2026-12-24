import { NextResponse } from 'next/server'

import { writeAudit } from '@/lib/ai-connector/audit'
import { DAILY_RECORD_CAP } from '@/lib/ai-connector/config'
import { aiConnectorOwner } from '@/lib/ai-connector/owner-gate'
import { loadRecordCap, readRecordCap } from '@/lib/ai-connector/record-cap'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** GET — the daily limit of different customer records per connection, and the range an owner may pick from. */
export async function GET() {
  const o = await aiConnectorOwner()
  if (o instanceof NextResponse) return o
  return NextResponse.json({ dailyRecordCap: await loadRecordCap(createServiceClient(), o.orgId), ...DAILY_RECORD_CAP })
}

/** PATCH { dailyRecordCap } — owners. */
export async function PATCH(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const o = await aiConnectorOwner()
  if (o instanceof NextResponse) return o
  const cap = ((await request.json().catch(() => null)) as { dailyRecordCap?: unknown } | null)?.dailyRecordCap
  if (typeof cap !== 'number' || readRecordCap(cap) !== cap) return NextResponse.json({ error: `Pick a whole number from ${DAILY_RECORD_CAP.min} to ${DAILY_RECORD_CAP.max.toLocaleString('en-US')}.` }, { status: 400 })
  const admin = createServiceClient()
  const { error } = await mergeOrgSettings(admin, o.orgId, { dailyRecordCap: cap }, { path: ['aiConnector'] })
  if (error) return NextResponse.json({ error }, { status: 400 })
  await writeAudit(admin, { orgId: o.orgId, userId: o.userId, clientId: null, tool: 'settings.daily_record_cap', result: 'ok', detail: String(cap) }).catch(() => undefined)
  return NextResponse.json({ dailyRecordCap: cap })
}
