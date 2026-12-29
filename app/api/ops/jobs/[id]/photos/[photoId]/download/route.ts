import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { isCostFile } from '@/lib/files/cost-files'
import { signStoredDocument } from '@/lib/files/stored-document'

export const runtime = 'nodejs'

export async function GET(
  request: Request,
  { params }: { params: { id: string; photoId: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const supabase = createServiceClient()

    // ?original=1: the claim-evidence original of an insurance job's photo (evidence downloads only; every screen uses the display copy).
    const wantOriginal = new URL(request.url).searchParams.get('original') === '1'
    const load = (cols: string) =>
      supabase.from('photos').select(cols).eq('id', params.photoId).eq('job_id', params.id).eq('org_id', profile.org_id).is('deleted_at', null).single()
    let { data: photoRow, error: photoErr } = await load(wantOriginal ? 'id, storage_path, original_path' : 'id, storage_path')
    // original_path column not applied yet: the display copy is all there is.
    if (photoErr && wantOriginal && /original_path/i.test(photoErr.message || '')) ({ data: photoRow, error: photoErr } = await load('id, storage_path'))
    const photo = photoRow as unknown as { storage_path: string | null; original_path?: string | null } | null
    if (wantOriginal && photo && !photo.original_path) return NextResponse.json({ error: 'This photo has no separate original file.' }, { status: 404 })
    if (wantOriginal && photo?.original_path) photo.storage_path = photo.original_path

    // A photo row is not proof of what its path is: never a supplier cost file.
    if (!photo?.storage_path || isCostFile(photo)) {
      return NextResponse.json({ error: 'Photo not found' }, { status: 404 })
    }

    // The shared signer: this company's folder only, and never a trade partner's papers (a row's storage_path can be edited).
    const url = await signStoredDocument(supabase, profile.org_id, photo.storage_path, 60 * 10)
    if (!url) return NextResponse.json({ error: 'Could not open the photo' }, { status: 404 })
    return NextResponse.redirect(url)
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to open photo' },
      { status: 500 }
    )
  }
}
