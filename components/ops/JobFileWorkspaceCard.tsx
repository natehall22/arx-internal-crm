'use client'

import { useRoofingWord } from '@/hooks/useOrgFeatures'
import type { DragEvent } from 'react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { multipartFilenameForUpload } from '@/lib/files/storage'
import { documentImageMayShrink, shrinkFileForUpload } from '@/lib/photo-shrink'
import PhotoQueueNotice from '@/components/job/PhotoQueueNotice'
import { useJobPhotoQueue } from '@/components/job/useJobPhotoQueue'
import { uploadToSignedUrl } from '@/lib/supabase/client'
import { pickValidEmail } from '@/lib/email-address'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import PhotoLightbox from '@/components/PhotoLightbox'
import PhotoThumb from '@/components/PhotoThumb'
import { jobPhotoDownloadUrl, jobPhotoOriginalUrl } from '@/lib/ops-job-photo-url'
import { isDealerFeeCostLine } from '@/lib/job-cost-ledger'
import AddCostSheet from './AddCostSheet'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { formatDate as formatCalendarDay } from '@/lib/format'
import { JOB_DOCUMENT_CATEGORIES, documentCategoryLabel, groupDocumentVersions, isDrawingCategory, parseRevisionNote } from '@/lib/files/drawings'
import { COST_FILE_CATEGORY } from '@/lib/files/cost-files'

type PhotoRow = {
  id: string
  photo_tag: string | null
  filename: string
  created_at: string
  uploaded_by: string | null
  uploaded_by_name?: string | null
  /** An insurance job's photo with a separate original file (claim evidence). */
  has_original?: boolean
  /** Small signed preview; null / absent = show the full photo. */
  preview_url?: string | null
}

type DocumentRow = {
  id: string
  title: string | null
  filename: string
  category: string
  document_role: string | null
  version: number
  status: string
  is_protected: boolean
  created_at: string
  updated_at: string
  /** Customer portal: staff chose to show this document to the customer. */
  shared_with_customer?: boolean
  /** The version this one replaced (Replace Version), and its revision date + note (Drawings: lib/files/drawings.ts). */
  parent_document_id?: string | null
  version_note?: string | null
}

type CostLineRow = {
  id: string
  description: string
  amount: number
  cost_type: string
  status: string
  vendor_name?: string | null
  is_system?: boolean
  approved: boolean
}

/** Row from `job_cost_lines` select with `vendors(name)` join */
type JobCostLineQueryRow = {
  id: string
  description: string | null
  amount: unknown
  cost_type: string
  status: string
  approved: boolean
  vendors?: { name?: string | null } | Array<{ name?: string | null }> | null
}

interface JobFileWorkspaceCardProps {
  jobId: string
  userRole: string
  /** When passed from server (`/ops/jobs/[id]`), aligns with jobs:financials:view; otherwise falls back to legacy roles. */
  canSeeJobFinancialAmounts?: boolean
  /** May attach receipts to a cost line or replace one: the page's `canViewJobBilling`, the routes' own rule (mayRecordJobCosts). */
  canAddCostFiles?: boolean
  jobStatus?: string | null
  customerEmail?: string | null
  registerOpenCostAttachmentShortcut?: (openPicker: (() => void) | null) => void
  registerOpenAddCostShortcut?: (openForm: (() => void) | null) => void
  dealerFeeAmount?: number | null
  /** Bumped by the job page when the Materials card changed the cost ledger. */
  ledgerVersion?: number
  /** Called after this card adds or reviews a cost line, so the Materials/Financials cards reload. */
  onLedgerMutated?: () => void
  /** Which parts to show. Default: all three (classic Photos & files card). */
  sections?: Array<'photos' | 'documents' | 'costs'>
  /** Insurance job: photos and documents here are claim evidence and upload as the original file (no resize). */
  claimEvidence?: boolean
  /** Job-page v2: no card chrome or long help text, photos as a tappable grid. */
  compact?: boolean
  /** Drawings: after a new revision of a drawing, offer "Make a change order?" (opens the job's existing change-order form). Absent = no offer. */
  onMakeChangeOrder?: () => void
  /** The page already has the cost list with its own "+ Add a cost": here only the receipts and review table, and nothing while there are no costs. */
  ledgerElsewhere?: boolean
}

type StatusMessage = {
  type: 'success' | 'error'
  text: string
} | null

function formatDate(value: string | null | undefined) {
  if (!value) return '-'
  return new Date(value).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function isSystemCostLine(line: Pick<CostLineRow, 'is_system' | 'description'>): boolean {
  return Boolean(line.is_system) || isDealerFeeCostLine(line)
}

function formatCurrency(amount: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(amount || 0)
}

function formatUserDisplay(uploadedByName?: string | null) {
  if (!uploadedByName) return 'Unknown'
  return uploadedByName
}

function isImageFile(file: File) {
  if (file.type.startsWith('image/')) return true
  return /\.(heic|heif|jpg|jpeg|png|gif|webp|bmp|tiff?)$/i.test(file.name)
}

function hasFilePayload(e: DragEvent) {
  return e.dataTransfer.types.includes('Files')
}

/**
 * Upload routes return JSON; reverse proxies (e.g. Vercel) may respond with plain text on limits
 * (e.g. "413 Request Entity Too Large") before the handler runs — `response.json()` then throws
 * "Unexpected token 'R'..." which is confusing.
 */
async function parseUploadResponseJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    const t = text.replace(/\s+/g, ' ').trim()
    const tooLarge =
      response.status === 413 ||
      /request entity too large|payload too large|body exceeded|max body/i.test(t)
    if (tooLarge) {
      throw new Error(
        'This file exceeds the server upload size limit (often about 4.5 MB on typical hosted deployments). Compress the image or use a smaller file.'
      )
    }
    throw new Error(t.slice(0, 200) || `Upload failed (HTTP ${response.status})`)
  }
}

async function fetchOpsJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, credentials: 'include' })
  const data = await parseUploadResponseJson(response)
  if (!response.ok) {
    throw new Error(String(data.error || 'Request failed'))
  }
  return data
}

