import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { proposalHiddenFrom } from '@/lib/category-scope'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { emailProposal, proposalEmailStatus } from '@/lib/quotes/email-proposal'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
/** Making the PDF and handing it to the mail server. */
export const maxDuration = 60

/** Who may send: exactly who may "Mark as presented or sent" (PATCH /api/proposals/[id]). */
type Caller = { error: NextResponse } | { error?: undefined; admin: ReturnType<typeof createServiceClient>; profile: Awaited<ReturnType<typeof requireAuthApi>>['profile'] & { id: string; org_id: string } }

async function caller(request: Request, proposalId: string): Promise<Caller> {
  if (request.method !== 'GET' && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  if (await resolveSalesDocAccessBarred(admin, auth.authUser.id, auth.profile)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  if (await proposalHiddenFrom(admin, auth.profile, proposalId)) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  return { admin, profile: { ...auth.profile, id: auth.authUser.id } }
}

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const c = await caller(request, params.id)
  if (c.error) return c.error
  const s = await proposalEmailStatus(c.admin, c.profile, params.id)
  return s.ok ? NextResponse.json(s) : NextResponse.json({ error: s.error }, { status: s.status })
}

/** POST { to, message, seen, expiredOk?, withoutPhoto? }: email the PDF. `seen` = the send count GET gave, so one tap is one email. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const c = await caller(request, params.id)
  if (c.error) return c.error
  const body = (await request.json().catch(() => ({}))) as { to?: unknown; message?: unknown; seen?: unknown; expiredOk?: unknown; withoutPhoto?: unknown }
  const r = await emailProposal(c.admin, c.profile, params.id, body ?? {})
  return r.ok ? NextResponse.json({ sent: true }) : NextResponse.json({ error: r.error, ...(r.ask ? { ask: r.ask } : {}), ...(r.already ? { already: true } : {}) }, { status: r.status })
}
