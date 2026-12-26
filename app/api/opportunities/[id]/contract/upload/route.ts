import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { dealHiddenFrom } from '@/lib/category-scope'
import { createContractSlot } from '@/lib/contracts/contract-file'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** POST { filename } - a one-time link to send a signed contract straight to storage. Nothing is recorded until ../ is called with its path. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  if (await dealHiddenFrom(admin, auth.profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (await resolveSalesDocAccessBarred(admin, auth.authUser.id, auth.profile)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { data: deal } = await admin.from('opportunities').select('id').eq('id', params.id).eq('org_id', auth.profile.org_id).maybeSingle()
  if (!deal) return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { filename?: unknown } | null
  const slot = await createContractSlot(admin, auth.profile.org_id, params.id, body?.filename)
  if (!slot.ok) return NextResponse.json({ error: slot.error }, { status: slot.status })
  return NextResponse.json({ bucket: slot.bucket, path: slot.path, token: slot.token, contentType: slot.contentType })
}
