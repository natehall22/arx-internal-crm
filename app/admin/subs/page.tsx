'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { useOrgBrandNames, useOrgProfile } from '@/hooks/useOrgFeatures'
import { BASE_TERMS } from '@/lib/industry-profiles'
import type { ColumnDef } from '@tanstack/react-table'
import { Button } from '@/components/ui/button'
import { DataTable, type TableFilter, type TableView } from '@/components/ui/data-table'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import PhoneLink from '@/components/PhoneLink'
import { DEFAULT_ORG_TRADES, serviceIsTrade, tradeOptions, type OrgTradeOption } from '@/lib/org-trades'
import CrewTimeSetup from '@/components/time/CrewTimeSetup'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'

interface SubContractor {
  id: string
  company_name: string
  contact_name: string | null
  phone: string | null
  email: string | null
  scheduling_email: string | null
  scheduling_calendar_id: string | null
  calendar_share_verified_at: string | null
  services: string[]
  active: boolean
  portal_access_enabled: boolean
  rating: number | null
  created_at: string
}

const subColumns: ColumnDef<SubContractor, any>[] = [
  { id: 'company', header: 'Company', accessorFn: (x) => x.company_name, meta: { mobile: 'title' } },
  {
    id: 'contact',
    header: 'Contact',
    accessorFn: (x) => [x.contact_name, x.phone, x.email].filter(Boolean).join(' '),
    cell: (c) => {
      const x = c.row.original
      return (
        <span>
          {x.contact_name ? <span className="block">{x.contact_name}</span> : null}
          {x.phone ? <span className="block text-ui-sm text-ink-muted"><PhoneLink value={x.phone} /></span> : null}
          {x.email ? <span className="block break-all text-ui-sm text-ink-muted">{x.email}</span> : null}
        </span>
      )
    },
  },
  { id: 'services', header: 'Services', accessorFn: (x) => (x.services ?? []).join(', ') },
  { id: 'status', header: 'Status', accessorFn: (x) => (x.active ? 'Active' : 'Inactive') },
]
const SUB_FILTERS: TableFilter<SubContractor>[] = [
  { key: 'active', label: 'Status', options: [{ value: 'yes', label: 'Active' }, { value: 'no', label: 'Inactive' }], accessor: (x) => (x.active ? 'yes' : 'no') },
]
const SUB_VIEWS: TableView[] = [
  { id: 'sys:active', name: 'Active', state: { sorting: [{ id: 'company', desc: false }], search: '', filters: { active: 'yes' } } },
  { id: 'sys:inactive', name: 'Inactive', state: { sorting: [{ id: 'company', desc: false }], search: '', filters: { active: 'no' } } },
]

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Plain-language steps a sub can follow with no Google/tech background.
// Written so Nathan can paste this whole block into a text message to a crew
// as-is. Keep the free/busy-only reassurance explicit — that's the line that
// gets a crew to actually do this instead of ignoring it.
//
// The address comes from the server (`orgs.install_scheduling_user_id`), which
// is the SAME account the availability read acts as. Hardcoding it, or reading a
// separate env var, would let the address crews are told drift away from the
// calendar anyone actually looks at.
function buildCalendarShareInstructions(shareEmail: string | null, company: string, provider: 'google' | 'microsoft' | null = null): string {
  const address = shareEmail || (provider === 'microsoft' ? '[add the email crews should share with]' : '[set an install scheduling account in Ops settings]')
  if (provider === 'microsoft') {
    return `Share your calendar with ${company} (optional)

This lets us see when your crew is already busy so we don't double-book you. ${company} will only ever see that a time is "busy" — never the appointment details, never what the job is.

1. On a computer, open Outlook on the web (outlook.office.com/calendar).
2. At the top, click "Share", then choose your calendar.
3. Enter this address: ${address}
4. Set the permission to "Can view when I'm busy".
5. Click "Share".

That's it. ${company} will only see when you're busy, never any details about the appointment. This is optional — it just helps us schedule installs more accurately around your other jobs.`
  }
  return `Share your calendar with ${company} (optional)

This lets us see when your crew is already busy so we don't double-book you. ${company} will only ever see that a time is "busy" — never the appointment details, never what the job is.

1. On a computer, open Google Calendar (calendar.google.com).
2. Click the gear icon in the top right, then "Settings".
3. On the left, under "Settings for my calendars", click your calendar's name.
4. Click "Share with specific people or groups".
5. Click "Add people and groups" and enter this address: ${address}
6. Under permissions, choose "See only free/busy (hide details)".
7. Click "Send".

That's it. ${company} will only see when you're busy, never any details about the appointment. This is optional — it just helps us schedule installs more accurately around your other jobs.`
}

