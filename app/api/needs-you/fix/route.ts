/**
 * GET /api/needs-you/fix — read-only; the "Fix it" highlight asks on arrival and again after each save.
 * `?job=<id>`: what is still wrong on this job for the caller (lib/needs-fix-server.ts); 403 = not theirs to see.
 * `?row=<key>&at=<spots>`: which of those spots are still on the caller's own Needs you list (lib/today-needs-server.ts).
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadJobFixState } from '@/lib/needs-fix-server'
import { spotsOfHref } from '@/lib/needs-target'
import { trackFailedReads, watchReads } from '@/lib/read-watch'
import { loadTodayNeeds, loadTodayViewer } from '@/lib/today-needs-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const unchecked = () => NextResponse.json({ error: 'Could not check' }, { status: 503 })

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
      const { viewer, failed } = await loadTodayViewer(admin, ctx.authUser.id, ctx.profile as never)
      const { needs } = await loadTodayNeeds(admin, ctx.authUser.id, ctx.profile as never, viewer, { viewerFailed: failed }, row)
      const listed = [...needs.rows, ...needs.upcoming].find((r) => r.key === row)
      const href = listed?.action?.href ?? listed?.href
      const spots = href ? spotsOfHref(href) : []
      const open = asked.filter((t) => spots.includes(t))
      // Anything missing while a read failed is "couldn't check", never "fixed".
      if (needs.partial && open.length < asked.length) return unchecked()
      return NextResponse.json({ open, checked: asked })
    } catch (e) {
      console.error('GET /api/needs-you/fix row', e)
      return unchecked()
    }
  }
  const job = req.nextUrl.searchParams.get('job') ?? ''
  if (!UUID.test(job)) return NextResponse.json({ error: 'Which job?' }, { status: 400 })
  try {
    const watch = watchReads(createServiceClient())
    const { value: state, failed } = await trackFailedReads(() => loadJobFixState(watch.client, ctx.authUser.id, ctx.profile as never, job, new Date(), req.nextUrl.searchParams.get('fix')))
    if ((failed || watch.failed()) && (!state || state.open.length < state.checked.length)) return unchecked()
    if (!state) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(state)
  } catch (e) {
    console.error('GET /api/needs-you/fix', e)
    return unchecked()
  }
}
