import { recordHiddenFrom, visitInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { isCostFile } from '@/lib/files/cost-files'
import { signStoredDocument } from '@/lib/files/stored-document'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { orgDb } from '@/lib/supabase/org-db'

export const runtime = 'nodejs'

/** GET — open one visit photo (a 10-minute signed link). */
export async function GET(_request: Request, { params }: { params: { id: string; photoId: string } }) {
  const ctx = await servicePlanRouteAuth('view')
  if (ctx instanceof Response) return ctx
  if (await recordHiddenFrom(ctx.admin, ctx.profile, params.id, visitInScope)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: photo } = await orgDb(ctx.admin, ctx.orgId)
    .from('photos')
    .select('id, storage_path')
    .eq('id', params.photoId)
    .eq('work_order_id', params.id)
    .is('job_id', null)
    .is('deleted_at', null)
    .maybeSingle()
  const path = (photo as { storage_path?: string } | null)?.storage_path
  if (!path || isCostFile({ storage_path: path })) return NextResponse.json({ error: 'Photo not found' }, { status: 404 })
  const url = await signStoredDocument(ctx.admin, ctx.orgId, path, 600)
  if (!url) return NextResponse.json({ error: 'Could not open the photo' }, { status: 404 })
  return NextResponse.redirect(url)
}
