import { NextResponse } from 'next/server'

import { endAllConnections } from '@/lib/ai-connector/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * POST — called by the reset-password page right after the new password is saved (the browser saves it at Supabase Auth directly):
 * every AI app this person had connected is disconnected at once. Whoever connected one while they had the account loses it.
 * The caller proves who they are with the reset link's own access token; it can only ever end the caller's OWN connections.
 */
export async function POST(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S{20,4096})$/i)?.[1]
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createServiceClient()
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // org-scope-ok: the person's own row, by the id their verified token names; it says which company they are in
  const { data: row, error: readError } = await admin.from('users').select('id, org_id').eq('id', data.user.id).maybeSingle()
  if (readError) return NextResponse.json({ error: 'Try again' }, { status: 503 })
  const me = row as { id: string; org_id: string | null } | null
  if (!me?.org_id) return NextResponse.json({ ok: true })
  if (!(await endAllConnections(admin, me.org_id, me.id, 'password_changed'))) return NextResponse.json({ error: 'Try again' }, { status: 503 })
  return NextResponse.json({ ok: true })
}
