import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { signStoredDocument } from '@/lib/files/stored-document'

export const runtime = 'nodejs'

export async function GET(
  _request: Request,
  { params }: { params: { id: string; documentId: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const supabase = createServiceClient()

    const { data: document } = await supabase
      .from('documents')
      .select('id, storage_path')
      .eq('id', params.documentId)
      .eq('job_id', params.id)
      .eq('org_id', profile.org_id)
      .is('deleted_at', null)
      .single()

    if (!document?.storage_path) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 })
    }

    const url = await signStoredDocument(supabase, profile.org_id, document.storage_path, 60 * 10)
    if (!url) return NextResponse.json({ error: 'Could not open this document' }, { status: 404 })
    return NextResponse.redirect(url)
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to open document' },
      { status: 500 }
    )
  }
}
