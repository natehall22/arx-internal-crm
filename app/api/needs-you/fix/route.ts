/**
 * GET /api/needs-you/fix — read-only; the "Fix it" highlight asks on arrival and again after each save.
 * `?job=<id>`: what is still wrong on this job for the caller (lib/needs-fix-server.ts); 403 = not theirs to see.
 * `?row=<key>&at=<spots>`: which of those spots are still on the caller's own Needs you list (lib/today-needs-server.ts).
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { resolveTodayViewer } from '@/lib/needs-doing'
import { loadJobFixState } from '@/lib/needs-fix-server'
import { spotsOfHref } from '@/lib/needs-target'
import { loadTodayNeeds } from '@/lib/today-needs-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req: NextRequest) {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const row = req.nextUrl.searchParams.get('row')
  if (row) {
    // A Needs you row's spot: is it still on THIS viewer's list, built by the same code and gates as Today?
    const asked = (req.nextUrl.searchParams.get('at') ?? '').split(' ').filter(Boolean)
    if (row.length > 200 || asked.length === 0 || asked.length > 100) return NextResponse.json({ error: 'Which row?' }, { status: 400 })
    try {
      const admin = createServiceClient()
      const viewer = await resolveTodayViewer(admin, ctx.authUser.id, ctx.profile as never)
      const { needs } = await loadTodayNeeds(admin, ctx.authUser.id, ctx.profile as never, viewer)
      const listed = [...needs.rows, ...needs.upcoming].find((r) => r.key === row)
      // A list that could not be read is never "fixed".
      if (!listed && needs.partial) return NextResponse.json({ error: 'Could not check' }, { status: 500 })
      const open = listed?.action ? spotsOfHref(listed.action.href) : []
      return NextResponse.json({ open: asked.filter((t) => open.includes(t)), checked: asked })
    } catch (e) {
      console.error('GET /api/needs-you/fix row', e)
      return NextResponse.json({ error: 'Could not check' }, { status: 500 })
    }
  }
  const job = req.nextUrl.searchParams.get('job') ?? ''
  if (!UUID.test(job)) return NextResponse.json({ error: 'Which job?' }, { status: 400 })
  try {
    const state = await loadJobFixState(createServiceClient(), ctx.authUser.id, ctx.profile as never, job)
    if (!state) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(state)
  } catch (e) {
    console.error('GET /api/needs-you/fix', e)
    return NextResponse.json({ error: 'Could not check' }, { status: 500 })
  }
}
