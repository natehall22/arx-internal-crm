'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { clientLinkBase } from '@/lib/app-url'
import WebsiteFormBox from '@/components/admin/WebsiteFormBox'
import ConnectWebsite from '@/components/admin/ConnectWebsite'
import { readServiceOptions } from '@/lib/lead-intake'
import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import Nav from '@/components/Nav'
import { MoreMenu } from '@/components/ui/more-menu'
import { PHONE_CARDS, PHONE_FIELDS } from '@/components/ui/phone-cards'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'

type Campaign = {
  id: string
  name: string
  description: string | null
  source_type: string
  channel: string
  budget: number | null
  spent: number | null
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  google_campaign_id: string | null
  facebook_campaign_id: string | null
  is_active: boolean
  start_date: string | null
  end_date: string | null
  total_leads: number
  total_appointments: number
  total_sales: number
  total_revenue: number
  cost_per_lead: number | null
  created_at: string
}

type LeadSource = {
  id: string
  name: string
  source_type: string
  /** Null for people who may manage sources but not see the token (regional managers): only admins / owners get it. */
  webhook_token: string | null
  webhook_enabled: boolean
  default_campaign_id: string | null
  auto_assign_user_id: string | null
  service_options?: string[] | null
  public_form?: boolean | null
  form_daily_cap?: number | null
  /** The source behind the company's request page: set up in Connect your website, no webhook of its own. */
  request_page?: boolean
  is_active: boolean
  /** Counted from the leads (same as Connect your website); null = could not be read. */
  leads_count: number | null
  /** The company's own day, as words. */
  last_lead_day: string | null
  campaigns: { id: string; name: string } | null
  auto_assign_user: { id: string; full_name: string; email: string } | null
}

type User = {
  id: string
  full_name: string
  email: string
}

const allSourceTypes = [
  { value: 'website', label: 'Website' },
  { value: 'google_ads', label: 'Google Ads' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'bing_ads', label: 'Bing Ads' },
  { value: 'referral', label: 'Referral' },
  { value: 'canvass', label: 'Canvass' },
  { value: 'door_knock', label: 'Door Knock' },
  { value: 'phone_call', label: 'Phone Call' },
  { value: 'walk_in', label: 'Walk-In' },
  { value: 'home_show', label: 'Home Show' },
  { value: 'partner', label: 'Partner' },
  { value: 'other', label: 'Other' },
]

const channelTypes = [
  { value: 'inbound', label: 'Inbound' },
  { value: 'outbound', label: 'Outbound' },
]

type ListLoad = 'ok' | 'denied' | 'failed'
const listLoad = (res: Response): ListLoad => (res.ok ? 'ok' : res.status === 403 ? 'denied' : 'failed')

type Tab = 'website' | 'campaigns' | 'sources'
const tabFrom = (v: string | null): Tab => (v === 'website' || v === 'sources' ? v : 'campaigns')

export default function CampaignsPage() {
  return <Suspense><CampaignsScreen /></Suspense>
}

