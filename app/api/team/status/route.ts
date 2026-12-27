import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { loadTeamBoard } from '@/lib/team-board'

export const dynamic = 'force-dynamic'

/** The Team page's live lines, re-read on the shared once-a-minute poll. Same cuts per viewer as the page (lib/team-board.ts). */
export async function GET() {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const board = await loadTeamBoard(createServiceClient(), auth.profile, auth.authUser.id)
    if (!board) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // Part of it could not be read: an error, so the screen keeps what it has instead of blanking cards.
    if (board.failed) return NextResponse.json({ error: 'Could not load' }, { status: 500 })
    return NextResponse.json(board, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    console.error('team status refresh failed', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