export default function JobFileWorkspaceCard({
  jobId,
  userRole,
  canSeeJobFinancialAmounts,
  canAddCostFiles = true,
  jobStatus,
  customerEmail,
  registerOpenCostAttachmentShortcut,
  registerOpenAddCostShortcut,
  dealerFeeAmount,
  ledgerVersion = 0,
  onLedgerMutated,
  sections,
  claimEvidence = false,
  compact = false,
  onMakeChangeOrder,
  ledgerElsewhere = false,
}: JobFileWorkspaceCardProps) {
  const rw = useRoofingWord()
  const show = (name: 'photos' | 'documents' | 'costs') => !sections || sections.includes(name)

  const [loading, setLoading] = useState(true)
  const [photos, setPhotos] = useState<PhotoRow[]>([])
  const [documents, setDocuments] = useState<DocumentRow[]>([])
  const [portalShare, setPortalShare] = useState<{ on: boolean; canShare: boolean } | null>(null)
  const [costLines, setCostLines] = useState<CostLineRow[]>([])
  const [attachmentCountByLine, setAttachmentCountByLine] = useState<Record<string, number>>({})
  const [tableUnavailable, setTableUnavailable] = useState(false)
  const [uploadingDocument, setUploadingDocument] = useState(false)
  const [certificateBusy, setCertificateBusy] = useState(false)
  const [uploadingCostAttachment, setUploadingCostAttachment] = useState(false)
  const [replacingDocumentId, setReplacingDocumentId] = useState<string | null>(null)
  const [photoTag, setPhotoTag] = useState('general')
  const [jobPhotoLightboxOpen, setJobPhotoLightboxOpen] = useState(false)
  const [jobPhotoLightboxIndex, setJobPhotoLightboxIndex] = useState(0)
  const [documentCategory, setDocumentCategory] = useState('misc')
  const [documentRole, setDocumentRole] = useState('')
  const [documentTitle, setDocumentTitle] = useState('')
  const [documentDescription, setDocumentDescription] = useState('')
  const [pendingDocumentFiles, setPendingDocumentFiles] = useState<File[]>([])
  // Drawings: revision date + note on the first upload and on each new revision (Replace Version).
  const [revisionDate, setRevisionDate] = useState('')
  const [revisionNote, setRevisionNote] = useState('')
  const [pendingRevision, setPendingRevision] = useState<{ doc: DocumentRow; file: File; date: string; note: string } | null>(null)
  const [changeOrderOffer, setChangeOrderOffer] = useState<string | null>(null)
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({})
  const documentGroups = useMemo(() => groupDocumentVersions(documents), [documents])
  const [selectedCostLineId, setSelectedCostLineId] = useState('')
  const [statusMessage, setStatusMessage] = useState<StatusMessage>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const documentInputRef = useRef<HTMLInputElement>(null)
  const costAttachmentInputRef = useRef<HTMLInputElement>(null)
  const photoDragDepth = useRef(0)
  const documentDragDepth = useRef(0)
  const costDragDepth = useRef(0)
  const [photoDropActive, setPhotoDropActive] = useState(false)
  const [documentDropActive, setDocumentDropActive] = useState(false)
  const [costDropActive, setCostDropActive] = useState(false)
  const [showAddCostForm, setShowAddCostForm] = useState(false)
  const [approvingLineId, setApprovingLineId] = useState<string | null>(null)
  async function toggleShared(docId: string, shared: boolean) {
    setDocuments((list) => list.map((d) => (d.id === docId ? { ...d, shared_with_customer: shared } : d)))
    const res = await fetch('/api/portal-sharing', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: docId, shared }) }).catch(() => null)
    if (!res?.ok) {
      setDocuments((list) => list.map((d) => (d.id === docId ? { ...d, shared_with_customer: !shared } : d)))
      setStatusMessage({ type: 'error', text: 'Could not change what the customer sees. Please try again.' })
    }
  }
  const completionCertificate = documents.find((doc) => doc.category === 'completion_certificate')

  /** Match API/email route (allows complete | collected); tolerate odd casing/spacing from clients. */
  const normalizedProductionStatus =
    typeof jobStatus === 'string'
      ? jobStatus.trim().toLowerCase().replace(/\s+/g, '_')
      : ''
  const canEmailCompletionCertificate =
    normalizedProductionStatus === 'complete' || normalizedProductionStatus === 'collected'

  const customerCertificateRecipient = useMemo(() => pickValidEmail(customerEmail), [customerEmail])

  const [certWorkDescription, setCertWorkDescription] = useState('')
  const [certJobTypePlaceholder, setCertJobTypePlaceholder] = useState('')
  /** Guards against POSTing the empty initial state over an existing override before the GET below resolves. */
  const [certMetaLoaded, setCertMetaLoaded] = useState(false)

  useEffect(() => {
    let alive = true
    fetch(`/api/ops/jobs/${jobId}/completion-certificate`, { method: 'GET', cache: 'no-store' })
      .then((response) => response.json().catch(() => ({})))
      .then((data) => {
        if (!alive) return
        setCertWorkDescription(typeof data?.work_description === 'string' ? data.work_description : '')
        setCertJobTypePlaceholder(typeof data?.job_type === 'string' ? data.job_type : '')
        setCertMetaLoaded(true)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [jobId])

  const loadData = async (aliveRef?: { current: boolean }, options?: { keepLoadedUI?: boolean }) => {
    if (!options?.keepLoadedUI) {
      setLoading(true)
    }
    setTableUnavailable(false)

    const photosPromise = fetch(`/api/ops/jobs/${jobId}/photos`, {
      method: 'GET',
      cache: 'no-store',
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          return {
            data: null,
            error: {
              message: data?.error || 'Failed to load photos',
              code: data?.code || null,
            },
          }
        }
        return { data: (data?.photos || []) as PhotoRow[], error: null }
      })
      .catch((error: any) => ({
        data: null,
        error: { message: error?.message || 'Failed to load photos', code: null },
      }))

    const [photosRes, docsRes, costRes] = await Promise.all([
      photosPromise,
      fetch(`/api/ops/jobs/${jobId}/documents`, {
        method: 'GET',
        cache: 'no-store',
      })
        .then(async (response) => {
          const data = await response.json().catch(() => ({}))
          if (!response.ok) {
            return {
              data: null,
              error: {
                message: data?.error || 'Failed to load documents',
                code: data?.code || null,
              },
            }
          }
          return { data: (data?.documents || []) as DocumentRow[], error: null, portal: (data?.portal ?? null) as { on: boolean; canShare: boolean } | null }
        })
        .catch((error: any) => ({
          data: null,
          error: { message: error?.message || 'Failed to load documents', code: null },
        })),
      // Authenticated route, not the browser/anon client: the session lives in an
      // httpOnly cookie the browser client cannot read, so its reads run as anon
      // and this table's org-scoped RLS returned nothing on every job.
      fetch(`/api/ops/jobs/${jobId}/cost-lines`, { method: 'GET', cache: 'no-store' })
        .then(async (response) => {
          const data = await response.json().catch(() => ({}))
          // Photos and documents do not need the costs: refused (not in the plan) must not fail the whole card.
          if (response.status === 403 && sections && !sections.includes('costs')) return { data: [] as JobCostLineQueryRow[], error: null }
          if (!response.ok) {
            return {
              data: null,
              error: { message: data?.error || 'Failed to load cost lines', code: data?.code || null },
            }
          }
          return {
            data: (data?.costLines || []) as JobCostLineQueryRow[],
            attachmentCounts: (data?.attachmentCounts && typeof data.attachmentCounts === 'object' ? data.attachmentCounts : {}) as Record<string, number>,
            error: null,
          }
        })
        .catch((error: any) => ({
          data: null,
          error: { message: error?.message || 'Failed to load cost lines', code: null },
        })),
    ])

    if (aliveRef && !aliveRef.current) return

    // If migration isn't applied in an environment yet, show a safe empty-state note.
    const anyMissingTable =
      photosRes.error?.code === 'PGRST205' ||
      docsRes.error?.code === 'PGRST205' ||
      costRes.error?.code === 'PGRST205'

    if (anyMissingTable) {
      setTableUnavailable(true)
      setPhotos([])
      setDocuments([])
      setCostLines([])
      setAttachmentCountByLine({})
      setLoading(false)
      return
    }

    const unexpectedReadError = photosRes.error || docsRes.error || costRes.error
    if (unexpectedReadError) {
      setStatusMessage({
        type: 'error',
        text: 'Could not load workspace data. Please refresh and try again.',
      })
      setLoading(false)
      return
    }

    setPhotos((photosRes.data || []) as PhotoRow[])
    setDocuments((docsRes.data || []) as DocumentRow[])
    setPortalShare('portal' in docsRes && docsRes.portal ? docsRes.portal : null)

    const normalizedCostLines: CostLineRow[] = ((costRes.data || []) as JobCostLineQueryRow[]).map(
      (row) => ({
        id: row.id,
        description: row.description ?? '',
        amount: Number(row.amount || 0),
        cost_type: row.cost_type,
        status: row.status,
        approved: row.approved,
        vendor_name: Array.isArray(row.vendors) ? row.vendors[0]?.name || null : row.vendors?.name || null,
        is_system: isDealerFeeCostLine(row),
      })
    )
    const hasPersistedDealerFee = normalizedCostLines.some((line) => isSystemCostLine(line))
    const displayCostLines: CostLineRow[] =
      dealerFeeAmount != null && dealerFeeAmount > 0 && !hasPersistedDealerFee
        ? [
            {
              id: 'system-lender-dealer-fee',
              description: 'Lender / dealer fee',
              amount: Number(dealerFeeAmount || 0),
              cost_type: 'misc',
              status: 'active',
              vendor_name: null,
              is_system: true,
              approved: true,
            },
            ...normalizedCostLines,
          ]
        : normalizedCostLines
    setCostLines(displayCostLines)
    const firstAttachableLine = displayCostLines.find((line) => !isSystemCostLine(line))
    setSelectedCostLineId((prev) => {
      if (prev && displayCostLines.some((line) => line.id === prev && !isSystemCostLine(line))) return prev
      return firstAttachableLine?.id || ''
    })

    // Counts come with the cost lines (GET /api/ops/jobs/[id]/cost-lines): the browser holds no database session.
    setAttachmentCountByLine('attachmentCounts' in costRes && costRes.attachmentCounts ? costRes.attachmentCounts : {})

    setLoading(false)
  }

  useEffect(() => {
    const aliveRef = { current: true }
    loadData(aliveRef)

    return () => {
      aliveRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId])

  // The Materials card shares this ledger; reload quietly when it changes it.
  useEffect(() => {
    if (ledgerVersion === 0) return
    void loadData(undefined, { keepLoadedUI: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledgerVersion])

  useEffect(() => {
    if (!registerOpenCostAttachmentShortcut) return

    const openCostAttachmentPicker = () => {
      if (tableUnavailable || uploadingCostAttachment || !selectedCostLineId || !canAddCostFiles) return
      costAttachmentInputRef.current?.click()
    }

    registerOpenCostAttachmentShortcut(openCostAttachmentPicker)
    return () => {
      registerOpenCostAttachmentShortcut(null)
    }
  }, [registerOpenCostAttachmentShortcut, tableUnavailable, uploadingCostAttachment, selectedCostLineId, canAddCostFiles])

  useEffect(() => {
    if (!registerOpenAddCostShortcut) return

    const openAddCostForm = () => {
      if (tableUnavailable) return
      setShowAddCostForm(true)
    }

    registerOpenAddCostShortcut(openAddCostForm)
    return () => {
      registerOpenAddCostShortcut(null)
    }
  }, [registerOpenAddCostShortcut, tableUnavailable])

  // Photos are saved on the phone first and uploaded from there, so a bad signal on a roof never loses them.
  const photoQueue = useJobPhotoQueue(jobId, () => void loadData(undefined, { keepLoadedUI: true }), show('photos'), claimEvidence)
  const uploadingPhoto = photoQueue.flushing
  const handlePhotosSelected = async (fileList?: FileList | null) => {
    const files = fileList ? Array.from(fileList).filter((f) => f.size > 0) : []
    if (files.length === 0) return
    setStatusMessage(null)
    try {
      await photoQueue.add(files, { tag: photoTag, workOrderId: null })
    } catch (error: any) {
      setStatusMessage({ type: 'error', text: error?.message || 'Could not save the photos' })
    }
    if (photoInputRef.current) photoInputRef.current.value = ''
  }

  const handleDocumentsSelected = (fileList?: FileList | null) => {
    const files = fileList ? Array.from(fileList).filter((f) => f.size > 0) : []
    if (files.length === 0) return
    setPendingDocumentFiles(files)
    setStatusMessage(null)
    if (documentInputRef.current) documentInputRef.current.value = ''
  }

  const handleDocumentUpload = async () => {
    if (pendingDocumentFiles.length === 0) return
    setUploadingDocument(true)
    setStatusMessage(null)
    const files = pendingDocumentFiles
    let ok = 0
    let firstError = ''
    for (let i = 0; i < files.length; i++) {
      const original = files[i]
      try {
        // Pictures in plain "misc" documents only; paperwork categories, signed copies, PDFs and other files keep full size.
        const file = documentImageMayShrink(documentCategory, documentRole, claimEvidence) ? await shrinkFileForUpload(original) : original
        const safeName = multipartFilenameForUpload(file, `document_${i + 1}`)
        const baseTitle =
          files.length === 1 && documentTitle.trim()
            ? documentTitle.trim()
            : original.name.replace(/\.[^.]+$/, '') || original.name

        const regBody: Record<string, string | null | undefined> = { filename: safeName }
        if (documentRole) regBody.document_role = documentRole

        const reg = await fetchOpsJson(`/api/ops/jobs/${jobId}/documents/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(regBody),
        })
        const documentId = String(reg.documentId)
        const storagePath = String(reg.storagePath)
        const bucket = String(reg.bucket)
        const signedUploadToken = String(reg.signedUploadToken)

        const { error: uploadError } = await uploadToSignedUrl(bucket, storagePath, signedUploadToken, file, {
            contentType: file.type || 'application/octet-stream',
          })
        if (uploadError) throw new Error(uploadError.message)

        await fetchOpsJson(`/api/ops/jobs/${jobId}/documents/finalize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            documentId,
            category: documentCategory,
            title: baseTitle,
            description: documentDescription || null,
            document_role: documentRole || null,
            linked_record_type: null,
            linked_record_id: null,
            mime_type: file.type || null,
            file_size: file.size,
            ...(isDrawingCategory(documentCategory) ? { revision_date: revisionDate || null, revision_note: revisionNote || null } : {}),
          }),
        })
        ok++
      } catch (error: any) {
        if (!firstError) firstError = error?.message || 'Document upload failed.'
      }
    }

    if (ok === files.length) {
      setDocumentTitle('')
      setDocumentDescription('')
      setDocumentRole('')
      setDocumentCategory('misc')
      setRevisionDate('')
      setRevisionNote('')
      setPendingDocumentFiles([])
    }
    setStatusMessage({
      type: ok < files.length ? 'error' : 'success',
      text:
        ok === files.length
          ? ok === 1
            ? 'Document uploaded successfully.'
            : `Uploaded ${ok} documents successfully.`
          : `Uploaded ${ok} of ${files.length}.${firstError ? ` ${firstError}` : ''}`,
    })
    await loadData(undefined, { keepLoadedUI: true })
    setUploadingDocument(false)
  }

  const handleCostAttachmentsSelected = async (fileList?: FileList | null) => {
    const files = fileList ? Array.from(fileList).filter((f) => f.size > 0) : []
    if (files.length === 0 || !selectedCostLineId) return
    setUploadingCostAttachment(true)
    setStatusMessage(null)
    let ok = 0
    let firstError = ''
    for (let i = 0; i < files.length; i++) {
      const original = files[i]
      try {
        const file = await shrinkFileForUpload(original) // receipts shot on a phone: pictures only
        const safeName = multipartFilenameForUpload(file, `attachment_${i + 1}`)
        const reg = await fetchOpsJson(`/api/ops/jobs/${jobId}/cost-attachments/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: safeName,
            job_cost_line_id: selectedCostLineId,
          }),
        })
        const attachmentId = String(reg.attachmentId)
        const documentId = String(reg.documentId)
        const storagePath = String(reg.storagePath)
        const bucket = String(reg.bucket)
        const signedUploadToken = String(reg.signedUploadToken)

        const { error: uploadError } = await uploadToSignedUrl(bucket, storagePath, signedUploadToken, file, {
            contentType: file.type || 'application/octet-stream',
          })
        if (uploadError) throw new Error(uploadError.message)

        await fetchOpsJson(`/api/ops/jobs/${jobId}/cost-attachments/finalize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            attachmentId,
            documentId,
            job_cost_line_id: selectedCostLineId,
            mime_type: file.type || null,
            file_size: file.size,
          }),
        })
        ok++
      } catch (error: any) {
        if (!firstError) firstError = error?.message || 'Upload failed'
      }
    }

    setStatusMessage({
      type: ok < files.length ? 'error' : 'success',
      text:
        ok === files.length
          ? ok === 1
            ? 'Cost attachment uploaded successfully.'
            : `Uploaded ${ok} attachments successfully.`
          : `Uploaded ${ok} of ${files.length}.${firstError ? ` ${firstError}` : ''}`,
    })
    await loadData(undefined, { keepLoadedUI: true })
    setUploadingCostAttachment(false)
    if (costAttachmentInputRef.current) costAttachmentInputRef.current.value = ''
  }

  /** Replace Version: a drawing first asks for its revision date + note; any other file goes straight up (as before). */
  const pickReplacement = (doc: DocumentRow, file?: File | null) => {
    if (!file) return
    setChangeOrderOffer(null)
    if (isDrawingCategory(doc.category)) setPendingRevision({ doc, file, date: '', note: '' })
    else void handleReplaceDocument(doc.id, file)
  }

  const handleReplaceDocument = async (documentId: string, file?: File | null, revision?: { date: string; note: string; category: string }) => {
    if (!file) return
    setReplacingDocumentId(documentId)
    setStatusMessage(null)
    try {
      const safeName = multipartFilenameForUpload(file, 'document')
      const reg = await fetchOpsJson(`/api/ops/jobs/${jobId}/documents/${documentId}/replace/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: safeName }),
      })
      const newDocumentId = String(reg.newDocumentId)
      const storagePath = String(reg.storagePath)
      const bucket = String(reg.bucket)
      const signedUploadToken = String(reg.signedUploadToken)

      const { error: uploadError } = await uploadToSignedUrl(bucket, storagePath, signedUploadToken, file, {
          contentType: file.type || 'application/octet-stream',
        })
      if (uploadError) throw new Error(uploadError.message)

      await fetchOpsJson(`/api/ops/jobs/${jobId}/documents/${documentId}/replace/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newDocumentId,
          mime_type: file.type || null,
          file_size: file.size,
          ...(revision ? { revision_date: revision.date || null, revision_note: revision.note || null } : {}),
        }),
      })

      setStatusMessage({
        type: 'success',
        text: 'New version uploaded. The older version is under History.',
      })
      setPendingRevision(null)
      // A new revision of the drawings may change the price: offer the change order (a prompt only; nothing is made).
      if (revision?.category === 'drawings' && onMakeChangeOrder) setChangeOrderOffer(documentId)
      await loadData(undefined, { keepLoadedUI: true })
    } catch (error: any) {
      setStatusMessage({
        type: 'error',
        text: error?.message || 'Document replacement failed. Please try again.',
      })
    } finally {
      setReplacingDocumentId(null)
    }
  }

  const handleGenerateCompletionCertificate = async (force = false) => {
    setCertificateBusy(true)
    setStatusMessage(null)
    try {
      await fetchOpsJson(`/api/ops/jobs/${jobId}/completion-certificate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(certMetaLoaded ? { force, work_description: certWorkDescription } : { force }),
      })
      setStatusMessage({
        type: 'success',
        text: force
          ? 'Certificate regenerated and attached to the customer file.'
          : 'Certificate attached to the customer file.',
      })
      await loadData(undefined, { keepLoadedUI: true })
    } catch (error: any) {
      setStatusMessage({
        type: 'error',
        text: error?.message || 'Could not generate certificate.',
      })
    } finally {
      setCertificateBusy(false)
    }
  }

  const handleEmailCompletionCertificate = async () => {
    if (!customerCertificateRecipient) {
      setStatusMessage({
        type: 'error',
        text: 'Add an email on the customer record before emailing the certificate.',
      })
      return
    }
    setCertificateBusy(true)
    setStatusMessage(null)
    try {
      const data = await fetchOpsJson(`/api/ops/jobs/${jobId}/completion-certificate/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const sentTo =
        typeof data.sent_to === 'string' && data.sent_to.trim()
          ? data.sent_to.trim()
          : customerCertificateRecipient
      setStatusMessage({
        type: 'success',
        text: `Certificate emailed to the customer at ${sentTo}.`,
      })
      await loadData(undefined, { keepLoadedUI: true })
    } catch (error: any) {
      setStatusMessage({
        type: 'error',
        text: error?.message || 'Could not email certificate.',
      })
    } finally {
      setCertificateBusy(false)
    }
  }

  const fileListFromFiles = (files: File[]) => {
    const dt = new DataTransfer()
    files.forEach((f) => dt.items.add(f))
    return dt.files
  }

  const resetPhotoDrag = () => {
    photoDragDepth.current = 0
    setPhotoDropActive(false)
  }

  const onPhotoDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingPhoto) return
    e.preventDefault()
    e.stopPropagation()
    photoDragDepth.current += 1
    setPhotoDropActive(true)
  }

  const onPhotoDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    photoDragDepth.current -= 1
    if (photoDragDepth.current <= 0) {
      photoDragDepth.current = 0
      setPhotoDropActive(false)
    }
  }

  const onPhotoDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingPhoto) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }

  const onPhotoDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingPhoto) return
    e.preventDefault()
    e.stopPropagation()
    resetPhotoDrag()
    const images = Array.from(e.dataTransfer.files).filter(isImageFile)
    if (images.length === 0) {
      setStatusMessage({ type: 'error', text: 'Drop image files only for photos.' })
      return
    }
    void handlePhotosSelected(fileListFromFiles(images))
  }

  const resetDocumentDrag = () => {
    documentDragDepth.current = 0
    setDocumentDropActive(false)
  }

  const onDocumentDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingDocument) return
    e.preventDefault()
    e.stopPropagation()
    documentDragDepth.current += 1
    setDocumentDropActive(true)
  }

  const onDocumentDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    documentDragDepth.current -= 1
    if (documentDragDepth.current <= 0) {
      documentDragDepth.current = 0
      setDocumentDropActive(false)
    }
  }

  const onDocumentDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingDocument) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }

  const onDocumentDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingDocument) return
    e.preventDefault()
    e.stopPropagation()
    resetDocumentDrag()
    const files = Array.from(e.dataTransfer.files).filter((f) => f.size > 0)
    if (files.length === 0) return
    handleDocumentsSelected(fileListFromFiles(files))
  }

  const resetCostDrag = () => {
    costDragDepth.current = 0
    setCostDropActive(false)
  }

  const hasAttachableCostLines = canAddCostFiles && costLines.some((line) => !isSystemCostLine(line))

  const onCostDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingCostAttachment || !hasAttachableCostLines) return
    e.preventDefault()
    e.stopPropagation()
    costDragDepth.current += 1
    setCostDropActive(true)
  }

  const onCostDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    costDragDepth.current -= 1
    if (costDragDepth.current <= 0) {
      costDragDepth.current = 0
      setCostDropActive(false)
    }
  }

  const onCostDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingCostAttachment || !hasAttachableCostLines) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }

  const onCostDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFilePayload(e) || tableUnavailable || uploadingCostAttachment || !hasAttachableCostLines) return
    e.preventDefault()
    e.stopPropagation()
    resetCostDrag()
    if (!selectedCostLineId) {
      setStatusMessage({ type: 'error', text: 'Select a cost line before dropping attachments.' })
      return
    }
    const files = Array.from(e.dataTransfer.files).filter((f) => f.size > 0)
    if (files.length === 0) return
    void handleCostAttachmentsSelected(fileListFromFiles(files))
  }

  const legacyRoleFinancialAmountAccess =
    isOrgSuperuserRoleSlug(userRole) || userRole === 'operations'

  const canSeeAmounts =
    typeof canSeeJobFinancialAmounts === 'boolean'
      ? canSeeJobFinancialAmounts
      : legacyRoleFinancialAmountAccess

  const canApproveCostLines = isPayrollAdminRole(userRole)

  const handleSetCostLineApproved = async (lineId: string, approved: boolean) => {
    if (approvingLineId) return
    setApprovingLineId(lineId)
    setStatusMessage(null)
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/cost-lines/${lineId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ approved }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Could not update cost line')
      await loadData(undefined, { keepLoadedUI: true })
      onLedgerMutated?.()
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err?.message || 'Could not update cost line' })
    } finally {
      setApprovingLineId(null)
    }
  }

  const canReplaceProtectedDocuments =
    isOrgSuperuserRoleSlug(userRole) ||
    userRole === 'operations' ||
    userRole === 'regional_manager'

  /** Drawings: "Rev Dec 20, 2026 · Moved the garage door" under a version that has one. */
  const revisionLine = (doc: DocumentRow) => {
    const rev = parseRevisionNote(doc.version_note)
    if (!rev.date && !rev.note) return null
    return (
      <p className="text-sm text-gray-800" data-testid="revision-line">
        {[rev.date ? `Rev ${formatCalendarDay(rev.date)}` : null, rev.note].filter(Boolean).join(' · ')}
      </p>
    )
  }

  /** Replace Version on the current version only (a drawing asks for its revision date + note first). */
  const replaceControl = (doc: DocumentRow, className: string) =>
    doc.status !== 'active' ? null : !canAddCostFiles && doc.category === COST_FILE_CATEGORY ? null : doc.is_protected && !canReplaceProtectedDocuments ? (
      <span className="text-xs text-gray-700">Restricted (protected doc)</span>
    ) : (
      <label className={className}>
        {replacingDocumentId === doc.id ? 'Replacing...' : isDrawingCategory(doc.category) ? 'New revision' : 'Replace Version'}
        <input
          type="file"
          className="hidden"
          disabled={replacingDocumentId !== null}
          onChange={(e) => {
            pickReplacement(doc, e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </label>
    )

  const historyToggle = (docId: string, count: number) =>
    count > 0 ? (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={openHistory[docId] === true}
        onClick={() => setOpenHistory((h) => ({ ...h, [docId]: !h[docId] }))}
        data-testid="document-history-toggle"
      >
        {openHistory[docId] ? 'Hide history' : `History (${count})`}
      </Button>
    ) : null

  /** Older versions, newest first: open, version, revision date + note, when it was uploaded. */
  const historyList = (history: DocumentRow[]) => (
    <ul className="mt-1 space-y-2 border-l-2 border-gray-300 pl-3" data-testid="document-history">
      {history.map((old) => (
        <li key={old.id} className="text-sm text-gray-900">
          <a href={`/api/ops/jobs/${jobId}/documents/${old.id}/download`} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center break-words text-brand-800 underline underline-offset-2">
            {`v${old.version} · ${old.title || old.filename}`}
          </a>
          {revisionLine(old)}
          <p className="text-gray-700">{`Uploaded ${formatDate(old.created_at)}`}</p>
        </li>
      ))}
    </ul>
  )

  return (
    <div className={compact ? 'min-w-0 max-w-full' : 'min-w-0 max-w-full bg-white rounded-xl shadow-sm border p-4 sm:p-6'}>
      {!compact && (
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-gray-900">Job Files Workspace</h2>
            <p className="text-sm text-gray-600 mt-1">
              Photos, documents, and cost records for this job.
            </p>
          </div>
        </div>
      )}

      {tableUnavailable && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          This workspace will appear after the latest database migration is applied.
        </div>
      )}

      {statusMessage && (
        <div
          className={`mb-4 rounded-lg border p-3 text-sm ${
            statusMessage.type === 'success'
              ? 'border-green-200 bg-green-50 text-green-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      <div className="space-y-6">
        {show('photos') && (
        <section>
          <div className="flex items-center justify-between gap-3 mb-2">
            <h3 className="text-sm sm:text-base font-semibold text-gray-900">Photos</h3>
            <div className="flex items-center gap-2">
              <label className="sr-only" htmlFor="job-photo-tag-select">
                Photo type
              </label>
              <select
                id="job-photo-tag-select"
                value={photoTag}
                onChange={(e) => setPhotoTag(e.target.value)}
                className="text-sm border rounded-lg px-2 py-2 text-gray-900"
              >
                <option value="general">General</option>
                <option value="before">Before</option>
                <option value="progress">Progress</option>
                <option value="after">After</option>
                <option value="final">Final</option>
              </select>
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                disabled={uploadingPhoto || tableUnavailable}
                className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink"
              >
                {uploadingPhoto ? 'Uploading…' : 'Add photos'}
              </button>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => void handlePhotosSelected(e.target.files)}
              />
            </div>
          </div>
          <PhotoQueueNotice queue={photoQueue} className="mb-3" />
          {!compact && (
          <p className="text-xs text-gray-700 mb-3">
            Upload before/progress/final photos so office and production can track the job clearly. Select multiple
            images in the file picker (Shift- or Cmd/Ctrl-click) or drag files into the area below. Click a filename to
            open the photo viewer and step through all job photos with arrow keys.
          </p>
          )}

          <div
            className={`rounded-lg border-2 border-dashed transition-colors ${
              photoDropActive ? 'border-brand-600 bg-brand-50/90' : 'border-gray-200'
            }`}
            onDragEnter={onPhotoDragEnter}
            onDragLeave={onPhotoDragLeave}
            onDragOver={onPhotoDragOver}
            onDrop={onPhotoDrop}
            role="region"
            aria-label="Photo drop zone"
          >
            {photoDropActive && (
              <p className="text-center text-sm font-medium text-brand-900 py-2 border-b border-brand-200/80">
                Drop images to upload with the selected photo type
              </p>
            )}
            {loading ? (
              <p className="text-sm text-gray-700 p-4">Loading photos...</p>
            ) : photos.length === 0 ? (
              <div className="p-4 text-sm text-gray-600">
                <p className="mb-1">No photos yet.</p>
                <p>Use &quot;Add photos&quot; or drag image files here (HEIC, JPEG, PNG, etc.).</p>
              </div>
            ) : compact ? (
              <ul className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2 p-2">
                {photos.map((photo, idx) => (
                  <li key={photo.id}>
                    <button
                      type="button"
                      className="relative block w-full aspect-square overflow-hidden rounded-lg bg-gray-100 focus:outline-none focus:ring-2 focus:ring-brand-600"
                      aria-label={`Open photo ${photo.filename}`}
                      onClick={() => {
                        setJobPhotoLightboxIndex(idx)
                        setJobPhotoLightboxOpen(true)
                      }}
                    >
                      <PhotoThumb preview={photo.preview_url} full={jobPhotoDownloadUrl(jobId, photo.id)} alt="" className="h-full w-full object-cover" />
                      <span className="absolute inset-x-0 bottom-0 bg-black/70 px-1.5 py-0.5 text-left text-xs text-white capitalize">
                        {photo.photo_tag || 'general'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="overflow-x-auto rounded-md border border-gray-200 m-2">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Type</th>
                      <th className="text-left px-3 py-2 font-medium">File</th>
                      <th className="text-left px-3 py-2 font-medium">Uploaded</th>
                      <th className="text-left px-3 py-2 font-medium">By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {photos.map((photo) => (
                      <tr key={photo.id} className="border-t">
                        <td className="px-3 py-2 text-gray-700">{photo.photo_tag || 'general'}</td>
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            className="text-brand-800 hover:text-brand-900 underline underline-offset-2 text-left"
                            onClick={() => {
                              const idx = photos.findIndex((p) => p.id === photo.id)
                              setJobPhotoLightboxIndex(idx >= 0 ? idx : 0)
                              setJobPhotoLightboxOpen(true)
                            }}
                          >
                            {photo.filename}
                          </button>
                        </td>
                        <td className="px-3 py-2 text-gray-700">{formatDate(photo.created_at)}</td>
                        <td className="px-3 py-2 text-gray-700">{formatUserDisplay(photo.uploaded_by_name)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <PhotoLightbox
            photos={photos.map((p) => ({
              id: p.id,
              src: jobPhotoDownloadUrl(jobId, p.id),
              href: jobPhotoDownloadUrl(jobId, p.id),
              originalHref: p.has_original ? jobPhotoOriginalUrl(jobId, p.id) : null,
              title: p.filename,
              caption: p.photo_tag || 'general',
            }))}
            open={jobPhotoLightboxOpen}
            index={jobPhotoLightboxIndex}
            onClose={() => setJobPhotoLightboxOpen(false)}
            onIndexChange={setJobPhotoLightboxIndex}
          />
        </section>
        )}

        {show('documents') && (
        <section>
          <div className="flex items-center justify-between gap-3 mb-2">
            <h3 className="text-sm sm:text-base font-semibold text-gray-900">Documents</h3>
            <button
              type="button"
              onClick={() => documentInputRef.current?.click()}
              disabled={uploadingDocument || tableUnavailable}
              className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink"
            >
              Upload files
            </button>
          </div>
          <input
            ref={documentInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => handleDocumentsSelected(e.target.files)}
          />
          {pendingDocumentFiles.length > 0 && (
            <div className="mb-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
              <p className="text-sm text-gray-700 mb-2">
                {pendingDocumentFiles.length === 1 ? (
                  <>
                    Selected file:{' '}
                    <span className="font-medium">{pendingDocumentFiles[0].name}</span>
                  </>
                ) : (
                  <>
                    <span className="font-medium">{pendingDocumentFiles.length} files selected</span>
                    <span className="block mt-1 text-xs text-gray-600 max-h-24 overflow-y-auto">
                      {pendingDocumentFiles.map((f) => f.name).join(', ')}
                    </span>
                  </>
                )}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 mb-2">
                <input
                  type="text"
                  value={documentTitle}
                  onChange={(e) => setDocumentTitle(e.target.value)}
                  placeholder={
                    pendingDocumentFiles.length > 1
                      ? 'Title (single file only; batch uses filenames)'
                      : 'Title (optional)'
                  }
                  className="text-sm border rounded-lg px-2 py-2 text-gray-900"
                />
                <select
                  value={documentCategory}
                  onChange={(e) => setDocumentCategory(e.target.value)}
                  className="text-sm border rounded-lg px-2 py-2 text-gray-900"
                >
                  {JOB_DOCUMENT_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
                <select
                  value={documentRole}
                  onChange={(e) => setDocumentRole(e.target.value)}
                  className="text-sm border rounded-lg px-2 py-2 text-gray-900"
                >
                  <option value="">No linked role</option>
                  <option value="draft">Draft</option>
                  <option value="signed_executed">Signed / Executed</option>
                  <option value="supporting_attachment">Supporting Attachment</option>
                  <option value="customer_copy">Customer Copy</option>
                  <option value="internal_copy">Internal Copy</option>
                </select>
                <input
                  type="text"
                  value={documentDescription}
                  onChange={(e) => setDocumentDescription(e.target.value)}
                  placeholder="Description (optional)"
                  className="text-sm border rounded-lg px-2 py-2 text-gray-900"
                />
              </div>
              {isDrawingCategory(documentCategory) && (
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 mb-2" data-testid="revision-fields">
                  <label className="text-sm text-gray-900">
                    Revision date
                    <input type="date" value={revisionDate} onChange={(e) => setRevisionDate(e.target.value)} className="mt-1 block w-full text-sm border rounded-ui px-2 py-2 text-gray-900 bg-white" />
                  </label>
                  <label className="text-sm text-gray-900 sm:col-span-3">
                    What changed (optional)
                    <input type="text" value={revisionNote} maxLength={200} onChange={(e) => setRevisionNote(e.target.value)} placeholder="e.g. Rev B, garage moved 2 ft" className="mt-1 block w-full text-sm border rounded-ui px-2 py-2 text-gray-900 bg-white" />
                  </label>
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDocumentUpload}
                  disabled={uploadingDocument || tableUnavailable}
                  className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink"
                >
                  {uploadingDocument ? 'Uploading...' : pendingDocumentFiles.length > 1 ? 'Save documents' : 'Save document'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDocumentFiles([])}
                  disabled={uploadingDocument}
                  className="text-sm px-3 py-2 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                >
                  Clear
                </button>
              </div>
            </div>
          )}
          {pendingDocumentFiles.length === 0 && !compact && (
            <div className="mb-3 rounded-lg border border-dashed border-gray-300 p-3 text-sm text-gray-600">
              Upload files, set category and role, then save. Drag-and-drop supported.
            </div>
          )}
          <p className="text-sm text-gray-700 mb-3">Drawings, permit sets, contracts, change orders, and supporting files.</p>

          {pendingRevision && (
            <Card className="mb-3 p-3" data-testid="new-revision-form">
              <p className="text-sm font-semibold text-gray-900">{`New revision of ${pendingRevision.doc.title || pendingRevision.doc.filename}`}</p>
              <p className="text-sm text-gray-800 break-words">{pendingRevision.file.name}</p>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
                <label className="text-sm text-gray-900">
                  Revision date
                  <input type="date" value={pendingRevision.date} onChange={(e) => setPendingRevision((r) => (r ? { ...r, date: e.target.value } : r))} className="mt-1 block w-full text-sm border rounded-ui px-2 py-2 text-gray-900 bg-white" />
                </label>
                <label className="text-sm text-gray-900 sm:col-span-3">
                  What changed (optional)
                  <input type="text" value={pendingRevision.note} maxLength={200} onChange={(e) => setPendingRevision((r) => (r ? { ...r, note: e.target.value } : r))} placeholder="e.g. Rev C, window sizes" className="mt-1 block w-full text-sm border rounded-ui px-2 py-2 text-gray-900 bg-white" />
                </label>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  loading={replacingDocumentId === pendingRevision.doc.id}
                  disabled={replacingDocumentId !== null}
                  onClick={() => void handleReplaceDocument(pendingRevision.doc.id, pendingRevision.file, { date: pendingRevision.date, note: pendingRevision.note, category: pendingRevision.doc.category })}
                >
                  {replacingDocumentId === pendingRevision.doc.id ? 'Saving...' : 'Save revision'}
                </Button>
                <Button type="button" variant="secondary" disabled={replacingDocumentId !== null} onClick={() => setPendingRevision(null)}>
                  Cancel
                </Button>
              </div>
            </Card>
          )}
          {changeOrderOffer && onMakeChangeOrder && (
            <Card className="mb-3 flex flex-wrap items-center gap-2 p-3" data-testid="change-order-offer" role="status">
              <p className="text-sm font-semibold text-gray-900">New drawings saved. Make a change order?</p>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setChangeOrderOffer(null)
                  onMakeChangeOrder()
                }}
              >
                Make a change order
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={() => setChangeOrderOffer(null)}>
                No thanks
              </Button>
            </Card>
          )}
          <div
            className={`rounded-lg border-2 border-dashed transition-colors ${
              documentDropActive ? 'border-brand-600 bg-brand-50/90' : 'border-gray-200'
            }`}
            onDragEnter={onDocumentDragEnter}
            onDragLeave={onDocumentDragLeave}
            onDragOver={onDocumentDragOver}
            onDrop={onDocumentDrop}
            role="region"
            aria-label="Document drop zone"
          >
            {documentDropActive && (
              <p className="text-center text-sm font-medium text-brand-900 py-2 border-b border-brand-200/80">
                Drop files to queue them — add details, then save
              </p>
            )}
            {loading ? (
              <p className="text-sm text-gray-700 p-4">Loading documents...</p>
            ) : documents.length === 0 ? (
              <div className="p-4 text-sm text-gray-700">No documents yet.</div>
            ) : (
              <>
              {/* Phones: one card per document (no sideways table). Only the current version; older ones under History. */}
              <ul className="m-2 divide-y divide-gray-200 rounded-md border border-gray-200 sm:hidden">
                {documentGroups.map(({ current: doc, history }) => (
                  <li key={doc.id} className="space-y-1 p-3 text-sm" data-testid="document-row">
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`/api/ops/jobs/${jobId}/documents/${doc.id}/download`}
                        target="_blank"
                        rel="noreferrer"
                        className="break-words font-medium text-brand-800 underline underline-offset-2"
                      >
                        {doc.title || doc.filename}
                      </a>
                      {doc.is_protected && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-700">Protected</span>}
                    </div>
                    <p className="text-gray-700">
                      {documentCategoryLabel(doc.category)}{doc.document_role ? ` · ${doc.document_role}` : ''} · v{doc.version}{doc.status !== 'active' ? ` · ${doc.status}` : ''} · {formatDate(doc.updated_at || doc.created_at)}
                    </p>
                    {revisionLine(doc)}
                    <div className="flex flex-wrap items-center gap-4">
                      {portalShare?.canShare && (
                        <label className="inline-flex min-h-[44px] items-center gap-2 text-gray-900">
                          <input type="checkbox" className="h-5 w-5" checked={doc.shared_with_customer === true} onChange={(e) => void toggleShared(doc.id, e.target.checked)} />
                          Show to customer
                        </label>
                      )}
                      {replaceControl(doc, 'inline-flex min-h-[44px] cursor-pointer items-center text-brand-800')}
                      {historyToggle(doc.id, history.length)}
                    </div>
                    {openHistory[doc.id] ? historyList(history) : null}
                  </li>
                ))}
              </ul>
              <div className="m-2 hidden overflow-x-auto rounded-md border border-gray-200 sm:block">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Title / File</th>
                      <th className="text-left px-3 py-2 font-medium">Category</th>
                      <th className="text-left px-3 py-2 font-medium">Role</th>
                      <th className="text-left px-3 py-2 font-medium">Version</th>
                      <th className="text-left px-3 py-2 font-medium">Status</th>
                      <th className="text-left px-3 py-2 font-medium">Updated</th>
                      {portalShare?.canShare && <th className="text-left px-3 py-2 font-medium">Customer can see</th>}
                      <th className="text-left px-3 py-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {documentGroups.map(({ current: doc, history }) => (
                      <Fragment key={doc.id}>
                      <tr className="border-t">
                        <td className="px-3 py-2 text-gray-900">
                          <div className="flex items-center gap-2">
                            <a
                              href={`/api/ops/jobs/${jobId}/documents/${doc.id}/download`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-brand-800 hover:text-brand-900 underline underline-offset-2"
                            >
                              {doc.title || doc.filename}
                            </a>
                            {doc.is_protected && (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700">Protected</span>
                            )}
                          </div>
                          {revisionLine(doc)}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{documentCategoryLabel(doc.category)}</td>
                        <td className="px-3 py-2 text-gray-700">{doc.document_role || '-'}</td>
                        <td className="px-3 py-2 text-gray-700">v{doc.version}</td>
                        <td className="px-3 py-2 text-gray-700">{doc.status}</td>
                        <td className="px-3 py-2 text-gray-700">{formatDate(doc.updated_at || doc.created_at)}</td>
                        {portalShare?.canShare && (
                          <td className="px-3 py-2 text-gray-700">
                            <label className="inline-flex min-h-[44px] items-center gap-2 text-sm">
                              <input type="checkbox" className="h-5 w-5" checked={doc.shared_with_customer === true} onChange={(e) => void toggleShared(doc.id, e.target.checked)} />
                              Show to customer
                            </label>
                          </td>
                        )}
                        <td className="px-3 py-2 text-gray-700">
                          <div className="flex flex-wrap items-center gap-3">
                            {replaceControl(doc, 'text-sm text-brand-800 hover:text-brand-900 cursor-pointer')}
                            {historyToggle(doc.id, history.length)}
                          </div>
                        </td>
                      </tr>
                      {openHistory[doc.id] && history.length > 0 ? (
                        <tr className="bg-gray-50">
                          <td colSpan={portalShare?.canShare ? 8 : 7} className="px-3 py-2">{historyList(history)}</td>
                        </tr>
                      ) : null}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </div>
          <div
            id="completion-certificate-tools"
            className={compact ? 'mt-3 scroll-mt-28 border-t border-gray-200 pt-3' : 'mt-3 scroll-mt-28 rounded-lg border border-gray-200 p-3'}
          >
            <div className="flex flex-col gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-900">Certificate of Completion</p>
                <p className="text-xs text-gray-900">
                  {completionCertificate
                    ? 'Attached in documents for this customer/job.'
                    : 'A simple proof-of-completion PDF for the customer’s records.'}
                </p>
                <div className="mt-2">
                  <label className="block text-sm text-gray-900">
                    Work type on certificate
                  </label>
                  <input
                    type="text"
                    value={certWorkDescription}
                    onChange={(e) => setCertWorkDescription(e.target.value)}
                    disabled={!certMetaLoaded}
                    placeholder={certJobTypePlaceholder ? `Default: ${certJobTypePlaceholder}` : rw('e.g. Roofing and Interior Work', 'e.g. Exterior and Interior Work')}
                    className="mt-1 min-h-[44px] w-full sm:w-72 rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                  />
                </div>
              </div>
              <div className="flex min-w-0 flex-wrap items-stretch gap-2">
                <button
                  type="button"
                  onClick={() => handleGenerateCompletionCertificate(Boolean(completionCertificate))}
                  disabled={certificateBusy || tableUnavailable}
                  className="min-h-[44px] shrink-0 whitespace-nowrap px-4 py-2 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                >
                  {certificateBusy ? 'Working...' : completionCertificate ? 'Regenerate' : 'Generate'}
                </button>
                <div
                  className={`min-h-[44px] min-w-0 flex-1 basis-56 rounded-lg border px-3 py-2 text-sm flex flex-col justify-center ${
                    customerCertificateRecipient
                      ? 'border-gray-200 bg-white text-gray-900'
                      : 'border-amber-200 bg-amber-50/80 text-amber-950'
                  }`}
                  title={
                    customerCertificateRecipient
                      ? 'Email is always sent to the customer on file'
                      : 'No valid customer email'
                  }
                >
                  {customerCertificateRecipient ? (
                    <>
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-900">
                        Customer
                      </span>
                      <span className="truncate">{customerCertificateRecipient}</span>
                    </>
                  ) : (
                    <span className="text-xs leading-snug">No customer email on file — add it on the customer.</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleEmailCompletionCertificate}
                  disabled={
                    certificateBusy || !canEmailCompletionCertificate || !customerCertificateRecipient
                  }
                  title={
                    !canEmailCompletionCertificate
                      ? 'Mark the job complete before emailing the certificate.'
                      : !customerCertificateRecipient
                        ? 'Add a customer email on the customer record first.'
                        : 'Send certificate PDF to the customer'
                  }
                  className="min-h-[44px] shrink-0 whitespace-nowrap px-4 py-2 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  Email certificate
                </button>
              </div>
            </div>
            {!canEmailCompletionCertificate && (
              <p className="mt-2 text-xs text-gray-900">
                Email unlocks after the job is marked complete.
              </p>
            )}
          </div>
        </section>
        )}

        {show('costs') && (
        <section id="job-costs-section" className={ledgerElsewhere && costLines.length === 0 ? 'hidden' : undefined}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
            <h3 className="text-sm sm:text-base font-semibold text-gray-900">{ledgerElsewhere ? 'Receipts and review' : 'Costs'}</h3>
            <div className="flex flex-wrap items-center gap-2">
              {!ledgerElsewhere && !showAddCostForm && (
                <button
                  type="button"
                  onClick={() => setShowAddCostForm(true)}
                  disabled={tableUnavailable}
                  className="min-h-[44px] text-sm px-3 py-2 rounded-lg bg-brand-700 text-white hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  + Add a cost
                </button>
              )}
              {hasAttachableCostLines && (
                <>
                  <select
                    value={selectedCostLineId}
                    onChange={(e) => setSelectedCostLineId(e.target.value)}
                    className="text-sm border rounded-lg px-2 py-2 text-gray-900 max-w-[180px]"
                    aria-label="Cost line to attach receipts to"
                  >
                    {costLines.filter((line) => !isSystemCostLine(line)).map((line) => (
                      <option key={line.id} value={line.id}>
                        {line.description.slice(0, 28)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => costAttachmentInputRef.current?.click()}
                    disabled={uploadingCostAttachment || !selectedCostLineId || tableUnavailable}
                    className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink"
                  >
                    {uploadingCostAttachment ? 'Uploading...' : 'Attach receipts / invoices'}
                  </button>
                </>
              )}
              <input
                ref={costAttachmentInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleCostAttachmentsSelected(e.target.files)}
              />
            </div>
          </div>
          <p className={ledgerElsewhere ? 'hidden' : 'text-xs text-gray-700 mb-3'}>
            Log labor, material, permit, and subcontractor costs here. After a line is added, attach receipts to it
            or drag files onto the table.
          </p>
          {!canSeeAmounts && (
            <p className="text-xs text-gray-700 mb-3">
              Cost amounts are hidden for your role.
            </p>
          )}

          <div
            className={`rounded-lg border-2 border-dashed transition-colors ${
              costDropActive ? 'border-brand-600 bg-brand-50/90' : 'border-gray-200'
            }`}
            onDragEnter={onCostDragEnter}
            onDragLeave={onCostDragLeave}
            onDragOver={onCostDragOver}
            onDrop={onCostDrop}
            role="region"
            aria-label="Cost attachment drop zone"
          >
            {costDropActive && (
              <p className="text-center text-sm font-medium text-brand-900 py-2 border-b border-brand-200/80">
                Drop files to attach to the selected cost line
              </p>
            )}
            {loading ? (
              <p className="text-sm text-gray-700 p-4">Loading costs...</p>
            ) : (
              <>
              {costLines.length > 0 && (
              <ul className="m-2 divide-y divide-gray-200 rounded-md border border-gray-200 sm:hidden" aria-label="Cost lines">
                {costLines.map((line) => (
                  <li key={line.id} className="space-y-1 p-3 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 break-words font-medium text-gray-900">
                        {line.description}
                        {isSystemCostLine(line) && (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">from financing</span>
                        )}
                      </p>
                      {canSeeAmounts && <p className="shrink-0 font-semibold text-gray-900">{formatCurrency(line.amount)}</p>}
                    </div>
                    <p className="text-gray-700">
                      {line.cost_type}{line.vendor_name ? ` · ${line.vendor_name}` : ''} · {line.status}
                      {!isSystemCostLine(line) ? ` · ${attachmentCountByLine[line.id] || 0} attachment${(attachmentCountByLine[line.id] || 0) === 1 ? '' : 's'}` : ''}
                    </p>
                    {!isSystemCostLine(line) && (
                      line.approved ? (
                        <span className="inline-block rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">Approved</span>
                      ) : canApproveCostLines ? (
                        <button
                          type="button"
                          onClick={() => handleSetCostLineApproved(line.id, true)}
                          disabled={approvingLineId === line.id}
                          className="min-h-[44px] rounded-full bg-amber-100 px-3 text-sm font-medium text-amber-900 disabled:bg-gray-200 disabled:text-ink"
                        >
                          {approvingLineId === line.id ? 'Approving…' : 'Pending — Approve'}
                        </button>
                      ) : (
                        <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">Pending review</span>
                      )
                    )}
                  </li>
                ))}
              </ul>
              )}
              {costLines.length > 0 && (
              <div className="m-2 hidden overflow-x-auto rounded-md border border-gray-200 sm:block">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Item</th>
                      <th className="text-left px-3 py-2 font-medium">Vendor</th>
                      {canSeeAmounts && <th className="text-left px-3 py-2 font-medium">Amount</th>}
                      <th className="text-left px-3 py-2 font-medium">Category</th>
                      <th className="text-left px-3 py-2 font-medium">Status</th>
                      <th className="text-left px-3 py-2 font-medium">Review</th>
                      <th className="text-left px-3 py-2 font-medium">Attachments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costLines.map((line) => (
                      <tr key={line.id} className="border-t">
                        <td className="px-3 py-2 text-gray-900">
                          {line.description}
                          {isSystemCostLine(line) && (
                            <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                              from financing
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{line.vendor_name || '-'}</td>
                        {canSeeAmounts && <td className="px-3 py-2 text-gray-700">{formatCurrency(line.amount)}</td>}
                        <td className="px-3 py-2 text-gray-700">{line.cost_type}</td>
                        <td className="px-3 py-2 text-gray-700">{line.status}</td>
                        <td className="px-3 py-2 text-gray-700">
                          {isSystemCostLine(line) ? (
                            '-'
                          ) : line.approved ? (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                              Approved
                            </span>
                          ) : canApproveCostLines ? (
                            <button
                              type="button"
                              onClick={() => handleSetCostLineApproved(line.id, true)}
                              disabled={approvingLineId === line.id}
                              className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 hover:bg-amber-200 disabled:bg-gray-200 disabled:text-ink"
                            >
                              {approvingLineId === line.id ? 'Approving…' : 'Pending — Approve'}
                            </button>
                          ) : (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                              Pending review
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-gray-700">
                          {isSystemCostLine(line) ? '-' : attachmentCountByLine[line.id] || 0}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              )}
              {!ledgerElsewhere && !showAddCostForm && !hasAttachableCostLines && (
              <div className="p-3 sm:p-4">
                <button
                  type="button"
                  onClick={() => setShowAddCostForm(true)}
                  disabled={tableUnavailable}
                  className="w-full min-h-[44px] rounded-lg border-2 border-dashed border-gray-200 p-4 text-left text-sm text-gray-600 transition-colors hover:border-brand-600 hover:bg-brand-50/50 focus:outline-none focus:ring-2 focus:ring-brand-600 focus:ring-offset-2 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300 disabled:pointer-events-none"
                >
                  <p className="mb-1">
                    {costLines.length === 0
                      ? 'No job cost lines yet.'
                      : 'The lender fee is recorded from financing. Labor, materials, permits, and sub pay still need to be logged.'}
                  </p>
                  <p className="font-semibold text-brand-800">
                    + Add labor, material, permit, or miscellaneous cost
                  </p>
                </button>
              </div>
              )}
              </>
            )}
          </div>
        </section>
        )}
      </div>
      {showAddCostForm && (
        <AddCostSheet
          jobId={jobId}
          canSeeAmounts={canSeeAmounts}
          onClose={() => setShowAddCostForm(false)}
          onSaved={() => {
            setShowAddCostForm(false)
            void loadData()
            onLedgerMutated?.()
          }}
        />
      )}
    </div>
  )
}
