import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { photosInSavedPdf, REPORT_BUCKET, REPORT_PHOTO_RETENTION_DAYS } from '@/lib/inspection-report/types'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { verifyCronSecret } from '@/lib/cron-auth'
import { sweepAbandonedPapers } from '@/lib/trade-papers-db'

// Storage control for roof reports: 30 days after a report was last touched, the originals of photos that are in its saved PDF go. The
// roof report is the only place inspection photos live, so a photo that is not certainly in a stored PDF is never deleted, however old.
const MAX_PHOTOS_A_NIGHT = 500

type Report = { id: string; doc: unknown; doc_updated_at: string | null; pdf_storage_path: string; pdf_photo_count: number | null }
type Photo = { id: string; report_id: string; storage_path: string; created_at: string }

export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'cleanup-report-photos')
  if (authFailure) return authFailure

  const admin = createServiceClient()
  const cutoff = new Date(Date.now() - REPORT_PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString()
  let photos: { deleted: number; reports: number } | null = null
  try {
    // Every photo old enough, then its report if that is idle and has a PDF. Photos that must stay can never crowd the others out.
    const old = await fetchSupabaseAllPages<Photo>((from, to) =>
      // org-scope-ok: the nightly job runs for every company; each photo is judged by its own report
      admin.from('inspection_report_photos').select('id, report_id, storage_path, created_at').lt('created_at', cutoff).order('id').range(from, to)
    )
    const byReport = new Map<string, Photo[]>()
    for (const p of old) byReport.set(p.report_id, [...(byReport.get(p.report_id) ?? []), p])
    const idle = await selectIn<Report>(Array.from(byReport.keys()), (ids) =>
      // org-scope-ok: the reports of the photos read above
      admin.from('inspection_reports').select('id, doc, doc_updated_at, pdf_storage_path, pdf_photo_count').in('id', ids).not('pdf_storage_path', 'is', null).lt('updated_at', cutoff)
    )

    let deleted = 0
    let reports = 0
    for (const report of idle) {
      const go = photosInSavedPdf(report, byReport.get(report.id) ?? []).slice(0, MAX_PHOTOS_A_NIGHT - deleted)
      if (go.length === 0) continue
      // The path on the row is not proof: the file itself has to be there.
      const cut = report.pdf_storage_path.lastIndexOf('/')
      const name = report.pdf_storage_path.slice(cut + 1)
      const { data: files, error: listError } = await admin.storage.from(REPORT_BUCKET).list(report.pdf_storage_path.slice(0, cut), { search: name, limit: 10 })
      if (listError || !files?.some((f) => f.name === name)) {
        console.error('cleanup-report-photos: saved PDF not found, photos kept', report.id, listError)
        continue
      }
      const { error: storageError } = await admin.storage.from(REPORT_BUCKET).remove(go.map((p) => p.storage_path))
      if (storageError) {
        // The rows stay with the files; the next night tries again.
        console.error('cleanup-report-photos: storage remove error', report.id, storageError)
        continue
      }
      // org-scope-ok: ids come from this report's own photos, read above
      const { error: deleteError } = await admin.from('inspection_report_photos').delete().in('id', go.map((p) => p.id))
      if (deleteError) throw new Error(deleteError.message)
      deleted += go.length
      reports++
      if (deleted >= MAX_PHOTOS_A_NIGHT) break
    }
    photos = { deleted, reports }
  } catch (err) {
    console.error('cleanup-report-photos:', err)
  }
  // Trade partner papers whose upload never finished. Its own try: a failure in one half never skips the other, and either one ends in a 500.
  let abandonedPapers: number | null = null
  try {
    abandonedPapers = await sweepAbandonedPapers(admin)
  } catch (err) {
    console.error('cleanup-report-photos: papers', err)
  }
  if (!photos || abandonedPapers === null) return NextResponse.json({ error: 'Internal server error', ...photos, abandonedPapers }, { status: 500 })
  return NextResponse.json({ ...photos, abandonedPapers })
}