export default function SubContractorsPage() {
  const router = useRouter()
  // The company's word for subcontractors (industry profile). The default profile keeps this page's own spelling.
  const subsTerm = useOrgProfile().terms.subs
  const brandNames = useOrgBrandNames()
  const subsHeading = subsTerm === BASE_TERMS.subs ? 'Sub-Contractors' : subsTerm
  // One entry's word: the default profile keeps this page's own spelling ("Sub-Contractor").
  const subTerm = useOrgProfile().terms.sub
  const isBase = subsTerm === BASE_TERMS.subs
  const oneWord = isBase ? 'Sub-Contractor' : subTerm
  const oneLower = isBase ? 'sub-contractor' : subTerm.toLowerCase()
  const manyLower = isBase ? 'sub-contractors' : subsTerm.toLowerCase()
  const [subs, setSubs] = useState<SubContractor[]>([])
  /** The company account crews share their calendar with — server-resolved, see the API route. */
  const [installSchedulingEmail, setInstallSchedulingEmail] = useState<string | null>(null)
  /** Which calendar that account has connected (Google or Outlook), so the share steps match what the crew will see. */
  const [installSchedulingProvider, setInstallSchedulingProvider] = useState<'google' | 'microsoft' | null>(null)
  const calendarShareInstructions = buildCalendarShareInstructions(installSchedulingEmail, brandNames.shortName, installSchedulingProvider)
  const [loading, setLoading] = useState(true)
  const [showModal, setShowModal] = useState(false)
  const [editingSub, setEditingSub] = useState<SubContractor | null>(null)
  const orgFeatures = useOrgFeatures()
  const [saving, setSaving] = useState(false)
  const [orgId, setOrgId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [instructionsCopied, setInstructionsCopied] = useState(false)
  const instructionsCopyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [formData, setFormData] = useState({
    company_name: '',
    contact_name: '',
    phone: '',
    email: '',
    scheduling_email: '',
    scheduling_calendar_id: '',
    address: '',
    city: '',
    state: '',
    zip: '',
    license_number: '',
    services: [] as string[],
    internal_notes: '',
    portal_access_enabled: false,
  })

  // Services = the company's active trades (from /api/admin/subs). Values saved before (e.g. "Doors") stay on the sub and
  // show as extra chips so they can still be seen and removed.
  const [trades, setTrades] = useState<OrgTradeOption[]>(() => tradeOptions(DEFAULT_ORG_TRADES.map((t) => ({ ...t }))))
  const serviceTrades = trades.filter((t) => t.active)
  const otherServices = formData.services.filter((v) => !serviceTrades.some((t) => serviceIsTrade(v, t)))

  useEffect(() => {
    loadSubs()
  }, [])

  useEffect(() => () => {
    if (instructionsCopyTimer.current) clearTimeout(instructionsCopyTimer.current)
  }, [])

  const copyInstructions = async () => {
    try {
      await navigator.clipboard.writeText(calendarShareInstructions)
      setInstructionsCopied(true)
      if (instructionsCopyTimer.current) clearTimeout(instructionsCopyTimer.current)
      instructionsCopyTimer.current = setTimeout(() => setInstructionsCopied(false), 2000)
    } catch {
      prompt('Copy these instructions:', calendarShareInstructions)
    }
  }

  const loadSubs = async () => {
    try {
      const response = await fetch('/api/admin/subs')
      
      if (response.status === 401) {
        router.push('/login')
        return
      }
      
      if (response.status === 403) {
        router.push('/dashboard')
        return
      }
      
      if (!response.ok) {
        const data = await response.json()
        setError(data.error || 'Failed to load data')
        setLoading(false)
        return
      }
      
      const data = await response.json()
      setSubs(data.subs || [])
      if (Array.isArray(data.trades) && data.trades.length > 0) setTrades(data.trades)
      setInstallSchedulingEmail(
        typeof data.installSchedulingEmail === 'string' ? data.installSchedulingEmail : null
      )
      setInstallSchedulingProvider(data.installSchedulingProvider === 'microsoft' ? 'microsoft' : data.installSchedulingProvider === 'google' ? 'google' : null)
      setOrgId(data.orgId)
      setLoading(false)
    } catch (err) {
      console.error('Subs page error:', err)
      setError('Failed to load data')
      setLoading(false)
    }
  }

  const openModal = (sub?: SubContractor) => {
    if (sub) {
      setEditingSub(sub)
      setFormData({
        company_name: sub.company_name,
        contact_name: sub.contact_name || '',
        phone: sub.phone || '',
        email: sub.email || '',
        scheduling_email: sub.scheduling_email || '',
        scheduling_calendar_id: sub.scheduling_calendar_id || '',
        address: '',
        city: '',
        state: '',
        zip: '',
        license_number: '',
        services: sub.services || [],
        internal_notes: '',
        portal_access_enabled: sub.portal_access_enabled,
      })
    } else {
      setEditingSub(null)
      setFormData({
        company_name: '',
        contact_name: '',
        phone: '',
        email: '',
        scheduling_email: '',
        scheduling_calendar_id: '',
        address: '',
        city: '',
        state: '',
        zip: '',
        license_number: '',
        services: [],
        internal_notes: '',
        portal_access_enabled: false,
      })
    }
    setShowModal(true)
  }

  const toggleTradeService = (trade: OrgTradeOption) => {
    setFormData(prev => ({
      ...prev,
      services: prev.services.some(v => serviceIsTrade(v, trade))
        ? prev.services.filter(v => !serviceIsTrade(v, trade))
        : [...prev.services, trade.label],
    }))
  }

  const removeService = (service: string) => {
    setFormData(prev => ({ ...prev, services: prev.services.filter(v => v !== service) }))
  }

  const saveSub = async () => {
    if (!formData.company_name) {
      toast.error('Company name is required')
      return
    }

    const schedulingEmail = formData.scheduling_email.trim()
    if (schedulingEmail && !EMAIL_PATTERN.test(schedulingEmail)) {
      toast.error('Scheduling email must be a valid email address (or left blank)')
      return
    }

    const schedulingCalendarId = formData.scheduling_calendar_id.trim()
    if (schedulingCalendarId && !EMAIL_PATTERN.test(schedulingCalendarId)) {
      toast.error('Calendar address must be a valid email address (or left blank)')
      return
    }

    setSaving(true)

    try {
      const subData: any = {
        company_name: formData.company_name,
        contact_name: formData.contact_name || null,
        phone: formData.phone || null,
        email: formData.email || null,
        scheduling_email: schedulingEmail || null,
        scheduling_calendar_id: schedulingCalendarId || null,
        address: formData.address || null,
        city: formData.city || null,
        state: formData.state || null,
        zip: formData.zip || null,
        license_number: formData.license_number || null,
        services: formData.services,
        internal_notes: formData.internal_notes || null,
        portal_access_enabled: formData.portal_access_enabled,
      }

      if (editingSub) {
        subData.id = editingSub.id
        const response = await fetch('/api/admin/subs', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subData),
        })
        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.error || 'Failed to update sub')
        }
      } else {
        const response = await fetch('/api/admin/subs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subData),
        })
        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.error || 'Failed to create sub')
        }
      }

      setShowModal(false)
      await loadSubs()
    } catch (error: any) {
      console.error('Error saving sub:', error)
      toast.error(error.message || 'Failed to save ' + oneLower)
    } finally {
      setSaving(false)
    }
  }

  const toggleActive = async (sub: SubContractor) => {
    try {
      const response = await fetch('/api/admin/subs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: sub.id, active: !sub.active }),
      })
      if (!response.ok) {
        throw new Error('Failed to update sub')
      }
      await loadSubs()
    } catch (error) {
      console.error('Error toggling sub:', error)
    }
  }

  const deleteSub = async (sub: SubContractor) => {
    if (!(await confirmDialog({ title: `Are you sure you want to delete "${sub.company_name}"? This cannot be undone.`, destructive: true }))) {
      return
    }

    try {
      const response = await fetch(`/api/admin/subs?id=${sub.id}`, {
        method: 'DELETE',
      })
      
      if (!response.ok) {
        const data = await response.json()
        toast.error(data.error || 'Failed to delete subcontractor')
        return
      }
      
      await loadSubs()
    } catch (error) {
      console.error('Error deleting sub:', error)
      toast.error('Failed to delete subcontractor')
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" />
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="mb-6">
          <SettingsBackLink />
        </div>

        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">{subsHeading}</h1>
            <p className="text-gray-700 mt-1">{isBase ? 'Manage your sub-contractor network' : `Manage your ${manyLower}`}</p>
          </div>
          <button
            onClick={() => openModal()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            {`Add ${oneWord}`}
          </button>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-4 mb-6">
          <div className="bg-white rounded-xl shadow-sm border p-4">
            <div className="text-2xl font-bold text-gray-900">{subs.length}</div>
            <div className="text-sm text-gray-700">{isBase ? 'Total Subs' : 'Total'}</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm border p-4">
            <div className="text-2xl font-bold text-green-600">
              {subs.filter(s => s.active).length}
            </div>
            <div className="text-sm text-gray-700">Active</div>
          </div>
          <div className="bg-white rounded-xl shadow-sm border p-4">
            <div className="text-2xl font-bold text-gray-600">
              {subs.filter(s => !s.active).length}
            </div>
            <div className="text-sm text-gray-700">Inactive</div>
          </div>
        </div>

        {/* Subs List */}
        {subs.length === 0 ? (
          <div className="bg-white rounded-xl shadow-sm border p-12 text-center">
            <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
              </svg>
            </div>
            <h3 className="text-lg font-medium text-gray-900 mb-2">{`No ${manyLower} yet`}</h3>
            <p className="text-gray-700 mb-4">{`Add your first ${oneLower} to get started`}</p>
            <button
              onClick={() => openModal()}
              className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700"
            >
              {`Add ${oneWord}`}
            </button>
          </div>
        ) : (
          <DataTable
            columns={subColumns}
            data={subs}
            tableKey="subs"
            getRowId={(x) => x.id}
            searchPlaceholder="Search company, contact, phone or service"
            filters={SUB_FILTERS}
            systemViews={SUB_VIEWS}
            defaultViewId="sys:active"
            initialSorting={[{ id: 'company', desc: false }]}
            rowActions={(sub) => (
              <div className="flex justify-end gap-1">
                <Button variant="ghost" size="sm" onClick={() => openModal(sub)}>Edit</Button>
                <Button variant="ghost" size="sm" onClick={() => toggleActive(sub)}>{sub.active ? 'Deactivate' : 'Activate'}</Button>
                <Button variant="ghost" size="sm" onClick={() => deleteSub(sub)} aria-label={`Delete ${sub.company_name}`}>Delete</Button>
              </div>
            )}
            empty={{ title: `No ${manyLower} match`, body: 'Try another view.' }}
          />
        )}

        {/* Modal */}
        {showModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
              <div className="p-6 border-b">
                <h2 className="text-xl font-bold text-gray-900">
                  {editingSub ? `Edit ${oneWord}` : `Add ${oneWord}`}
                </h2>
              </div>
              <div className="p-6 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Company Name *</label>
                    <input
                      type="text"
                      value={formData.company_name}
                      onChange={(e) => setFormData(prev => ({ ...prev, company_name: e.target.value }))}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Contact Name</label>
                    <input
                      type="text"
                      value={formData.contact_name}
                      onChange={(e) => setFormData(prev => ({ ...prev, contact_name: e.target.value }))}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Phone</label>
                    <input
                      type="tel"
                      value={formData.phone}
                      onChange={(e) => setFormData(prev => ({ ...prev, phone: e.target.value }))}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Email</label>
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData(prev => ({ ...prev, email: e.target.value }))}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="scheduling_email" className="block text-sm font-medium mb-2" style={{ color: '#2c2c2a' }}>
                    Scheduling email
                  </label>
                  <input
                    id="scheduling_email"
                    type="email"
                    value={formData.scheduling_email}
                    onChange={(e) => setFormData(prev => ({ ...prev, scheduling_email: e.target.value }))}
                    placeholder="crew@example.com"
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg min-h-[44px]"
                    style={{ color: '#2c2c2a' }}
                  />
                  <p className="text-sm mt-1" style={{ color: '#2c2c2a' }}>
                    Where install invites go. Whenever a job is scheduled, moved, or cancelled, this
                    address gets a calendar invite with the date, address and job number.
                    <strong> Any email works</strong> — Gmail, Outlook, iCloud, whatever they already
                    use. They don&apos;t need a Google account, and there&apos;s nothing for them to set
                    up: the invite opens in their normal mail app and adds to their calendar in one tap.
                    Leave blank and the job still schedules, but the crew won&apos;t be told.
                  </p>
                </div>

                <div>
                  <label htmlFor="scheduling_calendar_id" className="block text-sm font-medium mb-2" style={{ color: '#2c2c2a' }}>
                    Calendar address (optional)
                  </label>
                  <input
                    id="scheduling_calendar_id"
                    type="email"
                    value={formData.scheduling_calendar_id}
                    onChange={(e) => setFormData(prev => ({ ...prev, scheduling_calendar_id: e.target.value }))}
                    placeholder="Leave blank to use the scheduling email above"
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg min-h-[44px]"
                    style={{ color: '#2c2c2a' }}
                  />
                  <p className="text-sm mt-1" style={{ color: '#2c2c2a' }}>
                    Only needed if the calendar the crew shares with {brandNames.shortName} (see below) is a{' '}
                    <strong>different</strong> address than the scheduling email above.{' '}
                    <strong>Leaving this blank is the normal case</strong> — {brandNames.shortName} will check the
                    scheduling email&apos;s calendar for availability instead.
                  </p>
                </div>

                <div className="p-4 rounded-lg border" style={{
                  borderColor: editingSub?.calendar_share_verified_at ? '#bbf7d0' : '#fde68a',
                  backgroundColor: editingSub?.calendar_share_verified_at ? '#f0fdf4' : '#fffbeb',
                }}>
                  <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: '#2c2c2a' }}>
                    <span aria-hidden="true">{editingSub?.calendar_share_verified_at ? '✅' : '⚠️'}</span>
                    {editingSub ? (
                      editingSub.calendar_share_verified_at ? (
                        <span>
                          Calendar connected — last checked{' '}
                          {new Date(editingSub.calendar_share_verified_at).toLocaleString('en-US', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </span>
                      ) : (
                        <span>Calendar not shared yet</span>
                      )
                    ) : (
                      <span>Calendar sharing status (save this sub first)</span>
                    )}
                  </div>

                  {(!editingSub || !editingSub.calendar_share_verified_at) && (
                    <div className="mt-3">
                      <p className="text-sm" style={{ color: '#2c2c2a' }}>
                        Text or read these steps to the crew so {brandNames.shortName} can see when they&apos;re already
                        busy before booking a new install:
                      </p>
                      <pre
                        className="mt-2 whitespace-pre-wrap text-sm p-3 bg-white border border-gray-200 rounded-lg"
                        style={{ color: '#2c2c2a', fontFamily: 'inherit' }}
                      >
                        {calendarShareInstructions}
                      </pre>
                      <button
                        type="button"
                        onClick={copyInstructions}
                        className="mt-2 min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium hover:bg-gray-100"
                        style={{ color: '#2c2c2a' }}
                      >
                        {instructionsCopied ? 'Copied ✓' : 'Copy instructions'}
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Services</label>
                  <div className="flex flex-wrap gap-2">
                    {serviceTrades.map(trade => (
                      <button
                        key={trade.slug}
                        type="button"
                        onClick={() => toggleTradeService(trade)}
                        className={`px-3 py-1.5 rounded-lg text-sm ${
                          formData.services.some(v => serviceIsTrade(v, trade))
                            ? 'bg-indigo-600 text-white'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                        }`}
                      >
                        {trade.label}
                      </button>
                    ))}
                    {otherServices.map(service => (
                      <button
                        key={`other-${service}`}
                        type="button"
                        onClick={() => removeService(service)}
                        title="Saved earlier — not one of your trades. Tap to remove."
                        className="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 text-white"
                      >
                        {service} ✕
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">License Number</label>
                  <input
                    type="text"
                    value={formData.license_number}
                    onChange={(e) => setFormData(prev => ({ ...prev, license_number: e.target.value }))}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                  />
                </div>

                {editingSub && orgFeatures.timeTracking ? <CrewTimeSetup subId={editingSub.id} /> : null}

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Internal Notes</label>
                  <textarea
                    value={formData.internal_notes}
                    onChange={(e) => setFormData(prev => ({ ...prev, internal_notes: e.target.value }))}
                    rows={3}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg"
                  />
                </div>

              </div>
              <div className="p-6 border-t flex justify-end gap-3">
                <button
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-900"
                >
                  Cancel
                </button>
                <button
                  onClick={saveSub}
                  disabled={saving}
                  className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
