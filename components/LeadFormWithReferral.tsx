'use client'

import { ChevronDown } from 'lucide-react'
import { BottomBar, ON_TAB_BAR } from '@/components/ui/bottom-bar'
import AddressAutocomplete from '@/components/AddressAutocomplete'
import { useState, useEffect, useRef } from 'react'

import CategoryPicker from '@/components/categories/CategoryPicker'
import { useOrgCategories } from '@/hooks/useOrgCategories'
import { activeCategories } from '@/lib/categories'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import CloseScheduleModal, { type CloseScheduleConfirm } from '@/components/appointments/CloseScheduleModal'
import LeadInspectionScheduleModal from '@/components/leads/LeadInspectionScheduleModal'
import { MANUAL_LEAD_SOURCES } from '@/lib/lead-sources'
import { newLeadGaps } from '@/lib/pipeline-leads'
import { toast } from '@/components/ui/toast'
import { formatPhone } from '@/lib/format'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { t } from '@/lib/org-profile'

interface ReferrerResult {
  id: string
  type: 'customer' | 'lead'
  name: string
  phone: string | null
  email: string | null
  address: string | null
}

interface LeadFormWithReferralProps {
  /** Kept for callers; the company comes from the session on the server. */
  orgId?: string
  userId: string
  defaultBonusAmount?: number
  /** Enables post-create “Schedule inspection” when user also has scheduling:create server-side */
  canScheduleInspection?: boolean
  /** The name field's label (industry profile word; roofing: "Homeowner Name"). */
  nameLabel?: string
  /** The company's word for the first visit, lower case (industry profile; roofing: "inspection"). */
  inspectionWord?: string
  /** The company's service choices (Admin → Campaigns); none = no Service field. */
  serviceChoices?: string[]
  /** People to pick as owner. Given only for a company that set up lead routing: the default is "Me"; "Assign automatically" is an explicit choice. */
  ownerChoices?: Array<{ id: string; name: string }> | null
  /** Source choices for this company (industry profile hides some); none given = every manual source (roofing). */
  leadSources?: ReadonlyArray<{ value: string; label: string }>
}

type SchedulingResources = {
  allowed: boolean
  teams: Array<{ id: string; name: string }>
  users: Array<{ id: string; full_name: string; has_calendar?: boolean }>
  inspectionDurationMinutes: number
}

