'use client'

/**
 * The roof report builder, phone first. Add every photo at once; they wait in "To sort", grouped by when they were taken; one tap
 * puts a group on a side. Star the ones that get a full page (the rest go in a small-photo appendix). Words are given to many
 * photos at once. No photo leaves the count: what is not sorted is always said. Saved as it goes; uploads retry by themselves.
 * The rules live in lib/inspection-report (sorting, autosave, types); the colors are the company's look.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import PhotoTile, { DRAG_TYPE, StarIcon, type PhotoState } from '@/components/inspection-report/PhotoTile'
import ReportDetails from '@/components/inspection-report/ReportDetails'
import SendSheet from '@/components/inspection-report/SendSheet'
import WordsSheet from '@/components/inspection-report/WordsSheet'
import PhotoLightbox from '@/components/PhotoLightbox'
import { Button, Card, FileDropZone, toast } from '@/components/ui'
import { BottomBar } from '@/components/ui/bottom-bar'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { MoreMenu } from '@/components/ui/more-menu'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { clientLinkBase } from '@/lib/app-url'
import { pageViewerId } from '@/lib/canvass-device'
import { cn } from '@/lib/cn'
import { formatDate, formatDateLong } from '@/lib/format'
import { withTimeout } from '@/lib/host-handoff'
import { createReportSaver, draftPrefix, type KeptWords, readDrafts, readKept, recoverDraft, type SaveState, writeDraft, writeKept } from '@/lib/inspection-report/autosave'
import { chipsForSection } from '@/lib/inspection-report/captions'
import type { ReportColors } from '@/lib/inspection-report/colors'
import { processFile, reencodeJpeg } from '@/lib/inspection-report/image-client'
import { buildReportPdf, orderedPhotoIds, PDF_SIZE_TARGET, PDF_TIERS } from '@/lib/inspection-report/pdf'
import { listPendingPhotos, removePendingPhoto, stashPendingPhoto, uploadReportPhoto } from '@/lib/inspection-report/pending-store'
import { lookAlikes } from '@/lib/inspection-report/photo-flags'
import { addWords, allPhotoIds, countLine, groupByTime, moveTo, nudge, photoCounts, removePhotos, rotate, setStar, TO_SORT } from '@/lib/inspection-report/sorting'
import { bodyPhotoIds, goneFromReport, neverInPdf, ReportDoc, ReportSection, reportSlug, stampLeftOut } from '@/lib/inspection-report/types'
import { todayYmd } from '@/lib/timezone'
import { uploadToSignedUrl } from '@/lib/supabase/client'

interface Props {
  reportId: string
  opportunityId: string
  shareToken: string
  pdfGeneratedAt: string | null
  pdfSizeBytes: number | null
  lastSentTo: string | null
  updatedAt: string
  initialDoc: ReportDoc
  initialPhotos: { id: string; url: string | null; width: number | null; height: number | null }[]
  customerEmail: string | null
  /** Company short name (org brand) for the PDF's wordmark fallback and guide copy. */
  companyShortName: string
  /** The bundled report logo is the original company's: only it may print it (other companies get the wordmark). */
  useBundledLogo?: boolean
  /** The PDF's colors (lib/inspection-report/colors); absent = the original company's. */
  colors?: ReportColors
}

/** Notices sit above the bottom bar (app/globals.css), never over the header and its count. */
const notify = (message: string) => toast(message, { position: 'bottom-center' })

