import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { isCostFile } from '@/lib/files/cost-files'
import { FILES_BUCKET } from '@/lib/files/storage'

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

    const { data: signedUrlData, error: signedUrlError } = await supabase.storage
      .from(FILES_BUCKET)
      .createSignedUrl(photo.storage_path, 60 * 10)

    if (signedUrlError || !signedUrlData?.signedUrl) {
      return NextResponse.json(
        { error: signedUrlError?.message || 'Could not create photo download link' },
        { status: 500 }
      )
    }

    return NextResponse.redirect(signedUrlData.signedUrl)
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to open photo' },
      { status: 500 }
    )
  }
}
