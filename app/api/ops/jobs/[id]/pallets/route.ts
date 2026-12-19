import { NextRequest, NextResponse } from 'next/server'

import { mayLogPallets, parsePalletsUsed } from '@/lib/lot-pallets'
import { writeLotPalletsUsed } from '@/lib/lot-pallets-db'
import { lotWorkGate } from '@/lib/lot-work-access'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

/** PUT { used, note? } — the office records the pallets actually used on a lot job (jobs:edit; a count only, no money). Crews use their phone link instead. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await lotWorkGate(params.id)
  if (!g.ok) return g.res
  const { c } = g
  if (!mayLogPallets({ kind: 'office', canEdit: c.canEdit })) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const parsed = parsePalletsUsed(await req.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  const { data: me } = await orgDb(c.admin, c.orgId).from('users').select('full_name').eq('id', c.userId).maybeSingle()
  const label = (me as { full_name?: string | null } | null)?.full_name?.trim() || 'Office'
  const res = await writeLotPalletsUsed(c.admin, c.orgId, params.id, parsed.value, { userId: c.userId, label })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ ok: true, changed: res.changed })
}
