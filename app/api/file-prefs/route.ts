import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { FILE_TABS } from '@/lib/customer-file/access'
import { createServiceClient } from '@/lib/supabase/service'

/** Remember per person which Customer File sections are open (users.ui_prefs.fileSections; ui_prefs already exists, so nothing to migrate). */
export async function POST(request: Request) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = await request.json().catch(() => ({}))
  const list = body?.fileSections
  if (!Array.isArray(list) || list.length > FILE_TABS.length || !list.every((t) => typeof t === 'string' && (FILE_TABS as readonly string[]).includes(t) && t !== 'notes')) return NextResponse.json({ error: 'Bad sections' }, { status: 400 })
  const admin = createServiceClient()
  const prefs = { ...((profile as { ui_prefs?: Record<string, unknown> | null }).ui_prefs ?? {}), fileSections: Array.from(new Set(list as string[])) }
  const { error } = await admin.from('users').update({ ui_prefs: prefs }).eq('id', profile.id)
  return error ? NextResponse.json({ ok: false }) : NextResponse.json({ ok: true })
}
