import { NextResponse } from 'next/server'

import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { findCustomerDocument } from '@/lib/customer-documents'
import { maySeeCustomerCostFiles } from '@/lib/cost-file-access'
import { signStoredDocument } from '@/lib/files/stored-document'
import { threadAuth } from '@/lib/threads/api'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PRIVATE = { 'Cache-Control': 'private, no-store, max-age=0' }

/** GET — 302 to a 10-minute signed link for one customer-level document, served as a download (Content-Disposition:
 * attachment), never rendered inline from storage. Anything not allowed or not there is a 404. */
export async function GET(_request: Request, { params }: { params: { id: string; documentId: string } }) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404, headers: PRIVATE })
  const access = await resolveCustomerAccess(ctx.admin, ctx.viewer, params.id)
  if (!access?.read || !access.documents) return notFound()
  const doc = await findCustomerDocument(ctx.admin, ctx.viewer.orgId, params.id, params.documentId, access.own, () => maySeeCustomerCostFiles(ctx.admin, ctx.profile))
  if (!doc) return notFound()
  const url = await signStoredDocument(ctx.admin, ctx.viewer.orgId, doc.storage_path, 60 * 10, { download: true })
  if (!url) return notFound()
  return NextResponse.redirect(url, { status: 302, headers: PRIVATE })
}