function CampaignsScreen() {
  /** Canvass / Door Knock sources only exist for a company that door-knocks (feature switch Canvassing). */
  const canvassing = useOrgFeatures().canvassing
  const sourceTypes = canvassing ? allSourceTypes : allSourceTypes.filter((t) => t.value !== 'canvass' && t.value !== 'door_knock')
  // `?tab=website` is where the bell, the email and Settings link to; following it with the page already open switches the tab too.
  const wanted = useSearchParams()?.get('tab') ?? null
  const [activeTab, setActiveTab] = useState<Tab>(tabFrom(wanted))
  useEffect(() => {
    if (wanted) setActiveTab(tabFrom(wanted))
  }, [wanted])
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [leadSources, setLeadSources] = useState<LeadSource[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  
  // Campaign modal state
  const [showCampaignModal, setShowCampaignModal] = useState(false)
  const [editingCampaign, setEditingCampaign] = useState<Campaign | null>(null)
  const [campaignForm, setCampaignForm] = useState({
    name: '',
    description: '',
    source_type: 'website',
    channel: 'inbound',
    budget: '',
    utm_source: '',
    utm_medium: '',
    utm_campaign: '',
    google_campaign_id: '',
    facebook_campaign_id: '',
    start_date: '',
    end_date: '',
  })
  
  // Lead source modal state
  const [showSourceModal, setShowSourceModal] = useState(false)
  const [editingSource, setEditingSource] = useState<LeadSource | null>(null)
  const [sourceForm, setSourceForm] = useState({
    name: '',
    source_type: 'website',
    default_campaign_id: '',
    auto_assign_user_id: '',
    services: '',
  })
  
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The two lists load apart: someone may see campaigns and not lead sources (403).
  const [campaignsLoad, setCampaignsLoad] = useState<ListLoad>('ok')
  const [sourcesLoad, setSourcesLoad] = useState<ListLoad>('ok')

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      const [campaignsRes, sourcesRes, usersRes] = await Promise.all([
        fetch('/api/campaigns'),
        fetch('/api/lead-sources'),
        // Assignment choices: the company's active people (GET /api/users; the browser holds no database session).
        fetch('/api/users').catch(() => null),
      ])
      setCampaignsLoad(listLoad(campaignsRes))
      setSourcesLoad(listLoad(sourcesRes))

      const campaignsJson = campaignsRes.ok ? await campaignsRes.json() : { campaigns: [] }
      const sourcesJson = sourcesRes.ok ? await sourcesRes.json() : { leadSources: [] }

      setCampaigns(campaignsJson.campaigns || [])
      setLeadSources(sourcesJson.leadSources || [])

      // User options are helpful for assignment, but they should not block the campaign list.
      const usersJson = usersRes && usersRes.ok ? await usersRes.json().catch(() => ({ users: [] })) : { users: [] }
      setUsers(usersJson.users || [])
    } catch (err) {
      console.error('Error loading campaigns data:', err)
      setCampaignsLoad('failed')
      setSourcesLoad('failed')
    } finally {
      setLoading(false)
    }
  }

  // Campaign functions
  const openCampaignModal = (campaign?: Campaign) => {
    if (campaign) {
      setEditingCampaign(campaign)
      setCampaignForm({
        name: campaign.name,
        description: campaign.description || '',
        source_type: campaign.source_type,
        channel: campaign.channel,
        budget: campaign.budget?.toString() || '',
        utm_source: campaign.utm_source || '',
        utm_medium: campaign.utm_medium || '',
        utm_campaign: campaign.utm_campaign || '',
        google_campaign_id: campaign.google_campaign_id || '',
        facebook_campaign_id: campaign.facebook_campaign_id || '',
        start_date: campaign.start_date || '',
        end_date: campaign.end_date || '',
      })
    } else {
      setEditingCampaign(null)
      setCampaignForm({
        name: '',
        description: '',
        source_type: 'website',
        channel: 'inbound',
        budget: '',
        utm_source: '',
        utm_medium: '',
        utm_campaign: '',
        google_campaign_id: '',
        facebook_campaign_id: '',
        start_date: '',
        end_date: '',
      })
    }
    setError(null)
    setShowCampaignModal(true)
  }

  const saveCampaign = async () => {
    if (!campaignForm.name.trim()) {
      setError('Name is required')
      return
    }

    setSaving(true)
    setError(null)

    const payload = {
      id: editingCampaign?.id,
      name: campaignForm.name.trim(),
      description: campaignForm.description.trim() || null,
      source_type: campaignForm.source_type,
      channel: campaignForm.channel,
      budget: campaignForm.budget ? parseFloat(campaignForm.budget) : null,
      utm_source: campaignForm.utm_source || null,
      utm_medium: campaignForm.utm_medium || null,
      utm_campaign: campaignForm.utm_campaign || null,
      google_campaign_id: campaignForm.google_campaign_id || null,
      facebook_campaign_id: campaignForm.facebook_campaign_id || null,
      start_date: campaignForm.start_date || null,
      end_date: campaignForm.end_date || null,
    }

    const response = await fetch('/api/campaigns', {
      method: editingCampaign ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    const result = await response.json()

    if (!response.ok) {
      setError(result.error || 'Failed to save campaign')
      setSaving(false)
      return
    }

    setShowCampaignModal(false)
    await loadData()
    setSaving(false)
  }

  const deleteCampaign = async (campaign: Campaign) => {
    if (!(await confirmDialog({ title: `Delete "${campaign.name}"? This cannot be undone.`, destructive: true }))) return

    const response = await fetch(`/api/campaigns?id=${campaign.id}`, {
      method: 'DELETE',
    })

    if (response.ok) {
      await loadData()
    } else {
      const result = await response.json()
      toast.error(result.error || 'Failed to delete campaign')
    }
  }

  const toggleCampaignActive = async (campaign: Campaign) => {
    const response = await fetch('/api/campaigns', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: campaign.id, is_active: !campaign.is_active }),
    })

    if (response.ok) {
      await loadData()
    }
  }

  // Lead source functions
  const openSourceModal = (source?: LeadSource) => {
    if (source) {
      setEditingSource(source)
      setSourceForm({
        name: source.name,
        source_type: source.source_type,
        default_campaign_id: source.default_campaign_id || '',
        auto_assign_user_id: source.auto_assign_user_id || '',
        services: readServiceOptions(source.service_options).join('\n'),
      })
    } else {
      setEditingSource(null)
      setSourceForm({
        name: '',
        source_type: 'website',
        default_campaign_id: '',
        auto_assign_user_id: '',
        services: '',
      })
    }
    setError(null)
    setShowSourceModal(true)
  }

  const saveSource = async () => {
    if (!sourceForm.name.trim()) {
      setError('Name is required')
      return
    }

    setSaving(true)
    setError(null)

    const payload = {
      id: editingSource?.id,
      name: sourceForm.name.trim(),
      source_type: sourceForm.source_type,
      default_campaign_id: sourceForm.default_campaign_id || null,
      auto_assign_user_id: sourceForm.auto_assign_user_id || null,
      // Only sent when there is something to save or clear, so saving a source never touches a column that may not exist yet.
      ...(sourceForm.services.trim() || readServiceOptions(editingSource?.service_options).length ? { service_options: sourceForm.services } : {}),
    }

    const response = await fetch('/api/lead-sources', {
      method: editingSource ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    const result = await response.json()

    if (!response.ok) {
      setError(result.error || 'Failed to save lead source')
      setSaving(false)
      return
    }

    setShowSourceModal(false)
    await loadData()
    setSaving(false)
  }

  const deleteSource = async (source: LeadSource) => {
    if (!(await confirmDialog({ title: `Delete "${source.name}"? This cannot be undone.`, destructive: true }))) return

    const response = await fetch(`/api/lead-sources?id=${source.id}`, {
      method: 'DELETE',
    })

    if (response.ok) {
      await loadData()
    } else {
      const result = await response.json()
      toast.error(result.error || 'Failed to delete lead source')
    }
  }

  const toggleSourceActive = async (source: LeadSource) => {
    const response = await fetch('/api/lead-sources', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: source.id, is_active: !source.is_active }),
    })

    if (response.ok) {
      await loadData()
    } else {
      const j = await response.json().catch(() => ({}))
      toast.error(j.error || 'Could not save. Please try again.')
    }
  }

  const regenerateToken = async (source: LeadSource) => {
    if (!(await confirmDialog({ title: 'Regenerate webhook token? The old token will stop working immediately.' }))) return

    // The server makes the new token (admins / owners only); the browser never writes lead sources.
    const response = await fetch('/api/lead-sources', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: source.id, regenerate_token: true }),
    })
    if (!response.ok) {
      const j = await response.json().catch(() => ({}))
      toast.error(j.error || 'Could not make a new link. Please try again.')
      return
    }
    await loadData()
  }

  const copyWebhookUrl = (source: LeadSource) => {
    const url = `${clientLinkBase()}/api/webhooks/leads?token=${source.webhook_token}`
    navigator.clipboard.writeText(url)
    toast.success('Webhook URL copied to clipboard!')
  }

  const formatCurrency = (value: number | null) => {
    if (value === null || !Number.isFinite(value)) return '-'
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)
  }

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 max-sm:py-3 ${PHONE_FIELDS}`}>
        <div className="flex items-center justify-between mb-8 max-sm:mb-2">
          <div>
            <SettingsBackLink />
            <h1 className="look-h1 text-ui-title text-ink">Campaigns & Lead Sources</h1>
            <p className="mt-1 text-ink max-sm:hidden">Track marketing campaigns and configure inbound lead sources</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="border-b border-surface-line mb-6 max-sm:mb-3">
          <nav className="-mb-px flex space-x-8 max-sm:space-x-5 max-sm:overflow-x-auto max-sm:[&>*]:shrink-0">
            <button
              onClick={() => setActiveTab('website')}
              className={`min-h-tap py-4 max-sm:py-2 px-1 border-b-2 font-medium text-sm ${
                activeTab === 'website'
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-ink hover:text-gray-900 hover:border-gray-300'
              }`}
            >
              Connect your website
            </button>
            <button
              onClick={() => setActiveTab('campaigns')}
              className={`min-h-tap py-4 max-sm:py-2 px-1 border-b-2 font-medium text-sm ${
                activeTab === 'campaigns'
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-ink hover:text-gray-900 hover:border-gray-300'
              }`}
            >
              Campaigns{campaignsLoad === 'ok' ? ` (${campaigns.length})` : ''}
            </button>
            <button
              onClick={() => setActiveTab('sources')}
              className={`min-h-tap py-4 max-sm:py-2 px-1 border-b-2 font-medium text-sm ${
                activeTab === 'sources'
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-ink hover:text-gray-900 hover:border-gray-300'
              }`}
            >
              Lead Sources{sourcesLoad === 'ok' ? ` (${leadSources.length})` : ''}
            </button>
          </nav>
        </div>

        {activeTab === 'website' ? (
          <ConnectWebsite onChanged={() => void loadData()} />
        ) : loading ? (
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center text-ink">
            Loading...
          </div>
        ) : (activeTab === 'campaigns' ? campaignsLoad : sourcesLoad) === 'denied' ? (
          <p className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center text-ui-base text-ink">
            You do not have access to {activeTab === 'campaigns' ? 'campaigns' : 'lead sources'}.
          </p>
        ) : (activeTab === 'campaigns' ? campaignsLoad : sourcesLoad) === 'failed' ? (
          <LoadFailed what={activeTab === 'campaigns' ? 'campaigns' : 'lead sources'} onRetry={() => { setLoading(true); void loadData() }} />
        ) : activeTab === 'campaigns' ? (
          /* Campaigns Tab */
          <div>
            <div className="flex justify-end mb-4 max-sm:mb-3">
              <button
                onClick={() => openCampaignModal()}
                className="min-h-tap px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium flex items-center gap-2"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                </svg>
                New Campaign
              </button>
            </div>

            {campaigns.length === 0 ? (
              <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center">
                <p className="text-ink mb-4">No campaigns yet</p>
                <button
                  onClick={() => openCampaignModal()}
                  className="text-brand-700 hover:text-brand-800 font-medium"
                >
                  Create your first campaign →
                </button>
              </div>
            ) : (
              <div className="look-card rounded-card border border-surface-line bg-surface shadow-card overflow-hidden">
                <table className={`min-w-full divide-y divide-surface-line ${PHONE_CARDS}`}>
                  <thead className="border-b border-surface-line">
                    <tr>
                      <th className="px-6 py-3 text-left text-sm font-medium text-ink tracking-wider">Campaign</th>
                      <th className="px-6 py-3 text-left text-sm font-medium text-ink tracking-wider">Source</th>
                      <th className="px-6 py-3 text-left text-sm font-medium text-ink tracking-wider">Leads</th>
                      <th className="px-6 py-3 text-right text-sm font-medium text-ink tracking-wider">Budget</th>
                      <th className="px-6 py-3 text-right text-sm font-medium text-ink tracking-wider">Cost per lead</th>
                      <th className="px-6 py-3 text-left text-sm font-medium text-ink tracking-wider">Status</th>
                      <th className="px-6 py-3 text-right text-sm font-medium text-ink tracking-wider">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-surface-line">
                    {campaigns.map((campaign) => (
                      <tr key={campaign.id} className="hover:bg-gray-50">
                        <td className="px-6 py-4">
                          <div className="font-medium text-ink">{campaign.name}</div>
                          {campaign.description && (
                            <div className="text-sm text-ink truncate max-w-xs max-sm:max-w-none max-sm:whitespace-normal">{campaign.description}</div>
                          )}
                        </td>
                        <td data-label="Source" className="px-6 py-4">
                          <span className="inline-flex flex-wrap gap-2">
                            <span className="whitespace-nowrap px-2 py-1 bg-gray-100 text-ink text-sm rounded capitalize">
                              {campaign.source_type.replace('_', ' ')}
                            </span>
                            <span className={`whitespace-nowrap px-2 py-1 text-sm rounded capitalize ${
                              campaign.channel === 'inbound' ? 'bg-green-100 text-green-700' : 'bg-blue-100 text-blue-700'
                            }`}>
                              {campaign.channel}
                            </span>
                          </span>
                        </td>
                        <td data-label="Leads" className="px-6 py-4 text-sm text-ink">
                          {campaign.total_leads}
                        </td>
                        <td data-label="Budget" className="px-6 py-4 text-right text-sm tabular-nums text-ink">
                          <div>
                            {formatCurrency(campaign.budget)}
                            {campaign.spent && campaign.spent > 0 && (
                              <div className="text-sm text-ink">
                                Spent: {formatCurrency(campaign.spent)}
                              </div>
                            )}
                          </div>
                        </td>
                        <td data-label="Cost per lead" className="px-6 py-4 text-right text-sm tabular-nums text-ink">
                          {formatCurrency(campaign.cost_per_lead)}
                        </td>
                        <td data-label="Status" className="px-6 py-4">
                          <button
                            onClick={() => toggleCampaignActive(campaign)}
                            className={`min-h-tap min-w-tap px-3 py-1 text-sm rounded font-medium ${
                              campaign.is_active
                                ? 'bg-green-100 text-green-700'
                                : 'bg-gray-100 text-ink'
                            }`}
                          >
                            {campaign.is_active ? 'Active' : 'Inactive'}
                          </button>
                        </td>
                        <td className="px-6 py-4 text-right max-sm:!flex max-sm:!justify-end">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => openCampaignModal(campaign)}
                              className="min-h-tap min-w-tap text-brand-700 hover:text-brand-900 text-sm font-medium"
                            >
                              Edit
                            </button>
                            <MoreMenu icon={<span className="px-2 text-ui-sm font-semibold">More</span>} label={`More for ${campaign.name}`} items={[{ key: 'delete', label: 'Delete', onSelect: () => void deleteCampaign(campaign) }]} />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          /* Lead Sources Tab */
          <div>
            <div className="flex justify-between items-start mb-4 max-sm:flex-col-reverse max-sm:items-stretch max-sm:gap-3">
              <div className="p-4 max-sm:mr-0 max-sm:p-3 bg-blue-50 rounded-lg border border-blue-200 flex-1 mr-4">
                <p className="text-sm text-blue-800">
                  <strong>Lead Sources</strong> are webhook endpoints that receive leads from external systems.
                  Each source has a unique URL that you can configure in your website forms, Google Ads, Facebook Lead Ads, etc.
                </p>
              </div>
              <button
                onClick={() => openSourceModal()}
                className="min-h-tap px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium flex items-center gap-2 whitespace-nowrap max-sm:justify-center"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                </svg>
                New Lead Source
              </button>
            </div>

            {leadSources.length === 0 ? (
              <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center">
                <p className="text-ink mb-4">No lead sources configured yet</p>
                <button
                  onClick={() => openSourceModal()}
                  className="text-brand-700 hover:text-brand-800 font-medium"
                >
                  Create your first lead source →
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {leadSources.map((source) => (
                  <div key={source.id} className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6 max-sm:p-4 max-sm:break-words">
                    <div className="flex items-start justify-between max-sm:gap-2">
                      <div className="max-sm:min-w-0">
                        <div className="flex items-center gap-3 max-sm:flex-wrap max-sm:gap-2">
                          <h3 className="font-semibold text-ink">{source.name}</h3>
                          <span className="px-2 py-1 bg-gray-100 text-ink text-sm rounded capitalize">
                            {source.source_type.replace('_', ' ')}
                          </span>
                          <span className={`px-2 py-1 text-sm rounded font-medium ${
                            source.is_active
                              ? 'bg-green-100 text-green-700'
                              : 'bg-gray-100 text-ink'
                          }`}>
                            {source.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <div className="mt-2 text-sm text-ink">
                          {source.leads_count == null ? 'Could not count its leads' : `${source.leads_count} ${source.leads_count === 1 ? 'lead' : 'leads'} received`}
                          {source.last_lead_day && (
                            <span> • Last lead: {source.last_lead_day}</span>
                          )}
                        </div>
                      </div>
                      <div className="sm:hidden">
                        <MoreMenu icon={<span className="px-2 text-ui-sm font-semibold">More</span>} label={`More for ${source.name}`} items={[
                          { key: 'toggle', label: source.is_active ? 'Disable' : 'Enable', onSelect: () => void toggleSourceActive(source) },
                          { key: 'edit', label: 'Edit', onSelect: () => openSourceModal(source) },
                          { key: 'delete', label: 'Delete', onSelect: () => void deleteSource(source) },
                        ]} />
                      </div>
                      <div className="flex items-center gap-2 max-sm:hidden">
                        <button
                          onClick={() => toggleSourceActive(source)}
                          className="min-h-tap min-w-tap px-3 py-1.5 text-sm text-ink hover:bg-gray-100 rounded"
                        >
                          {source.is_active ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          onClick={() => openSourceModal(source)}
                          className="min-h-tap min-w-tap px-3 py-1.5 text-sm text-brand-700 hover:bg-brand-50 rounded"
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => deleteSource(source)}
                          className="min-h-tap min-w-tap px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 rounded"
                        >
                          Delete
                        </button>
                      </div>
                    </div>

                    {source.webhook_token ? (
                      <>
                      {/* Webhook URL */}
                      <div className="mt-4 p-3 bg-gray-50 rounded-lg">
                        <div className="flex items-center justify-between max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
                          <div className="max-sm:min-w-0">
                            <p className="text-sm font-medium text-ink uppercase mb-1">Webhook URL</p>
                            <code className="text-sm text-ink break-all">
                              {typeof window !== 'undefined' && `${clientLinkBase()}/api/webhooks/leads?token=${source.webhook_token}`}
                            </code>
                          </div>
                          <div className="flex items-center gap-2 ml-4 max-sm:ml-0 max-sm:[&>*]:flex-1">
                            <button
                              onClick={() => copyWebhookUrl(source)}
                              className="min-h-tap min-w-tap px-3 py-1.5 text-sm bg-white border rounded hover:bg-gray-50"
                            >
                              Copy
                            </button>
                            <button
                              onClick={() => regenerateToken(source)}
                              className="min-h-tap min-w-tap px-3 py-1.5 text-sm text-orange-600 bg-white border rounded hover:bg-orange-50"
                            >
                              Regenerate
                            </button>
                          </div>
                        </div>
                      </div>

                      <WebsiteFormBox source={{ ...source, webhook_token: source.webhook_token }} services={readServiceOptions(source.service_options)} onChanged={() => void loadData()} />
                      </>
                    ) : source.request_page ? (
                      <p className="mt-4 text-sm text-ink">
                        Your request page. Its link, QR code and services are under{' '}
                        <button onClick={() => setActiveTab('website')} className="min-h-tap font-semibold text-brand-700 underline">Connect your website</button>.
                      </p>
                    ) : (
                      <p className="mt-4 text-sm text-ink">Only admins and owners can see this source&apos;s webhook link and website form.</p>
                    )}

                    {/* Configuration summary */}
                    <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                      <div>
                        <p className="text-ink">Default Campaign</p>
                        <p className="font-medium">{source.campaigns?.name || 'None'}</p>
                      </div>
                      <div>
                        <p className="text-ink">Auto-Assign To</p>
                        <p className="font-medium">
                          {source.auto_assign_user?.full_name || 'Queue'}
                        </p>
                      </div>
                      {!source.request_page && (
                      <div>
                        <p className="text-ink">Webhook</p>
                        <p className="font-medium">{source.webhook_enabled ? 'Enabled' : 'Disabled'}</p>
                      </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Campaign Modal */}
        {showCampaignModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
              <div className="px-6 py-4 border-b flex items-center justify-between">
                <h2 className="text-xl font-semibold text-ink">
                  {editingCampaign ? 'Edit Campaign' : 'New Campaign'}
                </h2>
                <button
                  onClick={() => setShowCampaignModal(false)}
                  className="p-2 text-ink hover:text-gray-900 rounded-lg hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="p-6 space-y-4">
                {error && (
                  <div className="p-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>
                )}

                <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
                  <div className="col-span-2 max-sm:col-span-1">
                    <label className="block text-sm font-medium text-ink mb-1">Name *</label>
                    <input
                      type="text"
                      value={campaignForm.name}
                      onChange={(e) => setCampaignForm({ ...campaignForm, name: e.target.value })}
                      className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600"
                      placeholder="Spring 2024 Google Ads"
                    />
                  </div>

                  <div className="col-span-2 max-sm:col-span-1">
                    <label className="block text-sm font-medium text-ink mb-1">Description</label>
                    <textarea
                      value={campaignForm.description}
                      onChange={(e) => setCampaignForm({ ...campaignForm, description: e.target.value })}
                      className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600"
                      rows={2}
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-ink mb-1">Source Type</label>
                    <select
                      value={campaignForm.source_type}
                      onChange={(e) => setCampaignForm({ ...campaignForm, source_type: e.target.value })}
                      className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600 bg-white"
                    >
                      {sourceTypes.map((type) => (
                        <option key={type.value} value={type.value}>{type.label}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-ink mb-1">Channel</label>
                    <select
                      value={campaignForm.channel}
                      onChange={(e) => setCampaignForm({ ...campaignForm, channel: e.target.value })}
                      className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600 bg-white"
                    >
                      {channelTypes.map((type) => (
                        <option key={type.value} value={type.value}>{type.label}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-ink mb-1">Budget</label>
                    <input
                      type="number"
                      value={campaignForm.budget}
                      onChange={(e) => setCampaignForm({ ...campaignForm, budget: e.target.value })}
                      className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600"
                      placeholder="5000"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-ink mb-1">Start Date</label>
                    <input
                      type="date"
                      value={campaignForm.start_date}
                      onChange={(e) => setCampaignForm({ ...campaignForm, start_date: e.target.value })}
                      className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600"
                    />
                  </div>
                </div>

                {/* UTM Parameters */}
                <div className="border-t pt-4">
                  <h3 className="text-sm font-medium text-ink mb-3">UTM Parameters</h3>
                  <div className="grid grid-cols-3 gap-4 max-sm:grid-cols-1 max-sm:gap-2">
                    <div>
                      <label className="block text-sm text-ink mb-1">utm_source</label>
                      <input
                        type="text"
                        value={campaignForm.utm_source}
                        onChange={(e) => setCampaignForm({ ...campaignForm, utm_source: e.target.value })}
                        className="w-full px-3 py-2 border rounded-lg text-sm"
                        placeholder="google"
                      />
                    </div>
                    <div>
                      <label className="block text-sm text-ink mb-1">utm_medium</label>
                      <input
                        type="text"
                        value={campaignForm.utm_medium}
                        onChange={(e) => setCampaignForm({ ...campaignForm, utm_medium: e.target.value })}
                        className="w-full px-3 py-2 border rounded-lg text-sm"
                        placeholder="cpc"
                      />
                    </div>
                    <div>
                      <label className="block text-sm text-ink mb-1">utm_campaign</label>
                      <input
                        type="text"
                        value={campaignForm.utm_campaign}
                        onChange={(e) => setCampaignForm({ ...campaignForm, utm_campaign: e.target.value })}
                        className="w-full px-3 py-2 border rounded-lg text-sm"
                        placeholder="spring_sale"
                      />
                    </div>
                  </div>
                </div>

                {/* External IDs */}
                <div className="border-t pt-4">
                  <h3 className="text-sm font-medium text-ink mb-3">External Campaign IDs</h3>
                  <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
                    <div>
                      <label className="block text-sm text-ink mb-1">Google Ads Campaign ID</label>
                      <input
                        type="text"
                        value={campaignForm.google_campaign_id}
                        onChange={(e) => setCampaignForm({ ...campaignForm, google_campaign_id: e.target.value })}
                        className="w-full px-3 py-2 border rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm text-ink mb-1">Facebook Campaign ID</label>
                      <input
                        type="text"
                        value={campaignForm.facebook_campaign_id}
                        onChange={(e) => setCampaignForm({ ...campaignForm, facebook_campaign_id: e.target.value })}
                        className="w-full px-3 py-2 border rounded-lg text-sm"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-6 py-4 border-t bg-gray-50 flex justify-end gap-3">
                <button
                  onClick={() => setShowCampaignModal(false)}
                  className="px-4 py-2 text-ink hover:bg-gray-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  onClick={saveCampaign}
                  disabled={saving}
                  className="min-h-tap px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {saving ? 'Saving...' : editingCampaign ? 'Update' : 'Create'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Lead Source Modal */}
        {showSourceModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto">
              <div className="px-6 py-4 border-b flex items-center justify-between">
                <h2 className="text-xl font-semibold text-ink">
                  {editingSource ? 'Edit Lead Source' : 'New Lead Source'}
                </h2>
                <button
                  onClick={() => setShowSourceModal(false)}
                  className="p-2 text-ink hover:text-gray-900 rounded-lg hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="p-6 space-y-4">
                {error && (
                  <div className="p-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>
                )}

                <div>
                  <label className="block text-sm font-medium text-ink mb-1">Name *</label>
                  <input
                    type="text"
                    value={sourceForm.name}
                    onChange={(e) => setSourceForm({ ...sourceForm, name: e.target.value })}
                    className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600"
                    placeholder="Website Contact Form"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-ink mb-1">Source Type</label>
                  <select
                    value={sourceForm.source_type}
                    onChange={(e) => setSourceForm({ ...sourceForm, source_type: e.target.value })}
                    className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600 bg-white"
                  >
                    {sourceTypes.map((type) => (
                      <option key={type.value} value={type.value}>{type.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-ink mb-1">Default Campaign</label>
                  <select
                    value={sourceForm.default_campaign_id}
                    onChange={(e) => setSourceForm({ ...sourceForm, default_campaign_id: e.target.value })}
                    className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600 bg-white"
                  >
                    <option value="">No default campaign</option>
                    {campaigns.filter(c => c.is_active).map((campaign) => (
                      <option key={campaign.id} value={campaign.id}>{campaign.name}</option>
                    ))}
                  </select>
                </div>

                <div className="border-t pt-4">
                  <h3 className="text-sm font-medium text-ink mb-3">Lead Assignment</h3>
                  
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm text-ink mb-1">Auto-assign to User</label>
                      <select
                        value={sourceForm.auto_assign_user_id}
                        onChange={(e) => setSourceForm({ ...sourceForm, auto_assign_user_id: e.target.value })}
                        className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600 bg-white"
                      >
                        <option value="">Don't auto-assign</option>
                        {users.map((user) => (
                          <option key={user.id} value={user.id}>{user.full_name}</option>
                        ))}
                      </select>
                    </div>

                  </div>
                </div>

                <div className="border-t pt-4">
                  <label className="block text-sm font-medium text-ink mb-1" htmlFor="source-services">Services for the website form (one per line)</label>
                  <textarea
                    id="source-services"
                    rows={4}
                    value={sourceForm.services}
                    onChange={(e) => setSourceForm({ ...sourceForm, services: e.target.value })}
                    placeholder={'Weekly lawn care\nPressure washing'}
                    className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-brand-600 bg-white text-base"
                  />
                  <p className="mt-1 text-sm text-ink">These become the Service list on the form. Leave empty for a form without one.</p>
                </div>
              </div>

              <div className="px-6 py-4 border-t bg-gray-50 flex justify-end gap-3">
                <button
                  onClick={() => setShowSourceModal(false)}
                  className="px-4 py-2 text-ink hover:bg-gray-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  onClick={saveSource}
                  disabled={saving}
                  className="min-h-tap px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {saving ? 'Saving...' : editingSource ? 'Update' : 'Create'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