/** "LEFT SIDE" reads as "Left" on a button. */
const sideName = (title: string) => {
  const t = (title.trim() || 'Untitled').toLowerCase().replace(/ side$/, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

export default function ReportBuilder(props: Props) {
  const timeZone = useOrgTimeZone()
  const [doc, setDoc] = useState<ReportDoc>(props.initialDoc)
  const [photos, setPhotos] = useState<Record<string, PhotoState>>(() => {
    const m: Record<string, PhotoState> = {}
    for (const p of props.initialPhotos) {
      m[p.id] = { id: p.id, url: p.url, width: p.width, height: p.height, uploaded: true, failed: false }
    }
    return m
  })
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [busy, setBusy] = useState<string | null>(null)
  const [pdfInfo, setPdfInfo] = useState<{ generatedAt: string; sizeBytes: number | null } | null>(
    props.pdfGeneratedAt ? { generatedAt: props.pdfGeneratedAt, sizeBytes: props.pdfSizeBytes } : null
  )
  const pdfAtRef = useRef(pdfInfo?.generatedAt ?? null)
  pdfAtRef.current = pdfInfo?.generatedAt ?? null
  const [sentTo, setSentTo] = useState<string | null>(props.lastSentTo)
  const [sendOpen, setSendOpen] = useState(false)
  // The public link's token: "Turn off link" replaces it, and Copy link then copies the new one.
  const [shareToken, setShareToken] = useState(props.shareToken)
  const linkBusy = useRef(false) // armed before the first await: a double tap never turns off two links
  // ---- refs for async flows ----
  const docRef = useRef(doc) // moved only by updateDoc, so it is never behind what was typed
  const photosRef = useRef(photos) // moved only by setAll, so it is never behind the screen
  const bytesRef = useRef<Map<string, Uint8Array>>(new Map()) // local JPEG bytes (pending + PDF gen cache)
  const workersRef = useRef(0)
  const claimedRef = useRef<Set<string>>(new Set())
  const lastPdfBytesRef = useRef<Uint8Array | null>(null)
  const deletedRef = useRef<Set<string>>(new Set()) // photos deleted while still in the upload queue
  const [missingIds, setMissingIds] = useState<string[]>([])

  const setAll = useCallback((next: Record<string, PhotoState>) => {
    photosRef.current = next
    setPhotos(next)
  }, [])
  const patchPhoto = useCallback(
    (id: string, patch: Partial<PhotoState>) => {
      const p = photosRef.current[id]
      if (p) setAll({ ...photosRef.current, [id]: { ...p, ...patch } })
    },
    [setAll]
  )

  // ---------------- autosave (the rules live in lib/inspection-report/autosave) ----------------
  // Words kept on the phone are filed by person, report and tab.
  const [me] = useState(() => pageViewerId() ?? 'anon')
  const [draftKey] = useState(() => `${draftPrefix(me, props.reportId)}${Math.random().toString(36).slice(2, 10)}`)
  const [keptWords, setKeptWords] = useState<KeptWords[]>([])
  const [saver] = useState(() =>
    createReportSaver(
      {
        patch: async (next, base) => {
          const res = await fetch(`/api/inspection-reports/${props.reportId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ doc: next, base_updated_at: base }),
          })
          const data = await res.json().catch(() => null)
          return { status: res.status, updatedAt: data?.updated_at ?? null }
        },
        load: async () => {
          const res = await fetch(`/api/inspection-reports/${props.reportId}`, { cache: 'no-store' })
          if (!res.ok) throw new Error('load failed')
          const { report } = await res.json()
          return { doc: report.doc, base: report.doc_updated_at ?? report.updated_at }
        },
        onState: setSaveState,
        onConflict: () => {
          // a reload now would drop the photos not read yet; what is typed meanwhile is kept on the phone
          if (unreadCount.current) {
            reloadAfterReading.current = true
            notify('This report was changed on another device. It reloads once your photos are read.')
            return
          }
          notify('This report was changed on another device. Reloading to pick up the latest version.')
          reload()
        },
        persist: (draft) => writeDraft(draftKey, draft),
      },
      { doc: props.initialDoc, base: props.updatedAt }
    )
  )
  const leavingRef = useRef(false)
  const unreadCount = useRef(0) // picked and not yet held anywhere but in this page
  const reloadAfterReading = useRef(false)
  const reload = () => {
    leavingRef.current = true
    window.location.reload()
  }

  const updateDoc = useCallback(
    (fn: (d: ReportDoc) => ReportDoc) => {
      const next = fn(docRef.current)
      if (next === docRef.current) return
      docRef.current = next
      setDoc(next)
      saver.change(next)
    },
    [saver]
  )

  // lifecycle: kill save timers and blob URLs on unmount
  useEffect(() => {
    saver.start()
    void import('heic2any').catch(() => {}) // pre-warm the chunk while there's signal
    return () => {
      saver.stop()
      for (const p of Object.values(photosRef.current)) {
        if (p.url?.startsWith('blob:')) URL.revokeObjectURL(p.url)
      }
    }
  }, [saver])

  // ---------------- photo upload queue (three at a time) ----------------
  const pumpUploads = useCallback(() => {
    const worker = async () => {
      for (;;) {
        const next = Object.values(photosRef.current).find((p) => !p.uploaded && !p.failed && !claimedRef.current.has(p.id) && !deletedRef.current.has(p.id))
        if (!next) break
        claimedRef.current.add(next.id)
        const bytes = bytesRef.current.get(next.id)
        try {
          if (!bytes) throw new Error('no bytes')
          const res = await uploadReportPhoto(props.reportId, { photoId: next.id, bytes, width: next.width, height: next.height })
          if (!res.ok) throw new Error(`upload ${res.status}`)
          void removePendingPhoto(props.reportId, next.id)
          if (deletedRef.current.has(next.id)) {
            // deleted while in flight — remove the row we just created
            void fetch(`/api/inspection-reports/${props.reportId}/photos/${next.id}`, { method: 'DELETE' })
          } else patchPhoto(next.id, { uploaded: true })
        } catch {
          patchPhoto(next.id, { failed: true })
        } finally {
          claimedRef.current.delete(next.id)
        }
      }
      workersRef.current-- // in the same step as finding nothing, so a photo added next is never left waiting
    }
    // One per photo still waiting, at most three. A worker with nothing to take gives its place back before this line runs again,
    // so "while there is a free place" would never end.
    let waiting = Object.values(photosRef.current).filter((p) => !p.uploaded && !p.failed && !claimedRef.current.has(p.id) && !deletedRef.current.has(p.id)).length
    while (workersRef.current < 3 && waiting-- > 0) {
      workersRef.current++
      void worker()
    }
  }, [props.reportId, patchPhoto])

  // retry failed uploads on a timer and when connectivity returns
  useEffect(() => {
    const retry = () => {
      const failed = Object.values(photosRef.current).filter((p) => p.failed && bytesRef.current.has(p.id))
      if (!failed.length) return
      for (const p of failed) patchPhoto(p.id, { failed: false })
      pumpUploads()
    }
    const iv = setInterval(retry, 10000)
    window.addEventListener('online', retry)
    return () => {
      clearInterval(iv)
      window.removeEventListener('online', retry)
    }
  }, [pumpUploads, patchPhoto])

  const pendingCount = Object.values(photos).filter((p) => !p.uploaded).length

  // ---------------- crash recovery + reconciliation (runs once on mount) ----------------
  useEffect(() => {
    let cancelled = false
    const drafts = readDrafts(me, props.reportId) // before anything is typed here
    ;(async () => {
      // 1) Restore photos that were captured but never uploaded (tab evicted mid-queue)
      const pending = await listPendingPhotos(props.reportId)
      if (cancelled) return
      const restored: Record<string, PhotoState> = {}
      for (const p of pending) {
        if (photosRef.current[p.photoId]) continue // already on the server
        bytesRef.current.set(p.photoId, p.bytes)
        restored[p.photoId] = {
          id: p.photoId,
          url: URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: 'image/jpeg' })),
          width: p.width,
          height: p.height,
          uploaded: false,
          failed: false,
        }
      }
      if (Object.keys(restored).length) {
        setAll({ ...restored, ...photosRef.current })
        setTimeout(pumpUploads, 100)
      }
      // words and sides that never reached the server (typed offline, then the tab closed or the report changed elsewhere)
      let next = docRef.current
      const lost: KeptWords[] = readKept(me, props.reportId)
      for (const { draft } of drafts) {
        const back = recoverDraft(next, draft, (id) => !!photosRef.current[id])
        if (!back) continue
        next = back.doc
        lost.push(...back.kept)
      }
      // what could not be put back is stored before any draft goes, and stays until the person has seen it
      writeKept(me, props.reportId, lost)
      setKeptWords(lost)
      if (next !== docRef.current) updateDoc(() => next) // writes this tab's draft, holding what the others held
      for (const { key } of drafts) if (key !== draftKey) writeDraft(key, null)
      // 2) Surface doc references whose photo is gone (lost before upload, or purged) —
      //    hiding them silently would let a rep think the report is complete when it isn't
      const known = new Set(Object.keys(photosRef.current))
      const d = docRef.current
      const referenced = new Set<string>()
      for (const s of d.sections) for (const pid of s.photoIds) referenced.add(pid)
      for (const pid of d.unsorted) referenced.add(pid)
      if (d.cover.heroPhotoId) referenced.add(d.cover.heroPhotoId)
      const missing = Array.from(referenced).filter((pid) => !known.has(pid))
      if (missing.length) setMissingIds(missing)
      // 3) Orphan server photos nothing references (deleted-while-queued leftovers) →
      //    make them visible in Unsorted instead of invisible forever
      const orphans = Array.from(known).filter((pid) => !referenced.has(pid))
      if (orphans.length) {
        updateDoc((dd) => ({ ...dd, unsorted: [...dd.unsorted, ...orphans.filter((o) => !dd.unsorted.includes(o))] }))
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.reportId])

  // unsaved edits or photos still uploading? warn before the tab dies (best-effort —
  // iOS Safari often skips this event, which is why pending bytes also live in IndexedDB)
  const saveStateRef = useRef(saveState)
  saveStateRef.current = saveState
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      const uploading = Object.values(photosRef.current).some((p) => !p.uploaded)
      if (!leavingRef.current && (unreadCount.current || uploading || saveStateRef.current !== 'saved')) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])

  // ---------------- adding ----------------
  const cameraRef = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState({ done: 0, total: 0 })
  const [unread, setUnread] = useState<string[]>([])
  const addChain = useRef<Promise<void>>(Promise.resolve())

  const addFiles = useCallback(
    (fileList: FileList | File[] | null, target: string) => {
      const files = fileList ? Array.from(fileList) : []
      if (!files.length) return
      unreadCount.current += files.length
      setReading((r) => ({ done: r.done, total: r.total + files.length }))
      // one at a time, also across two adds: several 12 MP pictures decoded at once crash old phones
      addChain.current = addChain.current.then(async () => {
        for (const f of files) {
          try {
            if (!f.size) throw new Error('empty file')
            const r = await processFile(f)
            const id = crypto.randomUUID()
            bytesRef.current.set(id, r.bytes)
            // crash safety until upload confirms; a phone whose storage never answers must not stop the next photo
            await withTimeout(stashPendingPhoto(props.reportId, id, r.bytes, r.width, r.height), 5000).catch(() => {})
            const url = URL.createObjectURL(new Blob([r.bytes as BlobPart], { type: 'image/jpeg' }))
            setAll({ ...photosRef.current, [id]: { id, url, width: r.width, height: r.height, uploaded: false, failed: false } })
            updateDoc((d) => {
              const side = d.sections.some((s) => s.id === target)
              return {
                ...d,
                sections: d.sections.map((s) => (s.id === target ? { ...s, photoIds: [...s.photoIds, id] } : s)),
                unsorted: side ? d.unsorted : [...d.unsorted, id],
                takenAt: r.takenAt ? { ...d.takenAt, [id]: r.takenAt } : d.takenAt,
                addedAfterPdf: pdfAtRef.current ? { ...d.addedAfterPdf, [id]: pdfAtRef.current } : d.addedAfterPdf,
                flags: r.flags ? { ...d.flags, [id]: r.flags } : d.flags,
                cover: d.cover.heroPhotoId ? d.cover : { ...d.cover, heroPhotoId: id },
              }
            })
            pumpUploads() // send as they are ready, not after the last one
          } catch (e) {
            console.error('photo process failed', e)
            setUnread((u) => [...u, f.name])
          }
          setReading((r) => (r.done + 1 >= r.total ? { done: 0, total: 0 } : { ...r, done: r.done + 1 }))
          if (!--unreadCount.current && reloadAfterReading.current) reload()
        }
      })
    },
    [props.reportId, pumpUploads, setAll, updateDoc]
  )

  // A file dropped anywhere else on the page lands in "To sort" (the browser would otherwise open it and leave the report).
  useEffect(() => {
    const catchDrop = (e: globalThis.DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      if (e.type === 'drop') addFiles(e.dataTransfer.files, TO_SORT)
    }
    window.addEventListener('dragover', catchDrop)
    window.addEventListener('drop', catchDrop)
    return () => {
      window.removeEventListener('dragover', catchDrop)
      window.removeEventListener('drop', catchDrop)
    }
  }, [addFiles])

  // ---------------- PDF generation ----------------
  const getOriginalBytes = useCallback(
    async (pid: string): Promise<Uint8Array | null> => {
      const cached = bytesRef.current.get(pid)
      if (cached) return cached
      const p = photosRef.current[pid]
      if (!p) return null
      const fetchBytes = async (url: string) => {
        const res = await fetch(url)
        if (!res.ok) throw new Error(`photo fetch ${res.status}`)
        return new Uint8Array(await res.arrayBuffer())
      }
      try {
        if (!p.url) throw new Error('no signed url') // minting failed at load — try a refresh
        const bytes = await fetchBytes(p.url)
        bytesRef.current.set(pid, bytes)
        return bytes
      } catch {
        // signed URL likely expired — refresh all URLs once and retry
        try {
          const res = await fetch(`/api/inspection-reports/${props.reportId}`)
          if (!res.ok) return null
          const data = await res.json()
          const fresh: Record<string, string | null> = {}
          for (const ph of data.photos || []) fresh[ph.id] = ph.url
          for (const id in fresh) patchPhoto(id, { url: fresh[id] })
          if (!fresh[pid]) return null
          const bytes = await fetchBytes(fresh[pid] as string)
          bytesRef.current.set(pid, bytes)
          return bytes
        } catch {
          return null
        }
      }
    },
    [props.reportId, patchPhoto]
  )

  const generatePdf = useCallback(async () => {
    const d = docRef.current
    const allIds = Object.keys(photosRef.current)
    // Source photos are purged ~30 days after the PDF is built (the PDF is the record).
    // Rebuilding then would drop them from the saved PDF and the link already sent.
    const gone = goneFromReport(d, (id) => !!photosRef.current[id])
    if (pdfInfo && gone.length) {
      setMissingIds(gone) // the banner offers to clear the ones that were never in the saved PDF
      const fresh = neverInPdf(d, gone, pdfInfo.generatedAt).length
      const stored = gone.length - fresh
      const s = (n: number) => (n > 1 ? 's' : '')
      notify(
        [
          stored ? `${stored} photo${s(stored)} in this report can no longer be opened, so rebuilding would leave ${stored > 1 ? 'them' : 'it'} out.` : '',
          fresh ? `${fresh} photo${s(fresh)} that ${fresh > 1 ? 'are' : 'is'} not in the saved PDF ${fresh > 1 ? 'have' : 'has'} not uploaded. Clear ${fresh > 1 ? 'them' : 'it'} at the top of the page to rebuild.` : '',
          'Your saved PDF and its link have not changed. Use View, Share or Email.',
        ].filter(Boolean).join(' ')
      )
      return
    }
    if (!allIds.length && !(await confirmDialog({ title: 'No photos added. Generate a cover-only PDF?' }))) return
    const { left } = photoCounts(d, (id) => !!photosRef.current[id])
    if (
      left &&
      !(await confirmDialog({
        title: `${left} photo${left > 1 ? 's are' : ' is'} not sorted yet`,
        description: `${left > 1 ? 'They' : 'It'} will not be in the PDF until put on a side.`,
        confirmLabel: 'Build without',
        cancelLabel: 'Keep sorting',
      }))
    )
      return
    const stillUploading = Object.values(photosRef.current).filter((p) => !p.uploaded)
    if (stillUploading.length) {
      // not blocking — local bytes are used for the PDF; uploads continue in the background
      void pumpUploads()
    }
    try {
      setBusy('Preparing photos…')
      // The PDF is stamped with the saved version it shows; not saved right now (no signal) = no stamp, and its photos are never cleaned up.
      await saver.flush()
      const docVersion = saver.savedVersion(d)
      let logoPng: Uint8Array | null = null
      try {
        if (!props.useBundledLogo) throw new Error('no bundled logo')
        const lr = await fetch('/brand/arx-report-logo.png')
        if (lr.ok) logoPng = new Uint8Array(await lr.arrayBuffer())
      } catch { /* wordmark fallback */ }

      const photoCount = allIds.length
      const failedPhotoIds = new Set<string>() // photos that couldn't be fetched this build
      let embeddedCount = 0
      let bytes: Uint8Array | null = null
      for (let i = 0; i < PDF_TIERS.length; i++) {
        const t = PDF_TIERS[i]
        setBusy(
          i === 0
            ? `Building PDF (${photoCount} photo${photoCount !== 1 ? 's' : ''})…`
            : `Large report — compressing to fit under 25 MB (pass ${i + 1})…`
        )
        bytes = await buildReportPdf({
          doc: d,
          hasPhoto: (id) => !!photosRef.current[id],
          logoPng,
          companyShortName: props.companyShortName,
          colors: props.colors,
          reportDate: formatDateLong(todayYmd(timeZone)),
          quality: t.q,
          maxSide: t.s,
          getPhotoJpeg: async (pid, quality, maxSide) => {
            const orig = await getOriginalBytes(pid)
            if (!orig) {
              failedPhotoIds.add(pid)
              return null
            }
            const rotation = d.rotations[pid] || 0
            if (rotation === 0 && quality >= 0.8 && maxSide >= 1280) return orig
            const re = await reencodeJpeg(orig, rotation, quality, maxSide)
            return re.bytes
          },
        })
        if (bytes.length <= PDF_SIZE_TARGET) break
      }
      if (!bytes) throw new Error('PDF build failed')
      // Never let a degraded build silently replace the saved PDF — the missing photos
      // would be invisible (numbering self-adjusts) and the old file is deleted at finalize.
      embeddedCount = orderedPhotoIds(d, (id) => !!photosRef.current[id] && !failedPhotoIds.has(id)).length
      if (failedPhotoIds.size > 0) {
        setBusy(null)
        if (pdfInfo) {
          notify(`${failedPhotoIds.size} photo${failedPhotoIds.size > 1 ? 's' : ''} couldn't be loaded, so the PDF was not rebuilt. Your saved PDF and its link have not changed. Check your signal and try again.`)
          return
        }
        const proceed = (await confirmDialog({ title: `${failedPhotoIds.size} photo${failedPhotoIds.size > 1 ? 's' : ''} couldn't be loaded and would be MISSING from this PDF.\n\nBuild it anyway? (Cancel keeps the previously saved PDF.)`, destructive: true }))
        if (!proceed) return
        setBusy('Saving PDF to the CRM…')
      }
      lastPdfBytesRef.current = bytes

      setBusy('Saving PDF to the CRM…')
      // Register/finalize are tiny JSON calls at the END of a long build — a transient
      // network blip or a one-off auth-validation hiccup must not cost the rep the whole
      // build. Retry briefly, then surface the server's real error (status + body)
      // instead of a generic string.
      const postStage = async (body: Record<string, unknown>): Promise<Response> => {
        let last: Response | null = null
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt) await new Promise((r) => setTimeout(r, attempt * 1500))
          try {
            const res = await fetch(`/api/inspection-reports/${props.reportId}/pdf`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            })
            if (res.ok) return res
            last = res
            // 4xx (other than auth/timeout/rate-limit) won't change on retry
            if (res.status < 500 && ![401, 408, 429].includes(res.status)) break
          } catch {
            last = null // network error — retry
          }
        }
        if (last) {
          const serverMsg = (await last.json().catch(() => null))?.error
          throw new Error(
            `${serverMsg || 'Request failed'} (HTTP ${last.status})` +
              (last.status === 401
                ? ' — your session may have expired. Refresh the page and hit Build PDF again; your photos and edits are saved.'
                : '')
          )
        }
        throw new Error('Network error — check your connection and hit Build PDF again; your photos and edits are saved.')
      }
      const slug = reportSlug(d, props.companyShortName, timeZone)
      const reg = await postStage({ stage: 'register', slug, doc_version: docVersion })
      const { bucket, path, token } = await reg.json()
      const { error: upErr } = await uploadToSignedUrl(bucket, path, token, new Blob([bytes as BlobPart], { type: 'application/pdf' }), {
          contentType: 'application/pdf',
        })
      if (upErr) throw new Error(upErr.message)
      const loaded = (id: string) => !!photosRef.current[id] && !failedPhotoIds.has(id)
      const inPdf = new Set(orderedPhotoIds(d, loaded))
      if (d.cover.heroPhotoId && loaded(d.cover.heroPhotoId)) inPdf.add(d.cover.heroPhotoId)
      const leftOut = goneFromReport(docRef.current, (id) => inPdf.has(id))
      const done = await (await postStage({ stage: 'finalize', path, photo_count: embeddedCount, left_out: leftOut })).json().catch(() => null)
      const generatedAt: string = done?.generated_at ?? new Date().toISOString()
      if (leftOut.length) {
        docRef.current = saver.absorb((doc) => stampLeftOut(doc, leftOut, generatedAt))
        setDoc(docRef.current)
      }
      setPdfInfo({ generatedAt, sizeBytes: bytes.length })
      setBusy(null)

      const mb = bytes.length / 1048576
      if (bytes.length > 25 * 1048576) {
        notify(
          `This report is ${mb.toFixed(1)} MB — over Gmail's 25 MB limit even at maximum compression.\n\nIt saved to the CRM fine; send it with the share link instead of an attachment, or split the report.`
        )
      } else {
        notify(`PDF ready — ${mb.toFixed(1)} MB`)
      }
    } catch (e) {
      setBusy(null)
      console.error(e)
      notify('PDF generation failed: ' + (e instanceof Error ? e.message : 'unknown error'))
    }
  }, [getOriginalBytes, props.reportId, props.colors, props.companyShortName, props.useBundledLogo, pumpUploads, saver, timeZone, pdfInfo])

  // Synchronous window.open inside the tap's call stack — iOS Safari blocks popups opened
  // after an await, so the redirect happens server-side (?redirect=1 → 302 to signed URL).
  const viewPdf = useCallback(() => {
    if (!pdfInfo) {
      notify('Build the PDF first')
      return
    }
    window.open(`/api/inspection-reports/${props.reportId}/pdf?redirect=1`, '_blank')
  }, [pdfInfo, props.reportId])

  const sharePdf = useCallback(async () => {
    const bytes = lastPdfBytesRef.current
    const filename = `${reportSlug(docRef.current, props.companyShortName, timeZone)}.pdf`
    if (bytes && typeof navigator.share === 'function') {
      try {
        const file = new File([new Blob([bytes as BlobPart])], filename, { type: 'application/pdf' })
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: filename })
          return
        }
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return
      }
    }
    // no local bytes (PDF built in a previous session) — plain navigation, popup-safe
    viewPdf()
  }, [viewPdf, props.companyShortName, timeZone])

  const copyShareLink = useCallback(async () => {
    const url = `${clientLinkBase()}/r/${shareToken}`
    try {
      await navigator.clipboard.writeText(url)
      notify('Share link copied')
    } catch {
      prompt('Copy this link:', url)
    }
  }, [shareToken])

  // Kill a forwarded link: the old link stops opening for everyone; the next send / copy uses a new one.
  const turnOffShareLink = useCallback(async () => {
    if (linkBusy.current) return
    linkBusy.current = true
    try {
      const ok = await confirmDialog({ title: 'Turn off the link you sent?', description: 'Anyone who has it (including forwards) can no longer open the report. Emailing it again sends a new link.', destructive: true })
      if (!ok) return
      const res = await fetch(`/api/inspection-reports/${props.reportId}/share-link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: shareToken }) }).catch(() => null)
      const out = (res ? await res.json().catch(() => ({})) : {}) as { shareToken?: string; error?: string }
      if (!res?.ok || !out.shareToken) {
        notify(out.error || 'Couldn’t turn off the link')
        return
      }
      setShareToken(out.shareToken)
      notify('Link turned off. The old link no longer opens.')
    } finally {
      linkBusy.current = false
    }
  }, [props.reportId, shareToken])

  // ---------------- sorting ----------------
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [wordsFor, setWordsFor] = useState<string[] | null>(null)
  const [viewerPid, setViewerPid] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [undo, setUndo] = useState<{ label: string; back: [string, string[]][] } | null>(null)
  const guardUntil = useRef(0)

  const has = useCallback((id: string) => !!photos[id], [photos])
  const live = (ids: string[]) => ids.filter(has)
  const counts = photoCounts(doc, has)
  const groups = groupByTime(live(doc.unsorted), doc.takenAt)
  const starred = new Set(doc.starred ?? [])
  /** Reading order: what is waiting first, then each side. */
  const order = [...groups.flatMap((g) => g.ids), ...doc.sections.flatMap((s) => live(s.photoIds))]
  const everywhere = [...order, ...allPhotoIds(doc).filter((id) => has(id) && !order.includes(id))]
  const numberOf = new Map(everywhere.map((id, i) => [id, i + 1]))
  const picked = everywhere.filter((id) => selected.has(id))
  const starredPlaced = bodyPhotoIds(doc).filter((id) => has(id) && starred.has(id)).length
  const twins = lookAlikes(everywhere, doc.flags)
  const soft = everywhere.filter((id) => doc.flags?.[id]?.soft)
  const sectionOf = (id: string) => doc.sections.find((s) => s.photoIds.includes(id))
  const chipsFor = (ids: string[]) =>
    Array.from(new Set(ids.flatMap((id) => chipsForSection(sectionOf(id) ?? { dividerTitle: 'front', headerLabel: '' }))))

  const firstTaken = Object.entries(doc.takenAt ?? {}).filter(([id]) => has(id)).map(([, t]) => t.slice(0, 10)).sort()[0]

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s)
      if (!n.delete(id)) n.add(id)
      return n
    })
  const select = (ids: string[]) => setSelected((s) => new Set([...Array.from(s), ...ids]))
  const clear = () => setSelected(new Set())

  const move = (ids: string[], target: string) => {
    const from = new Map<string, string[]>()
    for (const id of ids) {
      const at = sectionOf(id)?.id ?? TO_SORT
      if (at !== target) from.set(at, [...(from.get(at) ?? []), id])
    }
    clear()
    if (!from.size) return
    updateDoc((d) => moveTo(d, ids, target))
    const name = target === TO_SORT ? 'To sort' : sideName(doc.sections.find((s) => s.id === target)?.dividerTitle ?? '')
    const n = Array.from(from.values()).reduce((a, l) => a + l.length, 0)
    setUndo({ label: `${n} moved to ${name}`, back: Array.from(from) })
  }
  /** A whole group at once. The next group slides up under the finger, so a second tap straight after does nothing. */
  const moveGroup = (ids: string[], target: string) => {
    if (Date.now() < guardUntil.current) return
    guardUntil.current = Date.now() + 500
    move(ids, target)
  }
  const undoMove = () => {
    if (!undo) return
    updateDoc((d) => undo.back.reduce((next, [target, ids]) => moveTo(next, ids, target), d))
    setUndo(null)
  }
  useEffect(() => {
    if (!undo) return
    const t = setTimeout(() => setUndo(null), 10_000)
    return () => clearTimeout(t)
  }, [undo])

  const star = (ids: string[], on: boolean) => updateDoc((d) => setStar(d, ids, on))

  const deletePhotos = useCallback(
    async (ids: string[]) => {
      if (!(await confirmDialog({ title: ids.length > 1 ? `Delete ${ids.length} photos?` : 'Delete this photo?', destructive: true }))) return
      const before = photosRef.current
      updateDoc((d) => removePhotos(d, ids))
      setSelected(new Set())
      setAll(Object.fromEntries(Object.entries(before).filter(([id]) => !ids.includes(id))))
      for (const pid of ids) {
        const p = before[pid]
        bytesRef.current.delete(pid)
        void removePendingPhoto(props.reportId, pid)
        if (p?.url?.startsWith('blob:')) URL.revokeObjectURL(p.url)
        // A photo still uploading: the queue skips it, and the one in flight deletes the row it just made.
        if (!p?.uploaded) {
          deletedRef.current.add(pid)
          continue
        }
        const url = `/api/inspection-reports/${props.reportId}/photos/${pid}`
        // retry once — a dropped DELETE would leave an orphan row that resurfaces on reload
        void fetch(url, { method: 'DELETE' })
          .then((r) => {
            if (!r.ok && r.status !== 404) throw new Error('delete failed')
          })
          .catch(() => setTimeout(() => void fetch(url, { method: 'DELETE' }).catch(() => {}), 8000))
      }
    },
    [props.reportId, setAll, updateDoc]
  )

  const deleteSide = async (s: ReportSection) => {
    if (!(await confirmDialog({ title: `Delete the ${sideName(s.dividerTitle)} side?`, description: 'Its photos go back to "To sort".', destructive: true }))) return
    updateDoc((d) => {
      const moved = moveTo(d, d.sections.find((x) => x.id === s.id)?.photoIds ?? [], TO_SORT)
      return { ...moved, sections: moved.sections.filter((x) => x.id !== s.id) }
    })
  }
  const rename = (id: string, title: string) =>
    updateDoc((d) => ({ ...d, sections: d.sections.map((s) => (s.id === id ? { ...s, dividerTitle: title, headerLabel: title } : s)) }))
  const shiftSide = (idx: number, dir: -1 | 1) =>
    updateDoc((d) => {
      const arr = [...d.sections]
      const j = idx + dir
      if (j < 0 || j >= arr.length) return d
      ;[arr[idx], arr[j]] = [arr[j], arr[idx]]
      return { ...d, sections: arr }
    })

  // ---------------- drag and drop (computer) ----------------
  const [over, setOver] = useState<string | null>(null)
  const dragStart = (id: string) => (e: DragEvent) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(selected.has(id) ? picked : [id]))
    e.dataTransfer.effectAllowed = 'move'
  }
  const dropOn = (target: string) => ({
    onDragOver: (e: DragEvent) => {
      const types = e.dataTransfer?.types
      if (!types || !(types.includes(DRAG_TYPE) || types.includes('Files'))) return
      e.preventDefault()
      setOver(target)
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
    },
    onDrop: (e: DragEvent) => {
      setOver(null)
      const ids = e.dataTransfer.getData(DRAG_TYPE)
      if (!ids && !e.dataTransfer.files.length) return
      e.preventDefault()
      e.stopPropagation()
      if (ids) move(JSON.parse(ids) as string[], target)
      else addFiles(e.dataTransfer.files, target)
    },
  })

  const tile = (id: string, starButton: boolean) => (
    <PhotoTile
      key={id}
      photo={photos[id]}
      number={numberOf.get(id) ?? 0}
      rotation={doc.rotations[id] || 0}
      selected={selected.has(id)}
      starred={starred.has(id)}
      hasWords={!!doc.captions[id]?.trim()}
      warning={twins.has(id) ? 'Duplicate?' : doc.flags?.[id]?.soft ? 'Blurry?' : null}
      cover={doc.cover.heroPhotoId === id}
      onSelect={() => toggle(id)}
      onOpen={() => setViewerPid(id)}
      onStar={starButton ? () => star([id], !starred.has(id)) : undefined}
      onDragStart={dragStart(id)}
    />
  )

  const viewerEntries = everywhere.filter((id) => photos[id].url).map((id) => ({ id, src: photos[id].url as string, rotation: doc.rotations[id] || 0 }))
  const viewerIndex = viewerPid ? viewerEntries.findIndex((e) => e.id === viewerPid) : -1

  const viewerFooter = (entry: { id: string }) => {
    const side = sectionOf(entry.id)
    const caption = doc.captions[entry.id] || ''
    const btn = 'flex min-h-tap shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ui border border-gray-400 bg-white px-3 text-ui-base font-semibold text-ink'
    return (
      <div className="space-y-2 rounded-ui bg-white p-2 text-ink">
        <div className="grid grid-cols-3 gap-2 sm:flex">
          <button type="button" aria-pressed={starred.has(entry.id)} onClick={() => star([entry.id], !starred.has(entry.id))} className={cn(btn, starred.has(entry.id) && '!bg-amber-300')}>
            <StarIcon filled={starred.has(entry.id)} />
            {starred.has(entry.id) ? 'Starred' : 'Star'}
          </button>
          <button type="button" onClick={() => updateDoc((d) => rotate(d, [entry.id]))} className={btn}>
            Rotate
          </button>
          {side ? (
            <>
              <button type="button" onClick={() => updateDoc((d) => nudge(d, entry.id, -1, has))} className={btn}>
                Earlier
              </button>
              <button type="button" onClick={() => updateDoc((d) => nudge(d, entry.id, 1, has))} className={btn}>
                Later
              </button>
            </>
          ) : null}
          <button type="button" onClick={() => updateDoc((d) => ({ ...d, cover: { ...d.cover, heroPhotoId: entry.id } }))} className={btn}>
            {doc.cover.heroPhotoId === entry.id ? 'On the cover' : 'Use as cover'}
          </button>
          <button
            type="button"
            onClick={() => {
              setViewerPid(null) // the question has to be on top
              void deletePhotos([entry.id])
            }}
            className={cn(btn, '!text-red-800')}
          >
            Delete
          </button>
        </div>
        <textarea
          rows={2}
          value={caption}
          onChange={(e) => updateDoc((d) => ({ ...d, captions: { ...d.captions, [entry.id]: e.target.value } }))}
          placeholder="Describe what this photo shows"
          aria-label="Words for this photo"
          className="w-full rounded-ui border border-gray-400 bg-white p-2 text-base text-ink"
        />
        <div className="flex gap-2 overflow-x-auto">
          {chipsFor([entry.id]).map((c) => (
            <button key={c} type="button" onClick={() => updateDoc((d) => addWords(d, [entry.id], c))} className={cn(btn, '!rounded-full !font-medium')}>
              {c}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-4 items-center gap-2 sm:flex">
          <span className="col-span-full shrink-0 text-ui-sm font-semibold">{side ? sideName(side.dividerTitle) : 'To sort'}. Move to</span>
          {doc.sections
            .filter((s) => s !== side)
            .map((s) => (
              <button key={s.id} type="button" onClick={() => move([entry.id], s.id)} className={cn(btn, '!px-1')}>
                {sideName(s.dividerTitle)}
              </button>
            ))}
        </div>
      </div>
    )
  }

  // With a saved PDF only photos that were never in it can be cleared; before one, any missing entry.
  const clearable = pdfInfo ? neverInPdf(doc, missingIds, pdfInfo.generatedAt) : missingIds
  const saveWords = saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Offline, will retry' : 'Saved ✓'
  const statusWords = [reading.total ? `Reading photo ${reading.done + 1} of ${reading.total}` : '', pendingCount ? `${pendingCount} to upload` : '', saveWords].filter(Boolean).join(' · ')
  const sideButtons = (onPick: (id: string) => void) => (
    <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
      {doc.sections.map((s) => (
        <Button key={s.id} variant="secondary" className="min-w-0 !px-2" onClick={() => onPick(s.id)}>
          <span className="truncate">{sideName(s.dividerTitle)}</span>
        </Button>
      ))}
    </div>
  )
  const grid = (ids: string[], starButton: boolean, cols: string): ReactNode => <div className={cn('grid grid-cols-3 gap-1.5', cols)}>{ids.map((id) => tile(id, starButton))}</div>

  return (
    <div data-light-only data-report-builder className={cn('min-h-screen bg-theme-page text-ink', picked.length ? 'pb-80' : 'pb-44')}>
      <header className="sticky top-0 z-30 border-b border-surface-line bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-2">
          <div className="flex items-center gap-3">
            <a
              href={`/opportunities/${props.opportunityId}`}
              onClick={(e) => {
                if (!unreadCount.current) return
                e.preventDefault()
                const href = e.currentTarget.href
                void confirmDialog({ title: `${unreadCount.current} photos are still being read. Leave and lose them?`, destructive: true }).then((ok) => {
                  if (!ok) return
                  leavingRef.current = true
                  window.location.assign(href)
                })
              }}
              className="flex min-h-tap shrink-0 items-center rounded-ui border border-gray-400 px-3 text-ui-base font-semibold text-ink">
              ‹ Back
            </a>
            <div className="min-w-0 flex-1">
              {/* eslint-disable-next-line no-restricted-syntax -- the one page title, in a slim sticky bar */}
              <h1 className="truncate text-ui-lg font-semibold text-ink">Roof report</h1> {/* ui-ok: a slim sticky bar, no room for PageHeader */}
              <p className="truncate text-ui-sm text-ink">{doc.propertyAddressHeader || 'No address'}</p>
            </div>
            {/* what is happening to the work: saved, uploading, reading */}
            <p className="max-w-[8.5rem] shrink-0 text-right text-ui-sm text-ink" role="status">
              {statusWords}
            </p>
          </div>
          <p className="mt-2 text-ui-lg font-bold text-ink" data-testid="photo-count">
            {reading.total ? `${counts.total ? `${countLine(counts)} · ` : ''}reading ${reading.total - reading.done} more` : countLine(counts)}
          </p>
          {counts.total ? (
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-gray-200"> {/* ui-ok: a progress bar */}
              <div className="h-full rounded-full bg-theme-accent transition-[width]" style={{ width: `${(100 * counts.sorted) / counts.total}%` }} />
            </div>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-3 p-3 sm:p-4">
        {missingIds.length > 0 ? (
          <div role="alert" className="rounded-ui border border-amber-500 bg-amber-50 p-3 text-ui-base font-medium text-ink">
            {missingIds.length} photo{missingIds.length > 1 ? 's' : ''} in this report {missingIds.length > 1 ? 'are' : 'is'} not available here (not uploaded yet, or archived after the PDF was saved).
            {clearable.length ? (
              <>
                {pdfInfo ? ` ${clearable.length} of them ${clearable.length > 1 ? 'were' : 'was'} not in the saved PDF and never uploaded.` : ''}{' '}
                If the phone that took {clearable.length > 1 ? 'them' : 'it'} still has {clearable.length > 1 ? 'them' : 'it'}, open the report there first.
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-2 block"
                  onClick={() => {
                    updateDoc((d) => removePhotos(d, clearable))
                    setMissingIds((ids) => ids.filter((x) => !clearable.includes(x)))
                  }}
                >
                  Clear {clearable.length} missing {clearable.length > 1 ? 'entries' : 'entry'}
                </Button>
              </>
            ) : null}
            {pdfInfo && clearable.length < missingIds.length ? ' The saved PDF still has every photo it was built with.' : null}
          </div>
        ) : null}
        {keptWords.length ? (
          <div role="alert" className="rounded-ui border border-amber-500 bg-amber-50 p-3 text-ui-base font-medium text-ink">
            Someone else changed this report while your changes were waiting. Theirs is kept where you both changed the same words. Yours, to copy:
            {keptWords.map((k, i) => (
              <label key={i} className="mt-2 block">
                <span className="block text-ui-sm font-semibold text-ink">{k.label}</span>
                <textarea readOnly rows={2} value={k.words} className="w-full rounded-ui border border-gray-400 bg-white p-2 text-base text-ink" />
              </label>
            ))}
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => {
                writeKept(me, props.reportId, [])
                setKeptWords([])
              }}
            >
              Done with these
            </Button>
          </div>
        ) : null}
        {unread.length ? (
          <div role="alert" className="rounded-ui border border-red-300 bg-red-50 p-3 text-ui-base font-medium text-ink">
            {unread.length} photo{unread.length > 1 ? 's' : ''} could not be read (or {unread.length > 1 ? 'were' : 'was'} empty) and {unread.length > 1 ? 'are' : 'is'} not in this report: {unread.join(', ')}. Add {unread.length > 1 ? 'them' : 'it'} again.
            <Button variant="secondary" size="sm" className="mt-2 block" onClick={() => setUnread([])}>
              OK
            </Button>
          </div>
        ) : null}

        {pdfInfo ? (
          <Card className="p-3">
            <p className="text-ui-base text-ink">
              <strong>PDF ready</strong>
              {pdfInfo.sizeBytes ? ` · ${(pdfInfo.sizeBytes / 1048576).toFixed(1)} MB` : ''}
              {sentTo ? <span className="block text-ui-sm">Last sent to {sentTo}</span> : null}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={viewPdf}>
                View
              </Button>
              <Button variant="secondary" onClick={() => void copyShareLink()}>
                Copy link
              </Button>
              <Button variant="secondary" onClick={() => void turnOffShareLink()}>
                Turn off link
              </Button>
              <Button onClick={() => setSendOpen(true)}>Email it</Button>
            </div>
          </Card>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3">
            <FileDropZone
              converts
              callerChecks
              accept="image/*,.heic,.heif"
              label="Add photos"
              hint="Pick them all at once"
              onFiles={(files) => addFiles(files, TO_SORT)}
              className="[&>button]:!border-theme-accent [&>button]:!bg-surface"
            />
            <p className="hidden text-center text-ui-sm text-ink [@media(pointer:fine)]:block">Or drag them here.</p>
            <input
              ref={cameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              aria-label="Camera"
              onChange={(e) => {
                addFiles(e.target.files, TO_SORT)
                e.target.value = ''
              }}
            />
            <Button variant="secondary" className="w-full [@media(pointer:fine)]:hidden" onClick={() => cameraRef.current?.click()}>
              Take a photo
            </Button>

            {counts.total ? (
              <Card className={cn('p-3', over === TO_SORT && 'ring-4 ring-accent')} {...dropOn(TO_SORT)}>
                <h2 className="look-card-title text-ui-section font-semibold text-ink">To sort{counts.left ? ` (${counts.left})` : ''}</h2>
                {!groups.length ? <p className="mt-1 text-ui-base text-ink">Every photo is on a side. Star the best ones: they are shown large.</p> : null}
                {groups.map((g) => (
                  <section key={g.key} className="mt-3 border-t border-surface-line pt-3 first-of-type:mt-1 first-of-type:border-t-0 first-of-type:pt-0">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-ui-base font-semibold text-ink">
                        {g.time || 'No time on these'} · {g.ids.length} photo{g.ids.length > 1 ? 's' : ''}
                      </h3>
                      <Button variant="ghost" size="sm" onClick={() => select(g.ids)}>
                        Select
                      </Button>
                    </div>
                    <p className="mb-1 text-ui-sm text-ink">Put all {g.ids.length} on</p>
                    {sideButtons((id) => moveGroup(g.ids, id))}
                    <div className="mt-2">{grid(g.ids, false, 'sm:grid-cols-5 lg:grid-cols-4')}</div>
                  </section>
                ))}
              </Card>
            ) : null}
          </div>

          <div className="min-w-0 space-y-3">
            {counts.total ? (
              <Card className="p-3">
                <p className="text-ui-base font-semibold text-ink" data-testid="page-split">
                  {starredPlaced
                    ? `${counts.fullPages} starred shown large · ${counts.appendix} in the small-photo appendix`
                    : 'No stars yet: every sorted photo is shown large. Star the best ones and the rest go in a small-photo appendix.'}
                </p>
                {twins.size || soft.length ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {twins.size ? (
                      <Button variant="secondary" size="sm" onClick={() => setSelected(new Set(twins))}>
                        Select {twins.size} possible duplicate{twins.size > 1 ? 's' : ''}
                      </Button>
                    ) : null}
                    {soft.length ? (
                      <Button variant="secondary" size="sm" onClick={() => setSelected(new Set(soft))}>
                        Select {soft.length} that look{soft.length > 1 ? '' : 's'} blurry
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            ) : null}

            {doc.sections.map((s, idx) => {
              const ids = live(s.photoIds)
              const stars = ids.filter((id) => starred.has(id)).length
              return (
                <Card key={s.id} className={cn('p-3', over === s.id && 'ring-4 ring-accent')} {...dropOn(s.id)} data-testid={`side-${idx}`}>
                  <div className="flex items-center gap-2">
                    {renaming === s.id ? (
                      <input
                        autoFocus
                        aria-label="Name of this side"
                        value={s.dividerTitle}
                        onChange={(e) => rename(s.id, e.target.value)}
                        onBlur={() => setRenaming(null)}
                        onKeyDown={(e) => e.key === 'Enter' && setRenaming(null)}
                        className="min-h-tap min-w-0 flex-1 rounded-ui border border-gray-400 bg-white px-3 text-base text-ink"
                      />
                    ) : (
                      <h2 className="look-card-title min-w-0 flex-1 text-ui-section font-semibold text-ink">
                        {sideName(s.dividerTitle)}{' '}
                        <span className="text-ui-base font-normal">
                          {ids.length ? `· ${ids.length} photo${ids.length > 1 ? 's' : ''}${stars ? ` · ${stars} starred` : ''}` : '· no photos yet'}
                        </span>
                      </h2>
                    )}
                    <MoreMenu
                      label={`${sideName(s.dividerTitle)} options`}
                      icon={<span aria-hidden="true">⋯</span>}
                      items={[
                        { key: 'select', label: 'Select all', onSelect: () => select(ids), disabled: !ids.length },
                        { key: 'rename', label: 'Rename', onSelect: () => setRenaming(s.id) },
                        { key: 'up', label: 'Move side up', onSelect: () => shiftSide(idx, -1), disabled: idx === 0 },
                        { key: 'down', label: 'Move side down', onSelect: () => shiftSide(idx, 1), disabled: idx === doc.sections.length - 1 },
                        { key: 'delete', label: 'Delete this side', onSelect: () => void deleteSide(s) },
                      ]}
                    />
                  </div>
                  {stars ? (
                    <Button variant="ghost" size="sm" className="mt-1 !px-0 underline" onClick={() => select(ids.filter((id) => starred.has(id)))}>
                      Select the {stars} starred
                    </Button>
                  ) : null}
                  {ids.length ? <div className="mt-2">{grid(ids, true, 'sm:grid-cols-5 lg:grid-cols-4 xl:grid-cols-6')}</div> : null}
                </Card>
              )
            })}

            <Button
              variant="secondary"
              className="w-full"
              onClick={() =>
                updateDoc((d) => ({
                  ...d,
                  sections: [...d.sections, { id: crypto.randomUUID(), dividerTitle: 'NEW SIDE', dividerSubtitle: '', headerLabel: 'NEW SIDE', photoIds: [] }],
                }))
              }
            >
              Add a side
            </Button>

            <ReportDetails doc={doc} update={updateDoc} photoDate={firstTaken ? formatDate(firstTaken) : null} />
          </div>
        </div>
      </main>

      <BottomBar inlineAt="never" className="block">
        <div className="mx-auto max-w-3xl space-y-2">
          {undo && !picked.length ? (
            <div className="flex items-center justify-between gap-2 text-ui-base font-semibold text-ink">
              <span>{undo.label}</span>
              <Button variant="secondary" size="sm" onClick={undoMove}>
                Undo
              </Button>
            </div>
          ) : null}
          {picked.length ? (
            <>
              <div className="flex gap-2 overflow-x-auto" data-testid="selection-sides">
                {doc.sections.map((sec) => (
                  <Button key={sec.id} variant="secondary" className="shrink-0" onClick={() => move(picked, sec.id)}>
                    {sideName(sec.dividerTitle)}
                  </Button>
                ))}
              </div>
              <div className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                <Button variant="ghost" className="!px-2" onClick={clear} aria-label={`Clear ${picked.length} selected`}>
                  Clear {picked.length}
                </Button>
                <Button className="!px-2" onClick={() => (star(picked, !picked.every((id) => starred.has(id))), clear())}>
                  <StarIcon filled={picked.every((id) => starred.has(id))} />
                  {picked.every((id) => starred.has(id)) ? 'Unstar' : 'Star'}
                </Button>
                <Button className="!px-2" onClick={() => setWordsFor(picked)}>Add words</Button>
                <MoreMenu
                  items={[
                    { key: 'rotate', label: 'Rotate', onSelect: () => updateDoc((d) => rotate(d, picked)) },
                    ...(picked.length === 1 ? [{ key: 'cover', label: 'Use as cover', onSelect: () => updateDoc((d) => ({ ...d, cover: { ...d.cover, heroPhotoId: picked[0] } })) }] : []),
                    { key: 'unsort', label: 'Back to To sort', onSelect: () => move(picked, TO_SORT) },
                    { key: 'delete', label: 'Delete', onSelect: () => void deletePhotos(picked) },
                  ]}
                />
              </div>
            </>
          ) : (
            <div className="flex gap-2">
              <Button size="lg" className="flex-1" onClick={() => void generatePdf()} disabled={!!reading.total || !!busy}>
                {reading.total ? 'Reading photos…' : pdfInfo ? 'Rebuild PDF' : 'Build PDF'}
              </Button>
              {pdfInfo ? (
                <Button size="lg" variant="secondary" onClick={() => void sharePdf()}>
                  Share
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </BottomBar>

      {busy ? (
        <div role="status" className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-white/95 px-6 text-center">
          <p className="text-ui-lg font-semibold text-ink">{busy}</p>
          <div className="h-2 w-60 overflow-hidden rounded-full bg-gray-200"> {/* ui-ok: a progress bar */}
            <div className="h-full w-2/5 animate-pulse rounded-full bg-theme-accent" />
          </div>
        </div>
      ) : null}

      {sendOpen ? (
        <SendSheet
          reportId={props.reportId}
          defaultTo={sentTo || props.customerEmail || ''}
          onClose={() => setSendOpen(false)}
          onSent={(to) => {
            setSentTo(to)
            setSendOpen(false)
            notify(`Sent to ${to}`)
          }}
        />
      ) : null}

      {wordsFor ? (
        <WordsSheet
          count={wordsFor.length}
          chips={chipsFor(wordsFor)}
          onClose={() => setWordsFor(null)}
          onAdd={(words) => {
            updateDoc((d) => addWords(d, wordsFor, words))
            setWordsFor(null)
            clear()
            notify(`Words added to ${wordsFor.length} photo${wordsFor.length > 1 ? 's' : ''}`)
          }}
        />
      ) : null}

      <PhotoLightbox
        photos={viewerEntries}
        open={viewerIndex >= 0}
        index={viewerIndex < 0 ? 0 : viewerIndex}
        onClose={() => setViewerPid(null)}
        onIndexChange={(i) => setViewerPid(viewerEntries[i]?.id ?? null)}
        imageMaxHeight="max(30dvh, calc(100dvh - 440px))"
        footer={viewerFooter}
      />
    </div>
  )
}
