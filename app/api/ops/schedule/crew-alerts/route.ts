import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { staffAssignRefusal } from '@/lib/install-schedule-assign'
import { sendCrewMoveAlerts, type MovedFrom } from '@/lib/schedule-crew-alerts'
import { isYmd, ymdInZone } from '@/lib/service-plans'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const ID = /^[0-9a-f-]{36}$/i

/**
 * POST /api/ops/schedule/crew-alerts { moves: [{ workOrderId, fromCrew, fromDay }] }: sent by the Schedule board after a move
 * (or its Undo) has landed through the existing writers. The crew leads whose today / tomorrow changed get one bell row and one
 * push for the batch (lib/schedule-crew-alerts.ts). Same door as the assign writer (jobs:edit); rows are read again here,
 * this company's only. Never fails the move: the board fires it and moves on.
 */
export async function POST(request: Request) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const refused = await staffAssignRefusal(admin, { userId: ctx.authUser.id, profile: ctx.profile as never })
  if (refused) return NextResponse.json(refused.body, { status: refused.status })
  const body = (await request.json().catch(() => null)) as { moves?: unknown } | null
  const moves: MovedFrom[] = (Array.isArray(body?.moves) ? body.moves : [])
    .slice(0, 100)
    .flatMap((m: unknown) => {
      const x = (m ?? {}) as Record<string, unknown>
      if (typeof x.workOrderId !== 'string' || !ID.test(x.workOrderId)) return []
      return [{ workOrderId: x.workOrderId, fromCrew: typeof x.fromCrew === 'string' && ID.test(x.fromCrew) ? x.fromCrew : null, fromDay: isYmd(x.fromDay) ? x.fromDay : null }]
    })
  if (!moves.length) return NextResponse.json({ sent: 0 })
  const today = ymdInZone(new Date(), await loadOrgTimeZone(admin, ctx.profile.org_id))
  return NextResponse.json(await sendCrewMoveAlerts(admin, ctx.profile.org_id, ctx.authUser.id, moves, today))
}
