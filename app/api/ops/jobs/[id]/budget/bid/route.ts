import { NextResponse } from 'next/server'

import { canSeeFinancials } from '@/lib/financials-access'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { fillBudget, loadCostCodes } from '@/lib/project-tools/budget-db'
import { forbidden, projectToolsAuth, type ProjectToolsCtx } from '@/lib/project-tools/route-auth'
import { bidSections } from '@/lib/trade-bills'
import { loadBidLines } from '@/lib/trade-bills-db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The same people who set the budget by hand, at a company with trade bills. */
async function gate(jobId: string): Promise<{ ok: true; ctx: ProjectToolsCtx } | { ok: false; response: NextResponse }> {
  const auth = await projectToolsAuth(jobId)
  if (!auth.ok) return auth
  const off = await orgFeatureOffResponse(auth.ctx.orgId, 'tradeBills')
  if (off) return { ok: false, response: off }
  return auth.ctx.canSeeMoney && auth.ctx.canEdit ? auth : { ok: false, response: forbidden() }
}

/** GET: the approved bid's sections, with what each costs us when that is known and this person may see it. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await gate(params.id)
  if (!auth.ok) return auth.response
  const { admin, orgId } = auth.ctx
  try {
    const { profile } = await requireAuthApi()
    const withCost = await canSeeFinancials(admin, profile)
    const [lines, codes] = await Promise.all([loadBidLines(admin, orgId, params.id, withCost), loadCostCodes(admin, orgId)])
    return NextResponse.json({ sections: lines ? bidSections(lines, codes) : null, codes: codes.filter((c) => c.active), withCost })
  } catch (e) {
    console.error('[budget bid GET]', params.id, e)
    return NextResponse.json({ error: 'Could not read the bid. Try again.' }, { status: 500 })
  }
}

/** POST { lines: [{ code, amount }] }: sets those budgets through the one budget writer. The same save twice changes nothing more. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await gate(params.id)
  if (!auth.ok) return auth.response
  if (crossSiteWrite(request)) return forbidden()
  const { admin, orgId, userId } = auth.ctx
  const body = (await request.json().catch(() => null)) as { lines?: unknown } | null
  const r = await fillBudget(admin, { orgId, userId, jobId: params.id }, body?.lines)
  return 'error' in r ? NextResponse.json({ error: r.error }, { status: r.status }) : NextResponse.json({ ok: true, changed: r.changed })
}
