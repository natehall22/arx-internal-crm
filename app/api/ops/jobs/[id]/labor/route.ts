import { NextResponse } from 'next/server'

import { loadJobLaborView } from '@/lib/job-labor-db'
import { laborGate } from '@/lib/job-labor-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { isUuid } from '@/lib/uuid'

export const dynamic = 'force-dynamic'

/** GET — the job page's Labor block: who was on the job, hours each, crew hours, estimate, pallets; dollars only with reports:financials. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const g = await laborGate(params.id)
  if (!g.ok) return g.res
  const off = await orgFeatureOffResponse(g.c.orgId, 'jobCosts')
  if (off) return off
  try {
    const view = await loadJobLaborView(g.c.admin, g.c.orgId, params.id, { withMoney: g.c.withMoney })
    return NextResponse.json(view)
  } catch (e) {
    console.error('[job-labor] read failed', e)
    return NextResponse.json({ error: 'Couldn’t load labor hours. Try again.' }, { status: 500 })
  }
}
