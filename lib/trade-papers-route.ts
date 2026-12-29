/** Shared door for the trade partner papers routes: signed in, same site for a write. The permission check is inside each action. */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'
import type { PapersActor, PapersFail } from '@/lib/trade-papers-db'

export async function papersRequest(request?: Request) {
  let profile: PapersActor
  try {
    profile = (await requireAuthApi()).profile as PapersActor
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (request && crossSiteWrite(request as never)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = request && request.method !== 'DELETE' ? ((await request.json().catch(() => null)) as Record<string, unknown> | null) : null
  return { admin: createServiceClient(), actor: profile, body }
}

export const papersAnswer = (r: PapersFail | ({ ok: true } & Record<string, unknown>)) => (r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status }))
