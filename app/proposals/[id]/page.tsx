'use client'

import { formatQty } from '@/lib/numeric-input-draft'
import { perUnitLabel, unitLabel } from '@/lib/price-list'
import { Badge } from '@/components/ui/badge'
import { formatMoney, formatDate, formatDateTimeYear, formatItemPrice, formatUnitPrice } from '@/lib/format'
import { useState, useEffect } from 'react'
import { useRouter, useParams } from 'next/navigation'
import Nav from '@/components/Nav'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { LoadFailed } from '@/components/ui/empty-state'
import { MoreMenu, usePhone, type MoreMenuItem } from '@/components/ui/more-menu'
import { PageHeader } from '@/components/ui/page-header'
import { StatusPill } from '@/components/ui/badge'
import Link from 'next/link'
import { renderProposalPdfBlob } from '@/components/proposal-pdf-render'
import ProposalSnapshotHistory from '@/components/proposals/ProposalSnapshotHistory'
import { postProposalSnapshot } from '@/lib/proposal-snapshot-client'
import type { ProposalPdfSnapshot } from '@/lib/proposal-snapshots'
import type { ProposalPdfContent } from '@/lib/proposal-content'
import SatelliteImageEditor from '@/components/SatelliteImageEditor'
import { userCanDeleteProposal } from '@/lib/proposal-delete-access'
import { isCountedLine, staffPdfUnpriced } from '@/lib/quotes/pricing'
import PriceApprovalCard from '@/components/quotes/PriceApprovalCard'
import QuoteLinkCard, { MARK_SENT_LABEL } from '@/components/quotes/QuoteLinkCard'
import { useOrgBrandNames, useOrgFeatures, useOrgProfile, useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { sendFormHref } from '@/lib/signing/send-form-href'
import { builtInContractsAvailable, roofingOr, t } from '@/lib/org-profile'
import CreateContractButton from '@/components/contracts/CreateContractButton'
import { getProposalCustomerPricing, formatSelectedFinancingTerms, visibleTaxRows } from '@/lib/proposal-pricing-visibility'
import { resolveContractTotalSquares } from '@/lib/sold-roof-squares'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import PhoneLink from '@/components/PhoneLink'
import EmailLink from '@/components/EmailLink'
import { filesObjectHref, filesObjectHrefOrExternal, filesDocHref } from '@/lib/files/files-object'
import { quoteHeaderStyle } from '@/lib/company-look'
import { quoteWasSent } from '@/lib/sales-tax'
import { shrinkFileForUpload } from '@/lib/photo-shrink'

interface Proposal {
  id: string
  created_by?: string | null
  proposal_number: string
  customer_name: string
  customer_email: string
  customer_phone: string
  customer_address: string
  title: string
  status: string
  subtotal: number
  discount_amount: number
  discount_percent: number
  tax_rate: number
  tax_amount: number
  /** Sales tax snapshot (lib/sales-tax.ts); null = legacy single rate. */
  tax_lines?: unknown
  tax_exempt?: boolean | null
  total: number
  financing_available: boolean
  financing_term_months: number
  financing_rate: number
  monthly_payment: number
  financing_program_id?: string | null
  financing_lender_name?: string | null
  financed_contract_total?: number | null
  measured_squares?: number | null
  sold_squares?: number | null
  sold_waste_percent?: number | null
  recommended_order_squares?: number | null
  scope_of_work: string
  warranty_info: string
  accent_color: string
  created_at: string
  sent_at: string | null
  viewed_at: string | null
  accepted_at: string | null
  pdf_url: string | null
  pdf_generated_at: string | null
  opportunity_id: string | null
  project_id: string | null
  cover_image_url: string | null
  users?: { full_name: string; email?: string; phone?: string }
  // Signature fields
  customer_signature_type?: string
  customer_signature_data?: string
  customer_signature_typed?: string
  customer_signed_name?: string
  customer_signed_at?: string
  rep_signature_type?: string
  rep_signature_data?: string
  rep_signature_typed?: string
  rep_signed_name?: string
  rep_signed_at?: string
  declined_at?: string
  declined_reason?: string
  inspection_notes?: string[]
}

interface LineItem {
  id: string
  category: string
  name: string
  description?: string | null
  unit: string
  quantity: number
  unit_price: number
  line_total: number
  is_adder: boolean
  show_to_customer?: boolean  // Whether this item should be shown on customer-facing proposal
  service_plan_template_id?: string | null
}

export default function ProposalDetailPage() {
  const router = useRouter()
  const params = useParams()
  const orgFeatures = useOrgFeatures()
  const phone = usePhone()
  const orgProfile = useOrgProfile()
  const timeZone = useOrgTimeZone()
  // The per-line "show to customer" switch only does something on the roofing PDF; other companies list every line.
  const showVisibilityToggle = roofingOr(orgProfile, true, false)
  /** Admin line table under 400px: header and rows share these columns. */
  const narrowRow = showVisibilityToggle
    ? 'max-[399px]:grid max-[399px]:grid-cols-[minmax(0,1fr)_4.75rem_2.75rem] max-[399px]:items-center max-[399px]:gap-x-2 max-[399px]:px-1.5 max-[399px]:py-2'
    : 'max-[399px]:grid max-[399px]:grid-cols-[minmax(0,1fr)_5rem] max-[399px]:items-center max-[399px]:gap-x-1 max-[399px]:px-1.5 max-[399px]:py-2'
  /** "30.8 squares", "1 square": the unit agrees with the number. */
  const quantityText = (item: { quantity: number; unit: string }) =>
    item.unit === 'percent' ? '' : `${formatQty(item.quantity)} ${!item.unit ? '' : item.quantity === 1 ? perUnitLabel(item.unit) : unitLabel(item.unit)}`
  const builtInContracts = builtInContractsAvailable(orgProfile, useOrgBrandNames().original)
  // Roofing keeps its exact words; other companies get their own visit word and a neutral example.
  const visitWord = t(orgProfile, 'inspection')
  const proposalId = params.id as string
  
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  /** The map clearly did not find a house at this address, so the automatic satellite photo would be of the wrong place. */
  const [satelliteHidden, setSatelliteHidden] = useState(false)
  const [lineItems, setLineItems] = useState<LineItem[]>([])
  const [userRole, setUserRole] = useState<string>('')
  const [sending, setSending] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [historyKey, setHistoryKey] = useState(0)
  const [measurement, setMeasurement] = useState<any>(null)
  const [company, setCompany] = useState<any>(null)
  const [companyColor, setCompanyColor] = useState<string | null>(null)
  const [content, setContent] = useState<ProposalPdfContent | null>(null)
  const [rep, setRep] = useState<any>(null)
  const [savingVisibility, setSavingVisibility] = useState<string | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [showImageModal, setShowImageModal] = useState(false)
  const [imageUrlInput, setImageUrlInput] = useState('')
  const [showSatelliteEditor, setShowSatelliteEditor] = useState(false)
  const [hasCompletedInstallationContract, setHasCompletedInstallationContract] = useState(false)
  const [agreement, setAgreement] = useState<{ state: 'signed' | 'waiting'; pdfUrl: string | null } | null>(null)
  /** Create Contract opened from More, once an agreement already exists. */
  const [contractOpen, setContractOpen] = useState(false)
  
  // PDF options
  const [pdfTheme, setPdfTheme] = useState<'dark' | 'print'>('print')
  
  // Inspection notes
  const [inspectionNotes, setInspectionNotes] = useState<string[]>([])
  const [newInspectionNote, setNewInspectionNote] = useState('')
  
  // Decline state
  const [showDeclineModal, setShowDeclineModal] = useState(false)
  const [declineReason, setDeclineReason] = useState('')
  const [declining, setDeclining] = useState(false)
  const [currentUserId, setCurrentUserId] = useState('')
  const [deletingProposal, setDeletingProposal] = useState(false)

  useEffect(() => {
    loadProposal()
  }, [proposalId])

  const loadProposal = async () => {
    setLoading(true)
    setError(null)

    try {
      const response = await fetch(`/api/proposals/${proposalId}`)
      if (!response.ok) {
        if (response.status === 401) {
          router.push('/login')
          return
        }
        if (response.status === 404) {
          router.push('/proposals')
          return
        }
        const data = await response.json()
        setError(data.error || 'Failed to load proposal')
        return
      }

      const data = await response.json()
      setProposal(data.proposal)
      setSatelliteHidden(data.satelliteHidden === true)
      setLineItems(data.lineItems || [])
      setCompany(data.company)
      setCompanyColor(data.quoteColor ?? null)
      setRep(data.rep)
      setMeasurement(data.measurement)
      setContent(data.content ?? null)
      setHasCompletedInstallationContract(Boolean(data.has_completed_installation_contract))
      setAgreement(data.agreement ?? null)
      setUserRole(data.role || '')
      setCurrentUserId(typeof data.current_user_id === 'string' ? data.current_user_id : '')
      // Restore inspection notes from proposal (persisted in DB)
      const notes = data.proposal?.inspection_notes
      setInspectionNotes(Array.isArray(notes) ? notes : [])
    } catch (err) {
      console.error('Error loading proposal:', err)
      setError('Failed to load proposal')
    } finally {
      setLoading(false)
    }
  }

  const saveInspectionNotes = async (notes: string[]) => {
    if (!proposalId) return
    try {
      await fetch(`/api/proposals/${proposalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspection_notes: notes }),
      })
    } catch (err) {
      console.error('Failed to save inspection notes:', err)
    }
  }

  const sendProposal = async () => {
    if (!proposal) return
    setSending(true)

    try {
      // Update status to sent via API
      const response = await fetch(`/api/proposals/${proposalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'sent' })
      })

      if (!response.ok) {
        const data = await response.json()
        toast.error(`Not marked as sent. ${data.error}`)
        setSending(false)
        return
      }

      // It moved on while this page was open (the customer approved it): nothing was marked. Show it as it is now.
      const { already } = (await response.json().catch(() => ({}))) as { already?: string }
      if (already) {
        toast(already)
        await loadProposal()
        setSending(false)
        return
      }

      // First time marked sent: keep what the customer was shown (never blocks the send).
      if (!proposal.sent_at) {
        const snapshot = buildSnapshot()
        if (snapshot) await saveSnapshot('sent', snapshot)
      }

      // Nothing is emailed from here (the quote link card does that): say so.
      toast.success('Marked as sent. Nothing was emailed.')
      
      await loadProposal()
    } catch (err) {
      console.error('Error sending proposal:', err)
      toast.error('Failed to send proposal')
    }
    setSending(false)
  }

  // The record of what the customer was shown. A failure here is logged and ignored: it must never break a download or a send.
  const saveSnapshot = async (reason: 'pdf' | 'sent', snapshot: ProposalPdfSnapshot) => {
    if (await postProposalSnapshot(proposalId, reason, snapshot)) setHistoryKey((k) => k + 1)
  }

  // Exactly what the customer is shown: the data + theme fed to the renderer. Images stay as paths / URLs (never bytes).
  const buildSnapshot = (theme: 'dark' | 'print' = pdfTheme): ProposalPdfSnapshot | null => {
    if (!proposal) return null
    {
      // Use custom cover image if set, otherwise fall back to satellite image
      // A `files`-bucket cover goes through the signed-read route (same origin, session cookie); anything else as stored.
      let propertyImageUrl = filesObjectHrefOrExternal(proposal.cover_image_url) ?? undefined
      
      if (!propertyImageUrl) {
        // Generate satellite image URL as fallback
        propertyImageUrl = !satelliteHidden && proposal.customer_address && process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
          ? `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(proposal.customer_address)}&zoom=19&size=800x400&maptype=satellite`
          : undefined
      }

      // Images stay as paths / URLs in the record; the shared renderer fetches them for the PDF (components/proposal-pdf-render.tsx).
      // logo_dark_url is kept only where it changes the render (dark theme, an actual dark logo), so print snapshots and
      // orgs without a dark logo hash exactly as before (lib/proposal-snapshots.ts dedupes on the content hash).
      const companyForPdf = company ? { ...company } : undefined
      if (companyForPdf && (theme !== 'dark' || !companyForPdf.logo_dark_url || companyForPdf.logo_dark_url === companyForPdf.logo_url)) delete companyForPdf.logo_dark_url

      const pricing = getProposalCustomerPricing(proposal)

      const pdfDataV2 = {
        proposal: {
          id: proposal.id,
          proposal_number: proposal.proposal_number,
          customer_name: proposal.customer_name,
          customer_email: proposal.customer_email,
          customer_phone: proposal.customer_phone,
          customer_address: proposal.customer_address,
          title: proposal.title,
          status: proposal.status,
          subtotal: proposal.subtotal,
          discount_amount: proposal.discount_amount,
          discount_percent: proposal.discount_percent,
          tax_rate: proposal.tax_rate,
          tax_amount: proposal.tax_amount,
          tax_lines: proposal.tax_lines ?? null,
          tax_exempt: proposal.tax_exempt ?? null,
          total: pricing.quotedTotal,
          show_only_total_investment: pricing.showOnlyTotalInvestment,
          scope_of_work: proposal.scope_of_work,
          created_at: proposal.created_at,
        },
        // An option the customer has not been sold (unticked on a quote) never prints; roofing has none, so no change.
        // Only the fields the renderer reads (ProposalPDFData): the full rows carry the measurement's raw geometry (often past the
        // snapshot size cap, so no history was kept) and internal line columns the customer never sees.
        lineItems: lineItems
          .filter((li) => isCountedLine(li as { is_optional?: boolean | null; optional_default_on?: boolean | null }))
          .map((li) => ({ id: li.id, category: li.category, name: li.name, unit: li.unit, quantity: li.quantity, unit_price: li.unit_price, line_total: li.line_total, is_adder: li.is_adder, show_to_customer: li.show_to_customer })),
        measurement: measurement
          ? { total_squares: measurement.total_squares, total_area_sqft: measurement.total_area_sqft, predominant_pitch: measurement.predominant_pitch, facet_count: measurement.facet_count }
          : measurement,
        company: companyForPdf,
        // Resolved words for the cover / process / why-us pages: stored with the snapshot so a rebuilt PDF reads the same.
        ...(content ? { content } : {}),
        rep,
        photos: {
          property: propertyImageUrl,
        },
        inspectionNotes: inspectionNotes.length > 0 ? inspectionNotes : undefined,
        ...(pricing.financing ? { financing: pricing.financing } : {}),
        // Added only then, so every priced quote's record hashes as before.
        ...(staffPdfUnpriced(lineItems, Number(proposal.total) || 0, proposal.discount_percent, proposal.discount_amount) ? { unpriced: true } : {}),
      }
      return { v: 1, theme, data: pdfDataV2 as unknown as Record<string, unknown> }
    }
  }

  const generatePDF = async (theme: 'dark' | 'print') => {
    if (!proposal) return
    setGenerating(true)

    try {
      const snapshot = buildSnapshot(theme)
      if (!snapshot) return
      const blob = await renderProposalPdfBlob(snapshot)

      // Create filename
      const filename = `${proposal.proposal_number}_${proposal.customer_name.replace(/\s+/g, '_')}.pdf`
      
      // Download the file locally
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)

      // Keep a record of exactly what was shown. Never blocks or fails the download (the route skips quietly when the table is missing).
      await saveSnapshot('pdf', snapshot)

      // Update proposal with PDF generated timestamp and inspection notes via API
      await fetch(`/api/proposals/${proposalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pdf_generated_at: new Date().toISOString(),
          inspection_notes: inspectionNotes,
        })
      })

      // Reload to show updated PDF info (inspection notes will be restored from API)
      await loadProposal()
      
    } catch (error) {
      console.error('Error generating PDF:', error)
      toast.error('Failed to generate PDF. Please try again.')
    }

    setGenerating(false)
  }

  const handleImageUpload = async (file: File) => {
    if (!proposal) return
    setUploadingImage(true)

    try {
      const formData = new FormData()
      formData.append('image', await shrinkFileForUpload(file))

      const response = await fetch(`/api/proposals/${proposalId}/image`, {
        method: 'POST',
        body: formData,
      })

      if (!response.ok) {
        const data = await response.json()
        toast.error(`Failed to upload image: ${data.error}`)
        return
      }

      const { cover_image_url } = await response.json()
      // Add cache-busting parameter to force browser to load new image
      const cacheBustedUrl = `${cover_image_url}?t=${Date.now()}`
      setProposal(prev => prev ? { ...prev, cover_image_url: cacheBustedUrl } : null)
      setShowImageModal(false)
    } catch (err) {
      console.error('Error uploading image:', err)
      toast.error('Failed to upload image')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleImageUrlSave = async () => {
    if (!proposal || !imageUrlInput.trim()) return
    setUploadingImage(true)

    try {
      const response = await fetch(`/api/proposals/${proposalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cover_image_url: imageUrlInput.trim() })
      })

      if (!response.ok) {
        const data = await response.json()
        toast.error(`Failed to save image URL: ${data.error}`)
        return
      }

      setProposal(prev => prev ? { ...prev, cover_image_url: imageUrlInput.trim() } : null)
      setShowImageModal(false)
      setImageUrlInput('')
    } catch (err) {
      console.error('Error saving image URL:', err)
      toast.error('Failed to save image URL')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleSatelliteEditorSave = async (imageBlob: Blob) => {
    if (!proposal) return
    setUploadingImage(true)

    try {
      const formData = new FormData()
      formData.append('image', imageBlob, 'satellite-crop.jpg')

      const response = await fetch(`/api/proposals/${proposalId}/image`, {
        method: 'POST',
        body: formData,
      })

      if (!response.ok) {
        const data = await response.json()
        toast.error(`Failed to save image: ${data.error}`)
        return
      }

      const { cover_image_url } = await response.json()
      setProposal(prev => prev ? { ...prev, cover_image_url } : null)
      setShowSatelliteEditor(false)
      setShowImageModal(false)
    } catch (err) {
      console.error('Error saving satellite image:', err)
      toast.error('Failed to save image')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleRemoveImage = async () => {
    if (!proposal) return
    if (!(await confirmDialog({ title: 'Remove the property image?', destructive: true }))) return
    setUploadingImage(true)

    try {
      const response = await fetch(`/api/proposals/${proposalId}/image`, {
        method: 'DELETE',
      })

      if (!response.ok) {
        const data = await response.json()
        toast.error(`Failed to remove image: ${data.error}`)
        return
      }

      setProposal(prev => prev ? { ...prev, cover_image_url: null } : null)
    } catch (err) {
      console.error('Error removing image:', err)
      toast.error('Failed to remove image')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleDeleteProposal = async () => {
    if (!proposal) return
    if (!(await confirmDialog({ title: `Delete ${proposal.proposal_number}? This cannot be undone.`, destructive: true }))) return
    setDeletingProposal(true)
    try {
      const response = await fetch(`/api/proposals/${proposalId}`, { method: 'DELETE' })
      if (!response.ok) {
        const data = await response.json()
        toast.error(data.error || 'Failed to delete proposal')
        return
      }
      router.push('/proposals')
    } catch {
      toast.error('Failed to delete proposal')
    } finally {
      setDeletingProposal(false)
    }
  }

  const toggleItemVisibility = async (itemId: string, showToCustomer: boolean) => {
    setSavingVisibility(itemId)
    try {
      const response = await fetch(`/api/proposals/${proposalId}/line-items/${itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ show_to_customer: showToCustomer })
      })

      if (response.ok) {
        setLineItems(prev => prev.map(item => 
          item.id === itemId ? { ...item, show_to_customer: showToCustomer } : item
        ))
      } else {
        console.error('Failed to update item visibility')
      }
    } catch (err) {
      console.error('Error updating visibility:', err)
    }
    setSavingVisibility(null)
  }

  if (error && !proposal) {
    return (
      <div className="min-h-screen bg-gray-100">
        <Nav />
        <div className="mx-auto max-w-3xl px-4 py-8"><LoadFailed what={t(orgProfile, 'proposal').toLowerCase()} onRetry={() => void loadProposal()} /></div>
      </div>
    )
  }

  if (loading || !proposal) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-700" />
        </div>
      </div>
    )
  }

  const pricing = getProposalCustomerPricing(proposal)
  const displayPricing = {
    subtotal: pricing.subtotal,
    discountAmount: pricing.discountAmount,
    taxAmount: pricing.taxAmount,
    total: pricing.standardTotal,
  }
  const quotedTotal = pricing.quotedTotal
  const canEditProposal = !['accepted', 'declined'].includes(proposal.status) && !hasCompletedInstallationContract
  const canDeleteProposal =
    !!currentUserId &&
    userCanDeleteProposal({
      status: proposal.status,
      createdBy: proposal.created_by,
      currentUserId,
      role: userRole,
    })
  const proposalBuilderHref = `/proposals/builder?proposal_id=${encodeURIComponent(proposal.id)}${
    proposal.opportunity_id ? `&opportunity_id=${encodeURIComponent(proposal.opportunity_id)}` : ''
  }`

  const word = t(orgProfile, 'proposal')
  const declined = proposal.status === 'declined'
  const accepted = proposal.status === 'accepted'
  // Company with online quote approval: the link card sends the quote and holds the one gold button.
  const linkCard = orgFeatures.quoteApproval && !declined

  const declineProposal = async () => {
    const reason = prompt('Reason for declining (optional):')
    if (reason === null) return
    try {
      const response = await fetch(`/api/proposals/${proposalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'declined',
          declined_at: new Date().toISOString(),
          declined_reason: reason || null,
        }),
      })
      if (response.ok) {
        await loadProposal()
      } else {
        toast.error('Failed to decline proposal')
      }
    } catch (err) {
      console.error('Error declining proposal:', err)
      toast.error('Failed to decline proposal')
    }
  }

  const createProject = async () => {
    if (!(await confirmDialog({ title: 'Create a project from this accepted proposal?' }))) return
    try {
      const response = await fetch(`/api/proposals/${proposalId}/create-project`, {
        method: 'POST',
      })
      if (response.ok) {
                toast.success('Project created')
        await loadProposal()
      } else {
        const error = await response.json()
        toast.error(error.error || 'Failed to create project')
      }
    } catch (err) {
      console.error('Error creating project:', err)
      toast.error('Failed to create project')
    }
  }

  // Less-used actions, plain rows.
  // With online approval off nothing can be sent from here, so the PDF is the way to deliver: it is a button, not a menu row.
  const pdfButton = !orgFeatures.quoteApproval
  const downloadPdf = () => { setPdfTheme('print'); void generatePDF('print') }
  // The quote's own agreement (built-in contracts): once one exists, the next step is to look at it, and making another moves to More.
  const existing = builtInContracts && !declined ? agreement : null
  const signedHref = existing?.state === 'signed' ? filesDocHref(null, existing.pdfUrl) : null
  const dealHref = proposal.opportunity_id ? `/opportunities/${proposal.opportunity_id}` : '/opportunities'
  const projectInNextStep = existing?.state === 'signed' && !!proposal.project_id
  const moreItems: MoreMenuItem[] = [
    ...(projectInNextStep && signedHref ? [{ key: 'agreement', label: 'View signed agreement', onSelect: () => { window.open(signedHref, '_blank', 'noopener,noreferrer') } }] : []),
    ...(existing ? [{ key: 'contract', label: 'Create Contract', ...(proposal.opportunity_id ? { onSelect: () => setContractOpen(true) } : { href: '/opportunities' }) }] : []),
    ...(canEditProposal ? [{ key: 'edit', label: `Edit ${word.toLowerCase()}`, href: proposalBuilderHref, phoneOnly: true }] : []),
    ...(pdfButton ? [] : [{ key: 'pdf', label: generating ? 'Making PDF…' : 'Download PDF', disabled: generating, onSelect: downloadPdf }]),
    { key: 'pdf-dark', label: 'Download PDF, dark (iPad)', disabled: generating, onSelect: () => { setPdfTheme('dark'); void generatePDF('dark') } },
    ...(proposal.pdf_url ? [{ key: 'view', label: 'View saved PDF', onSelect: () => { window.open(proposal.pdf_url as string, '_blank', 'noopener,noreferrer') } }] : []),
    ...(!declined ? [{ key: 'decline', label: `Decline ${word.toLowerCase()}`, onSelect: () => void declineProposal() }] : []),
    ...(canDeleteProposal ? [{ key: 'delete', label: `Delete ${word.toLowerCase()}`, disabled: deletingProposal, onSelect: () => void handleDeleteProposal() }] : []),
  ]

  // Most quotes are shown in person, never emailed: one tap says the customer has it (status Sent), so it joins the waiting lists.
  const markSent = proposal.status === 'draft' && !hasCompletedInstallationContract
  // One gold button on the page: Email quote link when there is a link card, else this one, else the contract.
  const markSentButton = (className: string) => <Button variant={linkCard ? 'secondary' : 'primary'} className={`min-h-[48px] w-full ${className}`} loading={sending} onClick={() => void sendProposal()}>{MARK_SENT_LABEL}</Button>
  const contractGold = accepted || (!linkCard && !markSent)
  const contractClass = buttonVariants({ variant: contractGold ? 'primary' : 'secondary', className: 'min-h-[48px] w-full' })
  const contractProps = {
    proposalId: proposal.id,
    customerName: proposal.customer_name,
    customerEmail: proposal.customer_email,
    customerPhone: proposal.customer_phone,
    projectAddress: proposal.customer_address,
    projectCost:
      proposal.financed_contract_total != null && proposal.financed_contract_total > 0
        ? proposal.financed_contract_total
        : proposal.total,
    defaultFinanceCompany: proposal.financing_lender_name,
    totalSquares: resolveContractTotalSquares(proposal, lineItems) ?? undefined,
    scopeOfWork: proposal.scope_of_work,
  }
  const contractAction = declined ? null : !builtInContracts && orgFeatures.quoteApproval && accepted ? null /* the approval card has the one Send button */ : !builtInContracts ? (
    <Link href={sendFormHref({ opportunityId: proposal.opportunity_id, name: proposal.customer_name, email: proposal.customer_email })} className={contractClass}>
      Send an agreement
    </Link>
  ) : existing ? (
    <>
      <p className="text-base text-ink">{existing.state === 'signed' ? 'The agreement is signed.' : 'Agreement sent. Waiting for the customer’s signature.'}</p>
      {existing.state === 'signed' && proposal.project_id ? (
        <Link href={`/projects/${proposal.project_id}`} className={contractClass}>View project</Link>
      ) : existing.state === 'signed' && signedHref ? (
        <a href={signedHref} target="_blank" rel="noopener noreferrer" className={contractClass}>View signed agreement</a>
      ) : (
        <Link href={dealHref} className={contractClass}>View agreement</Link>
      )}
      {proposal.opportunity_id ? <CreateContractButton {...contractProps} opportunityId={proposal.opportunity_id} open={contractOpen} onClose={() => setContractOpen(false)} /> : null}
    </>
  ) : proposal.opportunity_id ? (
    <CreateContractButton
      {...contractProps}
      className={contractClass}
      opportunityId={proposal.opportunity_id}
    />
  ) : (
    <Link href="/opportunities" className={contractClass}>Create Contract</Link>
  )
  // A declined quote has nothing left to do, so the quote takes the whole width.
  const mainSpan = declined ? 'lg:col-span-3' : 'lg:col-span-2'

  return (
    <div className="min-h-screen bg-gray-100">
      <Nav />

      <div className="max-w-6xl mx-auto px-4 py-4 sm:py-8">
        <PageHeader
          back={{ href: proposal.opportunity_id ? `/opportunities/${proposal.opportunity_id}` : '/proposals', label: proposal.opportunity_id ? 'Opportunity' : 'Proposals' }}
          title={proposal.customer_name}
          meta={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {accepted ? <Badge tone="success">Accepted</Badge> : <StatusPill domain="proposal" value={proposal.status} />}
              <span>{proposal.proposal_number} · Created {formatDate(proposal.created_at)}</span>
              {generating ? <span role="status">Making PDF…</span> : null}
            </span>
          }
          actions={canEditProposal || pdfButton ? (
            <>
              {canEditProposal ? <Link href={proposalBuilderHref} className={buttonVariants({ variant: 'secondary', className: 'min-h-[44px] max-sm:hidden' })}>Edit {word.toLowerCase()}</Link> : null}
              {pdfButton ? <Button variant="secondary" className="min-h-[44px]" disabled={generating} onClick={downloadPdf}>{generating ? 'Making PDF…' : 'Download PDF'}</Button> : null}
            </>
          ) : null}
          more={<MoreMenu items={moreItems} />}
          // A phone keeps More on the back-link row; a visible Download PDF needs the row under the title.
          className={pdfButton ? undefined : 'max-sm:flex-row max-sm:items-start max-sm:justify-between'}
        />
        {/* A phone shows the quote first, so its send buttons sit on top. Wider screens have the Next step card beside the quote. */}
        {(linkCard && !accepted && !declined) || markSent ? (
          <div className="mb-4 flex flex-col gap-2 sm:flex-row lg:hidden" data-testid="quote-send-row">
            {linkCard && !accepted && !declined ? <a href="#next-step" className={buttonVariants({ className: 'min-h-[48px] w-full sm:flex-1' })}>{quoteWasSent(proposal) ? 'Send again' : `Send ${word.toLowerCase()}`}</a> : null}
            {markSent ? markSentButton('sm:flex-1') : null}
          </div>
        ) : null}

        {accepted && (
          <div className="mb-4 flex flex-col gap-3 rounded-box border border-green-300 bg-green-50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-lg font-bold text-green-900">{word} Accepted</p>
              <p className="text-ink">Accepted on {proposal.accepted_at ? formatDateTimeYear(proposal.accepted_at, timeZone) : 'N/A'}</p>
            </div>
            {projectInNextStep ? null : proposal.project_id ? (
              <Link href={`/projects/${proposal.project_id}`} className={buttonVariants({ variant: 'secondary', className: 'min-h-[44px]' })}>View Project</Link>
            ) : (
              <Button variant="secondary" className="min-h-[44px]" onClick={createProject}>Create Project</Button>
            )}
          </div>
        )}
        {declined && (
          <div className="mb-4 rounded-box border border-red-300 bg-red-50 p-4">
            <p className="text-lg font-bold text-red-900">{word} Declined</p>
            <p className="text-ink">Declined on {proposal.declined_at ? formatDateTimeYear(proposal.declined_at, timeZone) : 'N/A'}</p>
            {proposal.declined_reason && <p className="mt-1 text-ink">Reason: {proposal.declined_reason}</p>}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:items-start lg:gap-6">
          {/* What the customer is shown */}
          <div className={`min-w-0 overflow-hidden rounded-2xl bg-white shadow-sm ${mainSpan} lg:col-start-1 lg:row-start-1`} data-testid="quote-preview">
            <div className="p-4 sm:p-6" style={quoteHeaderStyle(proposal.accent_color, companyColor)} data-testid="quote-header">
              <h2 className="text-xl font-bold sm:text-2xl">{proposal.title}</h2>
              <p>Prepared for {proposal.customer_name}</p>
            </div>
            <div className="p-4 sm:p-6">
              <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="min-w-0 break-words">
                  <h3 className="mb-1 text-sm font-medium text-gray-700">Customer</h3>
                  <p className="font-medium text-gray-900">{proposal.customer_name}</p>
                  <p className="text-gray-900">{proposal.customer_address}</p>
                  <div className="flex flex-col items-start text-gray-900 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
                    {proposal.customer_phone && <PhoneLink value={proposal.customer_phone} />}
                    {proposal.customer_email && <EmailLink value={proposal.customer_email} />}
                  </div>
                </div>
                <div className="sm:text-right">
                  <h3 className="mb-1 text-sm font-medium text-gray-700">Project Total</h3>
                  <p className="text-3xl font-bold tabular-nums text-ink sm:text-4xl">
                    {formatMoney(quotedTotal)}
                  </p>
                  {pricing.financing && (
                    <p className="mt-1 text-gray-900">
                      or {formatMoney(pricing.financing.monthly_payment)}/mo for {pricing.financing.term_months} months
                    </p>
                  )}
                </div>
              </div>
            {/* Property Image */}
            <div className="mb-8">
              <h3 className="mb-3 text-sm font-medium text-gray-700">Property Image</h3>
              <div className="rounded-xl overflow-hidden border border-gray-200 shadow-sm relative group">
                {proposal.cover_image_url ? (
                  <>
                    <img
                      key={proposal.cover_image_url}
                      src={filesObjectHrefOrExternal(proposal.cover_image_url) ?? undefined}
                      alt={`Property at ${proposal.customer_address}`}
                      className="w-full h-48 sm:h-64 object-cover"
                      onError={(e) => {
                        // Fall back to satellite view if custom image fails
                        const target = e.target as HTMLImageElement
                        const googleMapsApiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''
                        if (!satelliteHidden && googleMapsApiKey && proposal.customer_address) {
                          target.src = `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(proposal.customer_address)}&zoom=19&size=800x400&maptype=satellite`
                        }
                      }}
                    />
                    <div className="absolute top-2 right-2 px-2 py-1 bg-green-600 text-white text-sm font-medium rounded">
                      Custom Image
                    </div>
                  </>
                ) : !satelliteHidden && proposal.customer_address ? (
                  <>
                    <img
                      src={`https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(proposal.customer_address)}&zoom=19&size=800x400&maptype=satellite&key=${process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}`}
                      alt={`Satellite view of ${proposal.customer_address}`}
                      className="w-full h-48 sm:h-64 object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).parentElement!.style.display = 'none'
                      }}
                    />
                    <div className="absolute top-2 right-2 px-2 py-1 bg-gray-600 text-white text-sm font-medium rounded">
                      Auto (Satellite)
                    </div>
                  </>
                ) : (
                  <div className="w-full h-32 bg-gray-100 flex flex-col items-center justify-center">
                    <svg className="w-12 h-12 text-gray-400 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                    <p className="text-gray-700 text-sm mb-2">{proposal.customer_address ? 'No automatic photo: the map did not find a house at this address' : 'No property image'}</p>
                  </div>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="secondary" className="min-h-[44px]" onClick={() => setShowImageModal(true)}>{proposal.cover_image_url ? 'Change image' : 'Add image'}</Button>
                {proposal.cover_image_url ? <Button variant="secondary" className="min-h-[44px]" onClick={handleRemoveImage} disabled={uploadingImage}>Remove image</Button> : null}
              </div>
              <p className="text-sm text-gray-700 mt-2">
                This image will appear on the PDF proposal. Upload a photo of the property for a professional touch.
              </p>
            </div>
            {/* Scope of Work */}
            {proposal.scope_of_work && (
              <div className="mb-8">
                <h3 className="text-lg font-semibold text-gray-900 mb-3">Scope of Work</h3>
                <p className="text-gray-900 whitespace-pre-wrap">{proposal.scope_of_work}</p>
              </div>
            )}
            {/* Pricing Summary */}
            <div className="bg-gray-50 rounded-xl p-4 sm:p-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Quote summary</h3>
              <div className="space-y-2">
                {!pricing.showOnlyTotalInvestment && (<>
                <div className="flex justify-between text-gray-900">
                  <span>Subtotal</span>
                  <span>{formatMoney(displayPricing.subtotal)}</span>
                </div>
                {displayPricing.discountAmount > 0 && (
                  <div className="flex justify-between text-gray-900">
                    <span>Discount</span>
                    <span>-{formatMoney(displayPricing.discountAmount)}</span>
                  </div>
                )}
                {/* A company with sales tax off sees no $0 row (the PDF's rule too). */}
                {visibleTaxRows(pricing.taxLines, company?.sales_tax_off).map((row, i) => (
                  <div key={`${i}-${row.label}`} className="flex justify-between text-gray-900">
                    <span>{row.label}</span>
                    <span>{formatMoney(row.amount)}</span>
                  </div>
                ))}
                </>)}
                <div className="flex justify-between text-xl font-bold text-gray-900 pt-2 border-t">
                  <span>Total</span>
                  <span>{formatMoney(quotedTotal)}</span>
                </div>
              </div>
            </div>

            {/* Financing */}
            {pricing.financing && (
              <div className="mt-4 rounded-xl border border-gray-200 p-4 sm:p-6">
                <h3 className="text-lg font-semibold text-gray-900 mb-2">Financing Available</h3>
                <p className="text-gray-900">
                  Estimated <span className="font-bold text-2xl">{formatMoney(pricing.financing.monthly_payment)}</span>/month
                </p>
                <p className="text-sm text-gray-900 mt-1">
                  {formatSelectedFinancingTerms(pricing.financing)}
                </p>
              </div>
            )}
            </div>
          </div>

          {/* What to do now */}
          {/* Once accepted, the agreement is the job left: on a phone it comes before the quote. */}
          {!declined && (
          <div id="next-step" className={`flex min-w-0 scroll-mt-4 flex-col gap-4 lg:col-start-3 lg:row-span-2 lg:row-start-1 ${accepted ? 'max-lg:order-first' : ''}`} data-testid="quote-next">
            <div data-fix={`quote:${proposal.id}`} className="flex flex-col gap-4 [&>*]:!mt-0">
              <PriceApprovalCard proposalId={proposal.id} />
              {linkCard ? <QuoteLinkCard proposalId={proposal.id} onSent={() => void loadProposal()} onMarkSent={() => void sendProposal()} marking={sending} /> : null}
            </div>
            {contractAction || markSent ? (
              <Card className={`flex flex-col gap-2 p-4${contractAction ? '' : ' max-lg:hidden'}`}>
                <h3 className="text-base font-semibold text-ink">Next step</h3>
                {markSent ? markSentButton('max-lg:hidden') : null}
                {contractAction}
              </Card>
            ) : null}
          </div>
          )}

          {/* The working details */}
          <div className={`min-w-0 rounded-2xl bg-white p-4 shadow-sm empty:hidden sm:p-6 ${mainSpan} lg:col-start-1 lg:row-start-2`}>
            {measurement && (
              <div className="mb-6" data-testid="roof-measurements">
                <h3 className="mb-3 text-lg font-semibold text-gray-900">Roof Measurements</h3>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {[
                    { v: measurement.total_squares?.toFixed(1) || '-', l: 'Squares' },
                    { v: measurement.total_area_sqft?.toLocaleString() || '-', l: 'Sq Ft' },
                    { v: measurement.predominant_pitch || '-', l: 'Pitch' },
                    { v: measurement.facet_count || '-', l: 'Sections' },
                    ...(measurement.ridges_lf > 0 ? [{ v: `${measurement.ridges_lf} LF`, l: 'Ridges' }] : []),
                    ...(measurement.hips_lf > 0 ? [{ v: `${measurement.hips_lf} LF`, l: 'Hips' }] : []),
                    ...(measurement.eaves_lf > 0 ? [{ v: `${measurement.eaves_lf} LF`, l: 'Eaves' }] : []),
                    ...(measurement.valleys_lf > 0 ? [{ v: `${measurement.valleys_lf} LF`, l: 'Valleys' }] : []),
                  ].map((f) => (
                    <div key={f.l} className="min-w-0 rounded-ui border border-gray-200 p-2">
                      <div className="text-lg font-bold tabular-nums text-ink">{f.v}</div>
                      <div className="text-sm text-gray-700">{f.l}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* Inspection Notes */}
            <div className="mb-8">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-lg font-semibold text-gray-900">{roofingOr(orgProfile, 'Inspection Notes', `${visitWord} notes`)}</h3>
                <span className="text-sm text-gray-700">{inspectionNotes.length} note{inspectionNotes.length !== 1 ? 's' : ''}</span>
              </div>
              <div className="border rounded-xl p-3 sm:p-4 bg-gray-50">
                {inspectionNotes.length > 0 && (
                  <ul className="space-y-2 mb-4">
                    {inspectionNotes.map((note, index) => (
                      <li key={index} className="flex items-start gap-2 bg-white p-3 rounded-lg border">
                        <span className="text-amber-500 mt-0.5">•</span>
                        <span className="flex-1 text-gray-700">{note}</span>
                        <button
                          onClick={() => {
                            const next = inspectionNotes.filter((_, i) => i !== index)
                            setInspectionNotes(next)
                            saveInspectionNotes(next)
                          }}
                          aria-label={`Remove note: ${note}`}
                          className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center text-gray-700 hover:text-red-600"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newInspectionNote}
                    onChange={(e) => setNewInspectionNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newInspectionNote.trim()) {
                        const next = [...inspectionNotes, newInspectionNote.trim()]
                        setInspectionNotes(next)
                        setNewInspectionNote('')
                        saveInspectionNotes(next)
                      }
                    }}
                    placeholder={phone ? roofingOr(orgProfile, 'Add a finding', 'Add a note') : roofingOr(orgProfile, "Add inspection finding (e.g., 'Missing shingles on north slope')", 'Add a note (e.g., \'Bare spots along the back fence\')')}
                    aria-label="New note"
                    className="min-h-[44px] min-w-0 flex-1 px-3 border rounded-lg text-base"
                  />
                  <button
                    onClick={() => {
                      if (newInspectionNote.trim()) {
                        const next = [...inspectionNotes, newInspectionNote.trim()]
                        setInspectionNotes(next)
                        setNewInspectionNote('')
                        saveInspectionNotes(next)
                      }
                    }}
                    disabled={!newInspectionNote.trim()}
                    className="min-h-[44px] rounded-ui border border-gray-400 bg-white px-4 font-medium text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
                  >
                    Add
                  </button>
                </div>
                <p className="text-sm text-gray-700 mt-2">
                  {roofingOr(orgProfile, 'These notes will appear in the "Inspection Findings" section of the PDF.', 'These notes appear on the PDF.')}
                </p>
              </div>
            </div>
            {/* Line Items (Admin Only) */}
            {userRole === 'admin' && lineItems.length > 0 && (
              <div className="mb-8">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h3 className="text-lg font-semibold text-gray-900">Line Items (Admin View)</h3>
                  <div className="flex items-center gap-2 text-sm text-gray-700">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </svg>
                    <span>
                      {hasCompletedInstallationContract
                        ? (builtInContracts ? 'Locked after signed sale agreement' : 'Locked: this quote is approved')
                        : 'Toggle visibility for customer proposal'}
                    </span>
                  </div>
                </div>
                <div className="border rounded-xl overflow-hidden">
                  <table className="w-full max-[399px]:block">
                    <thead className="bg-gray-50 max-[399px]:block">
                      <tr className={narrowRow}>
                        <th className="px-2 py-3 sm:px-4 text-left text-sm font-medium text-gray-700 max-[399px]:p-0">Item</th>
                        <th className="hidden px-2 py-3 sm:px-4 text-right text-sm font-medium text-gray-700 sm:table-cell">Qty</th>
                        <th className="hidden whitespace-nowrap px-2 py-3 sm:px-4 text-right text-sm font-medium text-gray-700 sm:table-cell">Unit price</th>
                        <th className="px-2 py-3 sm:px-4 text-right text-sm font-medium text-gray-700 max-[399px]:p-0">Total</th>
                        {showVisibilityToggle ? <th className="px-2 py-3 sm:px-4 text-center text-sm font-medium text-gray-700 max-[399px]:p-0">Show</th> : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y max-[399px]:block">
                      {lineItems.map((item) => (
                        // Under 400px: the name across the row, then quantity x price, total and switch on one line.
                        <tr key={item.id} className={narrowRow}>
                          <td className="px-2 py-3 sm:px-4 max-[399px]:contents">
                            <p className="font-medium text-gray-900 max-[399px]:col-span-full">{item.name}</p>
                            <p className="text-sm text-gray-700 max-[399px]:hidden">{item.category}</p>
                            <p className="whitespace-nowrap text-sm text-gray-700 sm:hidden">{item.unit === 'percent' ? `${formatItemPrice(item.unit_price, item.unit)} of total` : `${quantityText(item)} × ${formatUnitPrice(item.unit_price)}`}</p>
                          </td>
                          <td className="hidden whitespace-nowrap px-4 py-3 text-right text-gray-900 sm:table-cell">{quantityText(item)}</td>
                          <td className="hidden px-4 py-3 text-right text-gray-900 sm:table-cell">{formatItemPrice(item.unit_price, item.unit)}</td>
                          <td className="px-2 py-3 sm:px-4 text-right font-medium text-gray-900 max-[399px]:p-0 max-[399px]:text-sm">{formatMoney(item.line_total)}</td>
                          {showVisibilityToggle ? <td className="px-2 py-3 sm:px-4 text-center max-[399px]:p-0">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={!!item.show_to_customer}
                              aria-label={`Show ${item.name} to customer`}
                              onClick={() => toggleItemVisibility(item.id, !item.show_to_customer)}
                              disabled={savingVisibility === item.id || hasCompletedInstallationContract}
                              className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center ${savingVisibility === item.id || hasCompletedInstallationContract ? 'opacity-50' : ''}`}
                            >
                              <span aria-hidden="true" className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${item.show_to_customer ? 'bg-brand-700' : 'bg-gray-300'}`}>
                              <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                  item.show_to_customer ? 'translate-x-6' : 'translate-x-1'
                                }`}
                              />
                              </span>
                            </button>
                          </td> : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {showVisibilityToggle ? <p className="text-sm text-gray-700 mt-2">
                  {content?.linePrices === false
                    ? 'Items with "Show" on are listed on the customer-facing proposal without prices (a discount still shows its amount). '
                    : 'Items with "Show" on will be itemized on the customer-facing proposal. '}
                  Hidden items are still included in the total price.
                </p> : null}
              </div>
            )}
            {/* Status Timeline */}
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Timeline</h3>
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full bg-green-500" />
                  <span className="text-gray-900">Created on {formatDateTimeYear(proposal.created_at, timeZone)}</span>
                </div>
                {proposal.sent_at && (
                  <div className="flex items-center gap-3">
                    <div className="w-3 h-3 rounded-full bg-blue-500" />
                    <span className="text-gray-900">Sent on {formatDateTimeYear(proposal.sent_at, timeZone)}</span>
                  </div>
                )}
                {proposal.viewed_at && (
                  <div className="flex items-center gap-3">
                    <div className="w-3 h-3 rounded-full bg-amber-500" />
                    <span className="text-gray-900">Viewed on {formatDateTimeYear(proposal.viewed_at, timeZone)}</span>
                  </div>
                )}
                {proposal.accepted_at && (
                  <div className="flex items-center gap-3">
                    <div className="w-3 h-3 rounded-full bg-green-500" />
                    <span className="text-gray-900">Accepted on {formatDateTimeYear(proposal.accepted_at, timeZone)}</span>
                  </div>
                )}
                {proposal.declined_at && (
                  <div className="flex items-center gap-3">
                    <div className="w-3 h-3 rounded-full bg-red-500" />
                    <span className="text-gray-900">Declined on {formatDateTimeYear(proposal.declined_at, timeZone)}</span>
                  </div>
                )}
              </div>
            </div>
            {/* Proposals do not collect rep/customer signatures here — binding signature is on the order form / contract. */}
            <div className="border-t pt-4">
              <p className="text-sm text-gray-600">
                Binding customer signature is captured on the <strong className="font-medium text-gray-800">order form / contract</strong>, not on this proposal screen.
              </p>
              {(proposal.rep_signed_at || proposal.customer_signed_at) && (
                <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
                  <p className="font-medium text-gray-800 mb-1">Legacy on-file signatures</p>
                  <p>
                    {proposal.rep_signed_at && (
                      <>Rep: {proposal.rep_signed_name || '—'} · {formatDateTimeYear(proposal.rep_signed_at, timeZone)}</>
                    )}
                    {proposal.rep_signed_at && proposal.customer_signed_at && <br />}
                    {proposal.customer_signed_at && (
                      <>Customer: {proposal.customer_signed_name || '—'} · {formatDateTimeYear(proposal.customer_signed_at, timeZone)}</>
                    )}
                  </p>
                </div>
              )}
            </div>

            <div className="[&>div]:mt-6 [&>div]:pt-6">
              <ProposalSnapshotHistory proposalId={proposal.id} refreshKey={historyKey} />
            </div>
          </div>
        </div>
      </div>

      {/* Image Upload Modal */}
      {showImageModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full my-8">
            <div className="p-6 border-b flex items-center justify-between">
              <h2 className="text-xl font-bold text-gray-900">
                {showSatelliteEditor ? 'Adjust Satellite View' : 'Property Image'}
              </h2>
              <button
                onClick={() => { 
                  setShowImageModal(false)
                  setImageUrlInput('')
                  setShowSatelliteEditor(false)
                }}
                className="p-2 text-gray-600 hover:text-gray-900 rounded-lg"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6">
              {showSatelliteEditor ? (
                <SatelliteImageEditor
                  address={proposal.customer_address}
                  apiKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}
                  onSave={handleSatelliteEditorSave}
                  onCancel={() => setShowSatelliteEditor(false)}
                />
              ) : (
                <>
                  <p className="text-gray-600 mb-6">
                    Choose how to set the property image for this proposal.
                  </p>

                  {/* Satellite Editor Option */}
                  {proposal.customer_address && (
                    <div className="mb-6">
                      <label className="block text-sm font-medium text-gray-700 mb-2">Adjust Satellite View</label>
                      <button
                        onClick={() => setShowSatelliteEditor(true)}
                        className="w-full border-2 border-dashed border-brand-200 rounded-xl p-6 text-center hover:border-brand-600 hover:bg-brand-50 transition-colors group"
                      >
                        <svg className="w-10 h-10 text-brand-700 mx-auto mb-2 group-hover:text-brand-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                        </svg>
                        <p className="text-brand-700 font-medium group-hover:text-brand-800">Pan & Zoom Satellite Image</p>
                        <p className="text-sm text-gray-700 mt-1">Adjust the view to show the correct building</p>
                      </button>
                    </div>
                  )}

                  {/* Divider */}
                  <div className="relative mb-6">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-gray-300" />
                    </div>
                    <div className="relative flex justify-center text-sm">
                      <span className="px-2 bg-white text-gray-700">or upload your own</span>
                    </div>
                  </div>

                  {/* File Upload */}
                  <div className="mb-6">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Upload Image</label>
                    <div className="border-2 border-dashed border-gray-300 rounded-xl p-6 text-center hover:border-brand-600 transition-colors">
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/jpg,image/webp"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) handleImageUpload(file)
                        }}
                        className="hidden"
                        id="property-image-upload"
                        disabled={uploadingImage}
                      />
                      <label
                        htmlFor="property-image-upload"
                        className="cursor-pointer"
                      >
                        {uploadingImage ? (
                          <div className="flex flex-col items-center">
                            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-700 mb-2" />
                            <span className="text-gray-700">Uploading...</span>
                          </div>
                        ) : (
                          <>
                            <svg className="w-10 h-10 text-gray-400 mx-auto mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                            </svg>
                            <p className="text-brand-700 font-medium">Click to upload</p>
                            <p className="text-sm text-gray-700 mt-1">PNG, JPG, WEBP up to 5MB</p>
                          </>
                        )}
                      </label>
                    </div>
                  </div>

                  {/* Divider */}
                  <div className="relative mb-6">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-gray-300" />
                    </div>
                    <div className="relative flex justify-center text-sm">
                      <span className="px-2 bg-white text-gray-700">or paste URL</span>
                    </div>
                  </div>

                  {/* URL Input */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Image URL</label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={imageUrlInput}
                        onChange={(e) => setImageUrlInput(e.target.value)}
                        placeholder="https://example.com/property-photo.jpg"
                        className="flex-1 px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                        disabled={uploadingImage}
                      />
                      <button
                        onClick={handleImageUrlSave}
                        disabled={!imageUrlInput.trim() || uploadingImage}
                        className="px-4 py-2 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed"
                      >
                        Save
                      </button>
                    </div>
                    <p className="text-sm text-gray-700 mt-1">
                      Paste a direct link to an image (must be publicly accessible)
                    </p>
                  </div>

                  {/* Current Image Preview */}
                  {proposal.cover_image_url && (
                    <div className="mt-6 pt-6 border-t">
                      <label className="block text-sm font-medium text-gray-700 mb-2">Current Image</label>
                      <div className="rounded-lg overflow-hidden border border-gray-200">
                        <img
                          src={filesObjectHrefOrExternal(proposal.cover_image_url) ?? undefined}
                          alt="Current property"
                          className="w-full h-40 object-cover"
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
            {!showSatelliteEditor && (
              <div className="p-6 border-t bg-gray-50 rounded-b-2xl flex justify-end gap-3">
                <button
                  onClick={() => { setShowImageModal(false); setImageUrlInput(''); }}
                  className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-100"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
