'use client'

import { useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { formatDateTimeYear } from '@/lib/format'
import { LoadFailed } from '@/components/ui/empty-state'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import SettingsShell, { SettingsSection } from '@/components/admin/SettingsShell'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import Link from 'next/link'
import DashboardCardsEditor from '@/components/dashboard/DashboardCardsEditor'
import type { DashboardMode } from '@/lib/dashboard-cards'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { inspectionsSetLabel, roofingOr } from '@/lib/org-profile'

interface DashboardSettingsData {
  widgets: string[]
  goals: {
    doors_knocked: number
    inspections: number
    sales: number
  }
  layout?: string
}

interface SettingsRecord {
  updated_at?: string | null
  id: string
  org_id: string
  region_id: string | null
  team_id: string | null
  user_id: string | null
  settings: DashboardSettingsData
}

export default function DashboardSettingsPage() {
  const router = useRouter()
  const orgProfile = useOrgProfile()
  const rw = <T extends string>(roofing: T, other: T): T => roofingOr(orgProfile, roofing, other)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [profile, setProfile] = useState<any>(null)
  const [regions, setRegions] = useState<any[]>([])
  const [teams, setTeams] = useState<any[]>([])
  const [selectedScope, setSelectedScope] = useState<'org' | 'region' | 'team'>('org')
  const [selectedRegionId, setSelectedRegionId] = useState<string>('')
  const [selectedTeamId, setSelectedTeamId] = useState<string>('')
  const [settings, setSettings] = useState<DashboardSettingsData>({
    widgets: ['stats', 'progress', 'appointments', 'activity'],
    goals: { doors_knocked: 100, inspections: 20, sales: 5 },
  })
  const timeZone = useOrgTimeZone()
  const [existingSettings, setExistingSettings] = useState<SettingsRecord | null>(null)
  // 'cards' = this company's dashboard is the card list: the classic widgets / weekly goals below do not apply to it.
  const [dashboardMode, setDashboardMode] = useState<DashboardMode | null>(null)
  const classicOnly = dashboardMode !== 'cards'

  useEffect(() => {
    loadInitialData()
  }, [])

  useEffect(() => {
    if (profile?.org_id) {
      loadSettingsForScope()
    }
  }, [selectedScope, selectedRegionId, selectedTeamId, profile?.org_id])

  const loadInitialData = async () => {
    try {
      const response = await fetch('/api/admin/dashboard-settings')
      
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
        throw new Error(data.error || 'Failed to load data')
      }
      
      const data = await response.json()
      setProfile(data.profile)
      setRegions(data.regions || [])
      setTeams(data.teams || [])
      
      if (data.settings) {
        setExistingSettings(data.settings)
        setSettings(data.settings.settings)
      }
    } catch (err) {
      console.error('Error loading data:', err)
      setLoadFailed(true)
      setError(err instanceof Error ? err.message : 'Failed to load data')
    } finally {
      setLoading(false)
    }
  }

  const loadSettingsForScope = async () => {
    if (!profile?.org_id) return
    
    // Don't load if scope requires selection but none made
    if (selectedScope === 'region' && !selectedRegionId) return
    if (selectedScope === 'team' && !selectedTeamId) return

    try {
      const params = new URLSearchParams({ scope: selectedScope })
      if (selectedScope === 'region' && selectedRegionId) {
        params.set('region_id', selectedRegionId)
      }
      if (selectedScope === 'team' && selectedTeamId) {
        params.set('team_id', selectedTeamId)
      }

      const response = await fetch(`/api/admin/dashboard-settings?${params}`)
      
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to load settings')
      }
      
      const data = await response.json()
      
      if (data.settings) {
        setExistingSettings(data.settings)
        setSettings(data.settings.settings)
      } else {
        setExistingSettings(null)
        setSettings({
          widgets: ['stats', 'progress', 'appointments', 'activity'],
          goals: { doors_knocked: 100, inspections: 20, sales: 5 },
        })
      }
    } catch (err) {
      console.error('Error loading settings:', err)
    }
  }

  const handleSave = async () => {
    if (!profile?.org_id) return
    
    // Validate scope selection
    if (selectedScope === 'region' && !selectedRegionId) {
      setError('Please select a region')
      return
    }
    if (selectedScope === 'team' && !selectedTeamId) {
      setError('Please select a team')
      return
    }
    
    setSaving(true)
    setError(null)
    setSuccess(false)

    try {
      const response = await fetch('/api/admin/dashboard-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: selectedScope,
          region_id: selectedScope === 'region' ? selectedRegionId : null,
          team_id: selectedScope === 'team' ? selectedTeamId : null,
          settings,
          existing_id: existingSettings?.id || null,
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to save settings')
      }

      setSuccess(true)
      setExistingSettings(data.settings)
      
      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(false), 3000)
    } catch (err) {
      console.error('Error saving settings:', err)
      setError(err instanceof Error ? err.message : 'Failed to save settings')
    } finally {
      setSaving(false)
    }
  }

  const widgetOptions = [
    { id: 'stats', label: 'Quick Stats', description: rw('Doors knocked, inspections, sales, close rate', 'Activity, visits, sales, close rate') },
    { id: 'progress', label: 'Weekly Progress', description: 'Progress bars toward weekly goals' },
    { id: 'appointments', label: 'Upcoming Appointments', description: 'List of scheduled appointments' },
    { id: 'activity', label: 'Recent Activity', description: 'Activity feed from team members' },
    { id: 'leaderboard', label: 'Leaderboard', description: 'Top performers this week' },
    { id: 'pipeline', label: 'Pipeline Overview', description: 'Leads, opportunities, projects summary' },
  ]

  const toggleWidget = (widgetId: string) => {
    setSettings(prev => ({
      ...prev,
      widgets: prev.widgets.includes(widgetId)
        ? prev.widgets.filter(w => w !== widgetId)
        : [...prev.widgets, widgetId],
    }))
  }

  if (loading) {
    return (
      <SettingsShell title="Dashboard settings">
        <p className="text-ui-base text-ink">Loading...</p>
      </SettingsShell>
    )
  }

  return (
    <SettingsShell title="Dashboard settings" subtitle="What shows on the dashboard for the company, a region or a team.">
      {loadFailed ? <LoadFailed what="dashboard settings" onRetry={() => window.location.reload()} /> : <>
        {error && (
          <p className="rounded-ui border border-red-200 bg-red-50 p-4 text-ui-base text-red-800">{error}</p>
        )}

        {success && (
          <p className="rounded-ui border border-green-200 bg-green-50 p-4 text-ui-base text-green-800">Settings saved.</p>
        )}

        <DashboardCardsEditor onMode={setDashboardMode} />

        {classicOnly && (<>
        {/* Scope Selection */}
        <SettingsSection title="Who this is for" description="Team settings override region settings, which override company settings.">
          <Segmented
            label="Scope"
            className="self-start"
            value={selectedScope}
            items={[{ value: 'org', label: 'Company' }, { value: 'region', label: 'Region' }, { value: 'team', label: 'Team' }]}
            onChange={(v) => {
              setSelectedScope(v)
              if (v !== 'region') setSelectedRegionId('')
              if (v !== 'team') setSelectedTeamId('')
            }}
          />

          {selectedScope === 'region' && (
            <div>
              <Select
                aria-label="Region"
                value={selectedRegionId}
                onChange={(e) => setSelectedRegionId(e.target.value)}
                className="w-full sm:max-w-sm"
              >
                <option value="">Select a region...</option>
                {regions.map(region => (
                  <option key={region.id} value={region.id}>{region.name}</option>
                ))}
              </Select>
              {regions.length === 0 && (
                <p className="mt-2 text-ui-sm text-amber-900">
                  No regions found. <Link href="/admin/teams" className="underline">Create regions first</Link>.
                </p>
              )}
            </div>
          )}

          {selectedScope === 'team' && (
            <div>
              <Select
                aria-label="Team"
                value={selectedTeamId}
                onChange={(e) => setSelectedTeamId(e.target.value)}
                className="w-full sm:max-w-sm"
              >
                <option value="">Select a team...</option>
                {teams.map(team => (
                  <option key={team.id} value={team.id}>
                    {team.name} {team.regions?.name ? `(${team.regions.name})` : ''}
                  </option>
                ))}
              </Select>
              {teams.length === 0 && (
                <p className="mt-2 text-ui-sm text-amber-900">
                  No teams found. <Link href="/admin/teams" className="underline">Create teams first</Link>.
                </p>
              )}
            </div>
          )}
        </SettingsSection>

        {/* Widget Selection */}
        <SettingsSection title="Cards shown" description="Pick what shows on the dashboard.">
          <div className="divide-y divide-surface-line">
            {widgetOptions.map(widget => (
              <label
                key={widget.id}
                className="flex min-h-14 cursor-pointer items-center gap-4 py-2"
              >
                <input
                  type="checkbox"
                  checked={settings.widgets.includes(widget.id)}
                  onChange={() => toggleWidget(widget.id)}
                  className="w-5 h-5 text-brand-700 rounded focus:ring-brand-600"
                />
                <div>
                  <p className="font-semibold text-ink">{widget.label}</p>
                  <p className="text-ui-sm text-ink">{widget.description}</p>
                </div>
              </label>
            ))}
          </div>
        </SettingsSection>

        {/* Goals */}
        <SettingsSection title="Weekly goals" description="The weekly numbers the dashboard tracks progress against.">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-2 block text-ui-sm font-semibold text-ink">
                {rw('Doors Knocked', 'Properties Visited')}
              </label>
              <Input
                type="number"
                value={settings.goals.doors_knocked}
                onChange={(e) => setSettings(prev => ({
                  ...prev,
                  goals: { ...prev.goals, doors_knocked: parseInt(e.target.value) || 0 }
                }))}
              />
            </div>
            <div>
              <label className="mb-2 block text-ui-sm font-semibold text-ink">
                {inspectionsSetLabel(orgProfile)}
              </label>
              <Input
                type="number"
                value={settings.goals.inspections}
                onChange={(e) => setSettings(prev => ({
                  ...prev,
                  goals: { ...prev.goals, inspections: parseInt(e.target.value) || 0 }
                }))}
              />
            </div>
            <div>
              <label className="mb-2 block text-ui-sm font-semibold text-ink">
                Sales Closed
              </label>
              <Input
                type="number"
                value={settings.goals.sales}
                onChange={(e) => setSettings(prev => ({
                  ...prev,
                  goals: { ...prev.goals, sales: parseInt(e.target.value) || 0 }
                }))}
              />
            </div>
          </div>
        </SettingsSection>

        {/* Save Button */}
        <div className="flex flex-wrap justify-end gap-4">
          {existingSettings?.updated_at && (
            <span className="self-center text-ui-sm text-ink">
              Last updated: {formatDateTimeYear(existingSettings.updated_at, timeZone)}
            </span>
          )}
          <Button
            onClick={handleSave}
            disabled={(selectedScope === 'region' && !selectedRegionId) || (selectedScope === 'team' && !selectedTeamId)}
            loading={saving}
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </Button>
        </div>
        </>)}
    </>}
    </SettingsShell>
  )
}
