import { NextResponse } from 'next/server'

import { listAudit } from '@/lib/ai-connector/audit'
import { AUDIT_RESULTS, AUDIT_TYPES, auditReportName, auditTypeOf } from '@/lib/ai-connector/audit-words'
import { aiConnectorOwner } from '@/lib/ai-connector/owner-gate'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const PAGE = 50
const UUID = /^[0-9a-f-]{36}$/i

/** GET ?before=<id>&person=<userId>&type=<record type>&result=<ok|denied|error|rate_limited> — the activity log, a page at a time (owners). */
export async function GET(request: Request) {
  const o = await aiConnectorOwner()
  if (o instanceof NextResponse) return o
  const sp = new URL(request.url).searchParams
  const before = Number(sp.get('before'))
  const person = sp.get('person') ?? ''
  const type = sp.get('type') ?? ''
  const result = sp.get('result') ?? ''
  if ((person && !UUID.test(person)) || (type && !AUDIT_TYPES.includes(type)) || (result && !(AUDIT_RESULTS as readonly string[]).includes(result))) return NextResponse.json({ error: 'Unknown filter' }, { status: 400 })
  const admin = createServiceClient()
  const db = orgDb(admin, o.orgId)
  const [found, grants] = await Promise.all([
    listAudit(admin, o.orgId, { limit: PAGE + 1, before: Number.isSafeInteger(before) && before > 0 ? before : undefined, userId: person || undefined, type: type || undefined, result: result || undefined }),
    // Everyone who ever connected an app (ended connections too): the people the log can be about.
    db.from('ai_oauth_grants').select('user_id').order('created_at', { ascending: false }).limit(1000),
  ])
  const rows = found.slice(0, PAGE)
  const connected = Array.from(new Set(((grants.data ?? []) as Array<{ user_id: string }>).map((g) => g.user_id)))
  const ids = Array.from(new Set([...connected, ...rows.map((r) => r.user_id).filter((x): x is string => !!x)]))
  const names = new Map<string, string>()
  if (ids.length) {
    const { data } = await db.from('users').select('id, full_name').in('id', ids)
    for (const u of (data ?? []) as Array<{ id: string; full_name: string | null }>) names.set(u.id, u.full_name ?? 'Unknown')
  }
  return NextResponse.json({
    rows: rows.map((a) => ({ id: a.id, when: a.created_at, person: a.user_id ? names.get(a.user_id) ?? 'Unknown' : null, tool: a.tool, type: auditTypeOf(a.tool), report: auditReportName(a.detail), result: a.result, records: a.record_ids.length })),
    next: found.length > PAGE ? rows[rows.length - 1].id : null,
    people: connected.map((id) => ({ id, name: names.get(id) ?? 'Unknown' })).sort((x, y) => x.name.localeCompare(y.name)),
  })
}
