import { NextRequest, NextResponse } from 'next/server'

import { isLeaderboardScope, type LeaderboardScope } from '@/lib/dashboard-member-scope'
import { loadPersonPage } from '@/lib/sisu-person'
import { sisuRouteAuth } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 })

/**
 * A person's Sisu page. Same door as /api/sisu/badges (signed in, no sub login, Sisu on); someone from another company
 * is the same 404 as nobody. `scope` and `metric=points` mirror the board it was opened from.
 */
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await sisuRouteAuth({ contests: false })
  if (ctx instanceof NextResponse) return ctx
  if (!UUID_RE.test(params.id)) return notFound()
  const scope = request.nextUrl.searchParams.get('scope')
  if (scope != null && !isLeaderboardScope(scope)) return NextResponse.json({ error: 'Invalid scope' }, { status: 400 })
  try {
    const page = await loadPersonPage(ctx.admin, ctx.orgId, ctx.actor, params.id, {
      scope: scope as LeaderboardScope | null,
      points: request.nextUrl.searchParams.get('metric') === 'points',
    })
    return page ? NextResponse.json(page, { headers: { 'cache-control': 'no-store' } }) : notFound()
  } catch (error) {
    console.error('GET /api/sisu/people/[id]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