export default function LeadFormWithReferral({
  userId,
  defaultBonusAmount = 100,
  canScheduleInspection = false,
  nameLabel,
  inspectionWord,
  serviceChoices = [],
  ownerChoices = null,
  leadSources = MANUAL_LEAD_SOURCES,
}: LeadFormWithReferralProps) {
  /** Phone only: the folded fields. */
  const [more, setMore] = useState(false)
  const router = useRouter()
  const orgProfile = useOrgProfile()
  const effectiveNameLabel = nameLabel ?? t(orgProfile, 'leadName')
  const effectiveInspectionWord = inspectionWord ?? t(orgProfile, 'inspection').toLowerCase()
  const [saving, setSaving] = useState(false)
  const [savedLeadId, setSavedLeadId] = useState<string | null>(null)
  /** Snapshot at save-time: address is required so scheduling can place a map pin. */
  const [savedEligibleForSchedule, setSavedEligibleForSchedule] = useState(false)
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false)
  const [slotPickerOpen, setSlotPickerOpen] = useState(false)
  const [selectedSchedule, setSelectedSchedule] = useState<CloseScheduleConfirm | null>(null)
  const [schedulingResources, setSchedulingResources] = useState<SchedulingResources | null>(null)
  const [schedulingLoadError, setSchedulingLoadError] = useState<string | null>(null)
  const [source, setSource] = useState('')
  const [serviceRequested, setServiceRequested] = useState('')
  // The work category (Residential / Commercial / ...): one tap, optional. Hidden when the company has none turned on.
  const categories = useOrgCategories()
  const [category, setCategory] = useState<string | null>(null)
  const [ownerChoice, setOwnerChoice] = useState(userId)
  
  // Referral state
  const [showReferralSearch, setShowReferralSearch] = useState(false)
  const [referralSearch, setReferralSearch] = useState('')
  const [searchResults, setSearchResults] = useState<ReferrerResult[]>([])
  const [searching, setSearching] = useState(false)
  const [selectedReferrer, setSelectedReferrer] = useState<ReferrerResult | null>(null)
  const [bonusAmount, setBonusAmount] = useState(defaultBonusAmount.toString())
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  /** Asked only of a lead that would otherwise never show in Leads (newLeadGaps), and of a blank one. */
  const [errors, setErrors] = useState<{ name?: string; contact?: string }>({})
  const nameRef = useRef<HTMLInputElement>(null)
  const phoneRef = useRef<HTMLInputElement>(null)

  // Form state
  const [form, setForm] = useState({
    homeowner_name: '',
    phone: '',
    email: '',
    address_text: '',
    notes: '',
  })

  // Load default bonus from org settings
  useEffect(() => {
    loadDefaultBonus()
  }, [])

  useEffect(() => {
    if (!canScheduleInspection) return

    let cancelled = false
    setSchedulingLoadError(null)

    fetch('/api/leads/scheduling-resources')
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return
        setSchedulingResources({
          allowed: Boolean(data?.allowed),
          teams: Array.isArray(data?.teams) ? data.teams : [],
          users: Array.isArray(data?.users) ? data.users : [],
          inspectionDurationMinutes:
            typeof data?.inspectionDurationMinutes === 'number' ? data.inspectionDurationMinutes : 60,
        })
      })
      .catch(() => {
        if (!cancelled) setSchedulingLoadError('Could not load scheduling options.')
      })

    return () => {
      cancelled = true
    }
  }, [canScheduleInspection])

  // The company's default bonus, read on the server (GET /api/referrals/for-new-lead). A failed read keeps the form's default.
  const loadDefaultBonus = async () => {
    const res = await fetch('/api/referrals/for-new-lead', { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return
    const body = (await res.json().catch(() => null)) as { defaultBonus?: number | null } | null
    if (body?.defaultBonus) setBonusAmount(String(body.defaultBonus))
  }

  // Auto-show referral search when source is 'referral'
  useEffect(() => {
    if (source === 'referral') {
      setShowReferralSearch(true)
    }
  }, [source])

  // Debounced search for referrers
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current)
    }

    if (referralSearch.length < 2) {
      setSearchResults([])
      return
    }

    searchTimeoutRef.current = setTimeout(() => {
      searchReferrers(referralSearch)
    }, 300)

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current)
      }
    }
  }, [referralSearch])

  const searchReferrers = async (query: string) => {
    setSearching(true)
    try {
      const res = await fetch(`/api/referrals/referrer-search?q=${encodeURIComponent(query)}`)
      const json = res.ok ? await res.json() : { results: [] }
      setSearchResults((json.results ?? []) as ReferrerResult[])
    } catch {
      setSearchResults([])
    }
    setSearching(false)
  }

  const selectReferrer = (referrer: ReferrerResult) => {
    setSelectedReferrer(referrer)
    setReferralSearch('')
    setSearchResults([])
  }

  const clearReferrer = () => {
    setSelectedReferrer(null)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    const gaps = newLeadGaps({ name: form.homeowner_name, phone: form.phone, email: form.email, address: form.address_text, source })
    setErrors({
      ...(gaps?.name ? { name: `Enter the ${effectiveNameLabel.toLowerCase()}.` } : {}),
      ...(gaps?.contact ? { contact: 'Add a phone number or an email.' } : {}),
    })
    if (gaps) {
      ;(gaps.name ? nameRef : phoneRef).current?.focus()
      return
    }

    if (selectedSchedule) {
      const missingScheduleFields = [
        !form.homeowner_name.trim() ? effectiveNameLabel.toLowerCase() : null,
        !form.phone.trim() ? 'phone' : null,
        !form.address_text.trim() ? 'address' : null,
      ].filter(Boolean)

      if (missingScheduleFields.length > 0) {
        toast(`Add ${missingScheduleFields.join(', ')} before saving the scheduled ${effectiveInspectionWord}.`)
        return
      }
    }

    setSaving(true)

    // Create the lead via API
    const response = await fetch('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Without a routing setup the person typing owns it (as always). With one, "Assign automatically" sends no owner so the
        // server routes it; a person picked by hand always wins.
        ...(ownerChoices && ownerChoice === 'auto' ? {} : { owner_user_id: ownerChoices ? ownerChoice : userId }),
        service_requested: serviceRequested || null,
        category,
        homeowner_name: form.homeowner_name || null,
        phone: form.phone || null,
        email: form.email || null,
        address_text: form.address_text || null,
        source: source || null,
        notes: form.notes || null,
      }),
    })

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}))
      console.error('Lead creation error:', errorData)
      toast.error(errorData.error || 'Failed to create lead. Please try again.')
      setSaving(false)
      return
    }

    const { lead_id } = await response.json()
    const lead = { id: lead_id }

    // If there's a referrer selected, the server finds/creates their customer and records the referral
    // (the setter's phone never needs the referrer's phone / email).
    if (selectedReferrer && source === 'referral') {
      const referralRes = await fetch('/api/referrals/for-new-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          referrer_type: selectedReferrer.type,
          referrer_id: selectedReferrer.id,
          referred_lead_id: lead.id,
          bonus_amount: parseFloat(bonusAmount) || defaultBonusAmount,
        }),
      }).catch(() => null)
      if (!referralRes?.ok) console.error('Referral creation error')
      // Don't fail the whole operation, just log it
    }

    const hasSchedulableAddress = !!form.address_text?.trim()

    setSavedLeadId(lead.id)
    setSavedEligibleForSchedule(hasSchedulableAddress)
    if (selectedSchedule) {
      const closerUserId =
        selectedSchedule.useRoundRobin && selectedSchedule.teamId
          ? `team:${selectedSchedule.teamId}`
          : selectedSchedule.closerUserId
      const scheduleRes = await fetch(`/api/leads/${lead.id}/schedule-inspection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inspection_scheduled_for: selectedSchedule.scheduledLocal,
          use_round_robin: selectedSchedule.useRoundRobin,
          closer_user_id: closerUserId,
        }),
      })
      const scheduleData = await scheduleRes.json().catch(() => ({}))

      if (!scheduleRes.ok) {
        toast.error(
          typeof (scheduleData as { error?: string }).error === 'string'
            ? (scheduleData as { error: string }).error
            : 'Lead was created, but scheduling failed. Open the lead to try another slot.'
        )
        setSaving(false)
        return
      }

      router.replace(`/leads/${lead.id}`)
    } else if (canScheduleInspection && hasSchedulableAddress) {
      setScheduleModalOpen(true)
    }
    setSaving(false)
  }

  const startAnotherLead = () => {
    setSavedLeadId(null)
    setSavedEligibleForSchedule(false)
    setScheduleModalOpen(false)
    setForm({
      homeowner_name: '',
      phone: '',
      email: '',
      address_text: '',
      notes: '',
    })
    setErrors({})
    setSource('')
    setServiceRequested('')
    setCategory(null)
    setOwnerChoice(userId)
    setSelectedReferrer(null)
    setSelectedSchedule(null)
  }

  const selectedScheduleLabel = selectedSchedule
    ? new Date(selectedSchedule.scheduledLocal).toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null

  const moreSummary = [
    leadSources.find((o) => o.value === source)?.label ?? 'No source',
    // The picked category is named while folded, so it is never saved unseen.
    ...(categories && activeCategories(categories).length > 0 ? [categories.find((c) => c.slug === category)?.label ?? 'No category'] : []),
    ...(ownerChoices ? [`Owner: ${ownerChoice === userId ? 'Me' : ownerChoice === 'auto' ? 'Assign automatically' : ownerChoices.find((p) => p.id === ownerChoice)?.name ?? 'Me'}`] : []),
    form.notes.trim() ? 'Notes added' : 'No notes',
  ].join(' · ')

  return (
    <>
      {savedLeadId && (
        <div className="mb-6 rounded-lg border border-green-200 bg-green-50 p-4">
          <p className="text-sm font-medium text-green-900 mb-3">Lead saved successfully.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/leads/${savedLeadId}`}
              className="min-h-[44px] items-center inline-flex items-center rounded-md bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800"
            >
              Open lead →
            </Link>
            {canScheduleInspection && savedEligibleForSchedule && (
              <button
                type="button"
                onClick={() => setScheduleModalOpen(true)}
                className="min-h-[44px] items-center inline-flex rounded-md border border-green-700 bg-white px-4 py-2 text-sm font-semibold text-green-900 hover:bg-green-50"
              >
                Schedule {effectiveInspectionWord}…
              </button>
            )}
            <button
              type="button"
              onClick={startAnotherLead}
              className="min-h-[44px] items-center inline-flex rounded-md px-4 py-2 text-sm font-medium text-gray-700 underline-offset-4 hover:underline"
            >
              Create another lead
            </button>
          </div>
          {canScheduleInspection && !savedEligibleForSchedule && (
            <p className="mt-3 text-xs text-amber-800">
              Add an address on the lead record, then use <strong>Schedule {effectiveInspectionWord}</strong> from the lead page.
            </p>
          )}
        </div>
      )}

      <LeadInspectionScheduleModal
        leadId={savedLeadId ?? ''}
        open={scheduleModalOpen && Boolean(savedLeadId)}
        onClose={() => setScheduleModalOpen(false)}
        onScheduled={() => router.replace(`/leads/${savedLeadId ?? ''}`)}
      />

      {schedulingResources?.allowed && (
        <CloseScheduleModal
          open={slotPickerOpen}
          onClose={() => setSlotPickerOpen(false)}
          onConfirm={(params) => {
            setSelectedSchedule(params)
            setSlotPickerOpen(false)
          }}
          closeDurationMinutes={schedulingResources.inspectionDurationMinutes}
          users={schedulingResources.users}
          teams={schedulingResources.teams}
          modalTitle={`Pick ${effectiveInspectionWord} time`}
          intro={
            <p>
              Pick an open {effectiveInspectionWord} slot. It is booked when you create the lead.
            </p>
          }
          summaryHint="This slot will be booked when you create the lead."
          showAvailableCloserCounts
        />
      )}

    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="lead-name" className="text-sm font-medium text-[#2c2c2a]">{effectiveNameLabel}</label>
          <input
            id="lead-name"
            ref={nameRef}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? 'lead-name-error' : undefined}
            value={form.homeowner_name}
            onChange={(e) => { setForm(prev => ({ ...prev, homeowner_name: e.target.value })); setErrors(prev => ({ ...prev, name: undefined })) }}
            className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
            placeholder="Jane Smith"
          />
          {errors.name ? <p id="lead-name-error" className="mt-1 text-sm font-semibold text-red-700">{errors.name}</p> : null}
        </div>
        <div>
          <label htmlFor="lead-phone" className="text-sm font-medium text-[#2c2c2a]">Phone</label>
          <input
            id="lead-phone"
            ref={phoneRef}
            type="tel"
            aria-invalid={errors.contact ? true : undefined}
            aria-describedby={errors.contact ? 'lead-contact-error' : undefined}
            value={form.phone}
            onChange={(e) => { setForm(prev => ({ ...prev, phone: e.target.value })); setErrors(prev => ({ ...prev, contact: undefined })) }}
            className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
            placeholder="(555) 555-5555"
          />
          {errors.contact ? <p id="lead-contact-error" className="mt-1 text-sm font-semibold text-red-700">{errors.contact}</p> : null}
        </div>
        <div>
          <label className="text-sm font-medium text-[#2c2c2a]">Email</label>
          <input
            type="email"
            value={form.email}
            onChange={(e) => { setForm(prev => ({ ...prev, email: e.target.value })); setErrors(prev => ({ ...prev, contact: undefined })) }}
            className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
            placeholder="name@email.com"
          />
        </div>
        <div>
          <label className="text-sm font-medium text-[#2c2c2a]">Address</label>
          <AddressAutocomplete
            mode="full"
            value={form.address_text}
            onChange={(v) => { setForm(prev => ({ ...prev, address_text: v })); setErrors({}) }}
            autoComplete="street-address"
            className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
            placeholder="Start typing the address"
          />
        </div>
        {serviceChoices.length > 0 && (
          <div>
            <label htmlFor="lead-service" className="text-sm font-medium text-[#2c2c2a]">Service requested</label>
            <select
              id="lead-service"
              value={serviceRequested}
              onChange={(e) => setServiceRequested(e.target.value)}
              className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
            >
              <option value="">Not sure</option>
              {serviceChoices.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {canScheduleInspection && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h3 className="text-sm font-semibold text-green-950">Schedule {effectiveInspectionWord}</h3>
              <p className="mt-1 text-sm text-green-950/80">
                Optional. Pick a time now and it is booked when you save.
              </p>
              {selectedScheduleLabel && (
                <p className="mt-2 text-sm font-medium text-green-900">
                  Selected: {selectedScheduleLabel}
                </p>
              )}
              {schedulingLoadError && (
                <p className="mt-2 text-sm font-medium text-amber-800">{schedulingLoadError}</p>
              )}
            </div>
            <div className="flex gap-2">
              {selectedSchedule && (
                <button
                  type="button"
                  onClick={() => setSelectedSchedule(null)}
                  className="min-h-[44px] rounded-ui border border-gray-300 bg-white px-3 py-2 text-base font-semibold text-ink hover:bg-gray-50"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setSlotPickerOpen(true)}
                disabled={!schedulingResources?.allowed}
                className="min-h-[44px] rounded-ui border border-green-800 bg-white px-4 py-2 text-base font-semibold text-green-900 hover:bg-green-50 disabled:cursor-not-allowed disabled:border-gray-400 disabled:bg-gray-200 disabled:text-ink"
              >
                {selectedSchedule ? 'Change slot' : !schedulingResources && !schedulingLoadError ? 'Loading times…' : 'Pick available slot'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Referral Section */}
      {source === 'referral' && (
        <div className="bg-brand-50 border border-brand-200 rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <svg className="w-5 h-5 text-brand-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
              <h3 className="font-medium text-brand-900">Referral Information</h3>
            </div>
          </div>

          {selectedReferrer ? (
            <div className="bg-white rounded-lg p-3 border border-brand-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-medium text-gray-900">{selectedReferrer.name}</p>
                  <p className="text-sm text-gray-700">
                    {selectedReferrer.type === 'customer' ? 'Customer' : 'Previous Lead'}
                    {selectedReferrer.phone && ` • ${formatPhone(selectedReferrer.phone)}`}
                  </p>
                  {selectedReferrer.address && (
                    <p className="text-sm text-gray-700">{selectedReferrer.address}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={clearReferrer}
                  aria-label="Remove referrer"
                  className="flex h-11 w-11 items-center justify-center text-gray-700 hover:text-red-600"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              
              {/* Bonus Amount */}
              <div className="mt-3 pt-3 border-t">
                <label className="text-sm font-medium text-gray-700">Referral Bonus Amount</label>
                <div className="mt-1 relative w-32">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-700">$</span>
                  <input
                    type="number"
                    value={bonusAmount}
                    onChange={(e) => setBonusAmount(e.target.value)}
                    aria-label="Referral bonus amount"
                    className="min-h-[44px] w-full pl-7 pr-3 border border-gray-300 rounded text-base"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div>
              <label className="text-sm font-medium text-brand-900 mb-2 block">
                Who referred this lead?
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={referralSearch}
                  onChange={(e) => setReferralSearch(e.target.value)}
                  placeholder="Name, phone or address"
                  className="min-h-[44px] w-full px-4 py-2 text-base border border-brand-200 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                />
                {searching && (
                  <div className="absolute right-3 top-1/2 -translate-y-1/2">
                    <svg className="animate-spin h-5 w-5 text-brand-700" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                  </div>
                )}
              </div>

              {/* Search Results */}
              {searchResults.length > 0 && (
                <div className="mt-2 bg-white border border-brand-200 rounded-lg shadow-lg max-h-60 overflow-y-auto">
                  {searchResults.map((result) => (
                    <button
                      key={`${result.type}-${result.id}`}
                      type="button"
                      onClick={() => selectReferrer(result)}
                      className="w-full px-4 py-3 text-left hover:bg-brand-50 border-b last:border-b-0 transition"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium text-gray-900">{result.name}</p>
                          <p className="text-sm text-gray-700">
                            {result.phone ? formatPhone(result.phone) : result.email || 'No contact info'}
                          </p>
                          {result.address && (
                            <p className="text-xs text-gray-600">{result.address}</p>
                          )}
                        </div>
                        <span className={`px-2 py-0.5 text-xs rounded ${
                          result.type === 'customer' 
                            ? 'bg-green-100 text-green-700' 
                            : 'bg-blue-100 text-blue-700'
                        }`}>
                          {result.type === 'customer' ? 'Customer' : 'Lead'}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {referralSearch.length >= 2 && searchResults.length === 0 && !searching && (
                <p className="mt-2 text-sm text-brand-700">
                  No matching customers or leads found. The referral can be added later.
                </p>
              )}

              {referralSearch.length < 2 && referralSearch.length > 0 && (
                <p className="mt-2 text-sm text-gray-700">
                  Type at least 2 characters to search...
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* A phone folds the fields that already have a good answer; the closed row says what they hold. A referral opens it. */}
      <div>
        <button
          type="button"
          aria-expanded={more}
          aria-controls="lead-more"
          onClick={() => setMore((v) => !v)}
          className="flex min-h-[56px] w-full items-center justify-between gap-3 rounded-ui border border-gray-300 px-3 py-2 text-left text-base text-[#2c2c2a] md:hidden"
        >
          <span className="min-w-0">
            <span className="font-semibold">More details</span>
            <span className="block truncate text-sm">{moreSummary}</span>
          </span>
          <ChevronDown aria-hidden="true" className={`h-5 w-5 shrink-0 ${more ? 'rotate-180' : ''}`} />
        </button>
        <div id="lead-more" className={`${more ? 'mt-3 grid' : 'hidden'} grid-cols-1 gap-4 md:mt-0 md:grid md:grid-cols-2`}>
        <div>
          <label className="text-sm font-medium text-[#2c2c2a]">Source</label>
          <select
            value={source}
            onChange={(e) => { setSource(e.target.value); setErrors({}) }}
            className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
          >
            <option value="">Select source</option>
            {leadSources.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {categories && activeCategories(categories).length > 0 && (
          <div>
            <span className="text-sm font-medium text-[#2c2c2a]">Category</span>
            <div className="mt-2">
              <CategoryPicker options={categories} value={category} onChange={setCategory} label="Category" />
            </div>
          </div>
        )}
        {ownerChoices && (
          <div>
            <label htmlFor="lead-owner" className="text-sm font-medium text-[#2c2c2a]">Owner</label>
            <select
              id="lead-owner"
              value={ownerChoice}
              onChange={(e) => setOwnerChoice(e.target.value)}
              className="mt-2 w-full min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
            >
              <option value={userId}>Me</option>
              <option value="auto">Assign automatically</option>
              {ownerChoices.filter((p) => p.id !== userId).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
        )}
      {/* Notes */}
      <div className="md:col-span-2">
        <label className="text-sm font-medium text-[#2c2c2a]">Notes</label>
        <textarea
          value={form.notes}
          onChange={(e) => setForm(prev => ({ ...prev, notes: e.target.value }))}
          rows={3}
          className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]"
          placeholder="Add details about the lead..."
        />
      </div>
        </div>
      </div>

      {source !== 'referral' && (
          <button
            type="button"
            onClick={() => { setSource('referral'); setMore(true) }}
            className="min-h-[44px] text-base font-medium text-brand-700 hover:text-brand-900"
          >
            This is a referral
          </button>
      )}

      {/* Submit: pinned above the tabs on a phone, in the page from sm up. */}
      <BottomBar nav className={ON_TAB_BAR}>
        <button
          type="submit"
          disabled={saving || !!savedLeadId}
          className="min-h-[48px] w-full rounded-ui bg-brand-700 px-6 py-2 text-base font-semibold text-white hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 sm:w-auto"
        >
          {saving ? 'Creating...' : savedLeadId ? 'Lead created' : 'Create lead'}
        </button>
      </BottomBar>
    </form>
    </>
  )
}
