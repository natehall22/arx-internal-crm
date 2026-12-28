'use client'

import { settingsTabHasSave } from '@/lib/settings-tabs'
import { canOpenSettingsHub } from '@/lib/settings-registry'
import CalendarConnectCard from '@/components/CalendarConnectCard'
import { useState, useEffect } from 'react'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { t as profileWord } from '@/lib/org-profile'
import { useRouter, useSearchParams } from 'next/navigation'
import { Monitor, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input, Select } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import PageLoading from '@/components/ui/page-loading'
import { PageShell } from '@/components/ui/page-shell'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import ConnectAiCard from '@/components/ai-connector/ConnectAiCard'
import ConnectedAiApps from '@/components/ai-connector/ConnectedAiApps'
import TwoStepPanel from '@/components/two-step/TwoStepPanel'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'

interface UserSettings {
  notifications_enabled: boolean
  email_notifications: boolean
  push_notifications: boolean
  notification_types: {
    inspection_outcome: boolean
    appointment_reminder: boolean
    commission_update: boolean
    team_updates: boolean
  }
  google_calendar_connected: boolean
  default_appointment_duration: number
  appointment_buffer_minutes: number
  working_hours_start: string
  working_hours_end: string
  working_days: number[]
  theme: string
}

interface UserProfile {
  role: string
  full_name: string
  isOwner?: boolean
}

type AiConnectorInfo = { address: string; companyName: string } | null

const defaultSettings: UserSettings = {
  notifications_enabled: true,
  email_notifications: true,
  push_notifications: true,
  notification_types: {
    inspection_outcome: true,
    appointment_reminder: true,
    commission_update: true,
    team_updates: true,
  },
  google_calendar_connected: false,
  default_appointment_duration: 60,
  appointment_buffer_minutes: 30,
  working_hours_start: '08:00',
  working_hours_end: '20:00',
  working_days: [1, 2, 3, 4, 5],
  theme: 'light',
}

/** What Save writes, to tell whether anything changed (the calendar link saves itself). */
const saved = ({ google_calendar_connected: _linked, ...rest }: UserSettings) => JSON.stringify(rest)

const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export default function SettingsPage() {
  const router = useRouter()
  const visitWord = profileWord(useOrgProfile(), 'inspection')
  // Pay updates only for a company with payroll.
  const payrollOn = useOrgFeatures().payroll
  const searchParams = useSearchParams()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState<UserSettings>(defaultSettings)
  const [onFile, setOnFile] = useState(() => saved(defaultSettings))
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null)
  const [aiConnector, setAiConnector] = useState<AiConnectorInfo>(null)
  const [activeTab, setActiveTab] = useState<'notifications' | 'calendar' | 'connect' | 'announcements' | 'display' | 'signin'>('notifications')
  const [calendarMessage, setCalendarMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  useEffect(() => {
    loadSettings()

    const tab = searchParams.get('tab')
    // Old links: the My Reports tab was two links to Reports, so it goes straight there.
    if (tab === 'reports') router.replace('/reports')
    if (
      tab === 'notifications' ||
      tab === 'calendar' ||
      tab === 'announcements' ||
      tab === 'display' ||
      tab === 'connect' ||
      tab === 'signin'
    ) {
      setActiveTab(tab)
    }

    // Check for OAuth callback messages
    const success = searchParams.get('success')
    const error = searchParams.get('error')
    
    if (success === 'calendar_connected') {
      setCalendarMessage({ type: 'success', text: 'Calendar connected successfully!' })
      setActiveTab('calendar')
      // Clear URL params
      router.replace('/settings')
    } else if (error) {
      const errorMessages: Record<string, string> = {
        oauth_denied: 'Calendar authorization was denied.',
        missing_params: 'Missing OAuth parameters. Please try again.',
        no_profile: 'User profile not found.',
        token_storage: 'Failed to store calendar tokens.',
        callback_failed: 'Calendar connection failed. Please try again.',
        calendar_switch_blocked: 'Your calendar is the install-scheduling account and has upcoming installs on it, so it cannot be switched yet. Move or unschedule upcoming installs first, or keep using your current calendar.',
      }
      setCalendarMessage({ type: 'error', text: errorMessages[error] || 'An error occurred.' })
      setActiveTab('calendar')
      router.replace('/settings')
    }
  }, [searchParams])

  const loadSettings = async () => {
    try {
      const response = await fetch('/api/settings')
      
      if (response.status === 401) {
        router.push('/login')
        return
      }
      
      if (!response.ok) {
        console.error('Failed to load settings')
        setLoading(false)
        return
      }
      
      const data = await response.json()
      
      if (data.profile) {
        setUserProfile(data.profile)
      }
      setAiConnector(data.aiConnector ?? null)

      if (data.userSettings) {
        const next: UserSettings = {
          notifications_enabled: data.userSettings.notifications_enabled,
          email_notifications: data.userSettings.email_notifications,
          push_notifications: data.userSettings.push_notifications,
          notification_types: data.userSettings.notification_types || defaultSettings.notification_types,
          google_calendar_connected: data.userSettings.google_calendar_connected,
          default_appointment_duration: data.userSettings.default_appointment_duration,
          appointment_buffer_minutes: data.userSettings.appointment_buffer_minutes,
          working_hours_start: data.userSettings.working_hours_start || '08:00',
          working_hours_end: data.userSettings.working_hours_end || '20:00',
          working_days: data.userSettings.working_days || [1, 2, 3, 4, 5],
          theme: data.userSettings.theme || 'light',
        }
        setSettings(next)
        setOnFile(saved(next))
      }

      if (data.googleToken) {
        setSettings(prev => ({ ...prev, google_calendar_connected: true }))
      }

      setLoading(false)
    } catch (error) {
      console.error('Error loading settings:', error)
      setLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab !== 'announcements' || !userProfile) return
    // An owner goes to the Announcements screen (or keeps the tab here); anyone else gets Notifications, never an empty page.
    if (!userProfile.isOwner) setActiveTab('notifications')
    else if (canOpenSettingsHub(userProfile.role)) router.replace('/admin/announcements')
  }, [activeTab, userProfile, router])

  const saveSettings = async () => {
    setSaving(true)
    
    try {
      const response = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      })

      if (!response.ok) {
        const data = await response.json()
        toast.error(data.error || 'Failed to save settings')
      } else {
        toast.success('Settings saved!')
        setOnFile(saved(settings))
      }
    } catch (error) {
      console.error('Failed to save settings:', error)
      toast.error('Failed to save settings')
    }
    
    setSaving(false)
  }

  const toggleWorkingDay = (day: number) => {
    setSettings(prev => ({
      ...prev,
      working_days: prev.working_days.includes(day)
        ? prev.working_days.filter(d => d !== day)
        : [...prev.working_days, day].sort()
    }))
  }

  if (loading) return <PageLoading />

  // Owners reach Announcements from the Settings menu; the tab is only for one whose role cannot open that menu.
  const announcementsHere = !!userProfile?.isOwner && !canOpenSettingsHub(userProfile.role)

  const settingsTabs = [
    { id: 'notifications', label: 'Notifications' },
    { id: 'calendar', label: 'Calendar' },
    ...(aiConnector ? [{ id: 'connect', label: 'AI apps' }] : []),
    ...(announcementsHere ? [{ id: 'announcements', label: 'Announcements' }] : []),
    { id: 'display', label: 'Display' },
    { id: 'signin', label: 'Sign-in' },
  ] as const

  return (
    <PageShell
      width="form"
      className="max-w-4xl"
      // Save stays at the bottom of a phone; only on tabs with fields this button saves.
      bottomBar={settingsTabHasSave(activeTab) && (saving || saved(settings) !== onFile) ? <Button size="lg" className="w-full sm:ml-auto sm:w-auto" onClick={saveSettings} disabled={saving}>{saving ? 'Saving...' : 'Save'}</Button> : undefined}
    >
      <PageHeader title="My settings" back={{ href: '/today', label: 'Today' }} className="pb-0" />
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)}>
        <TabsList className="mb-4 sm:flex-wrap">
          {settingsTabs.map((tab) => <TabsTrigger key={tab.id} value={tab.id} className="sm:px-3">{tab.label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value={activeTab}>

        {/* Notifications Tab: one plain list */}
        {activeTab === 'notifications' && (
          <Card className="px-4 py-1 sm:px-6">
            <h2 className="sr-only">Notifications</h2>
            <ul className="m-0 list-none divide-y divide-surface-line p-0">
              {[
                { key: 'all', label: 'Notifications', desc: 'Turn everything on or off', on: settings.notifications_enabled, set: (on: boolean) => setSettings(prev => ({ ...prev, notifications_enabled: on })) },
                ...(settings.notifications_enabled
                  ? [
                      { key: 'email', label: 'By email', desc: 'Sent to your email', on: settings.email_notifications, set: (on: boolean) => setSettings(prev => ({ ...prev, email_notifications: on })) },
                      { key: 'push', label: 'On this device', desc: 'Push notifications in the browser or app', on: settings.push_notifications, set: (on: boolean) => setSettings(prev => ({ ...prev, push_notifications: on })) },
                      ...([
                        { key: 'inspection_outcome', label: `${visitWord} outcomes`, desc: 'When your appointments are completed' },
                        { key: 'appointment_reminder', label: 'Appointment reminders', desc: 'Before scheduled appointments' },
                        { key: 'commission_update', label: 'Commission updates', desc: 'When commissions are calculated or paid' },
                        { key: 'team_updates', label: 'Team updates', desc: 'News from your team' },
                      ] as const).filter((type) => type.key !== 'commission_update' || payrollOn).map((type) => ({
                        ...type,
                        on: settings.notification_types[type.key],
                        set: (on: boolean) => setSettings(prev => ({ ...prev, notification_types: { ...prev.notification_types, [type.key]: on } })),
                      })),
                    ]
                  : []),
              ].map((row) => (
                <li key={row.key}>
                  <label className="flex min-h-tap cursor-pointer items-center justify-between gap-4 py-2">
                    <span>
                      <span className="block text-ui-base font-semibold text-ink">{row.label}</span>
                      <span className="block text-ui-sm text-ink">{row.desc}</span>
                    </span>
                    <Checkbox checked={row.on} onChange={(e) => row.set(e.target.checked)} />
                  </label>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {/* Calendar Tab */}
        {activeTab === 'calendar' && (
          <Card className="space-y-6 p-4 sm:p-6">
            <div>
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Calendar</h2>
              
              {/* Success/Error Message */}
              {calendarMessage && (
                <div className={`mb-4 p-4 rounded-lg ${
                  calendarMessage.type === 'success' 
                    ? 'bg-green-50 border border-green-200 text-green-800' 
                    : 'bg-red-50 border border-red-200 text-red-800'
                }`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {calendarMessage.type === 'success' ? (
                        <svg className="w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                      ) : (
                        <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      )}
                      <span>{calendarMessage.text}</span>
                    </div>
                    <button 
                      onClick={() => setCalendarMessage(null)}
                      className="text-gray-700 hover:text-gray-900"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
              )}
              
              <CalendarConnectCard onChange={(provider) => setSettings((prev) => (prev.google_calendar_connected === (provider === 'google') ? prev : { ...prev, google_calendar_connected: provider === 'google' }))} />

              <h3 className="font-medium text-gray-900 mb-3">Scheduling Preferences</h3>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Default Appointment Duration
                  </label>
                  <Select
                    value={settings.default_appointment_duration}
                    onChange={(e) => setSettings(prev => ({ ...prev, default_appointment_duration: parseInt(e.target.value) }))}
                  >
                    <option value={30}>30 minutes</option>
                    <option value={45}>45 minutes</option>
                    <option value={60}>1 hour</option>
                    <option value={90}>1.5 hours</option>
                    <option value={120}>2 hours</option>
                  </Select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Buffer Between Appointments
                  </label>
                  <Select
                    value={settings.appointment_buffer_minutes}
                    onChange={(e) => setSettings(prev => ({ ...prev, appointment_buffer_minutes: parseInt(e.target.value) }))}
                  >
                    <option value={0}>No buffer</option>
                    <option value={15}>15 minutes</option>
                    <option value={30}>30 minutes</option>
                    <option value={45}>45 minutes</option>
                    <option value={60}>1 hour</option>
                  </Select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Working Hours Start
                  </label>
                  <Input
                    type="time"
                    value={settings.working_hours_start}
                    onChange={(e) => setSettings(prev => ({ ...prev, working_hours_start: e.target.value }))}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Working Hours End
                  </label>
                  <Input
                    type="time"
                    value={settings.working_hours_end}
                    onChange={(e) => setSettings(prev => ({ ...prev, working_hours_end: e.target.value }))}
                  />
                </div>
              </div>

              <div className="mt-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Working Days
                </label>
                <div className="flex flex-wrap gap-2">
                  {dayNames.map((day, index) => (
                    <button
                      key={day}
                      onClick={() => toggleWorkingDay(index)}
                      aria-pressed={settings.working_days.includes(index)}
                      className={`w-12 h-12 rounded-lg font-medium text-sm ${
                        settings.working_days.includes(index)
                          ? 'border-l-4 border-accent bg-accent-soft text-ink font-bold'
                          : 'bg-inset text-ink hover:bg-surface-line'
                      }`}
                    >
                      {day}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* AI apps Tab (also reached by ?tab=connect and /settings/ai-apps; blank-page guard when the company has it off) */}
        {activeTab === 'connect' && (aiConnector ? (
          <div className="space-y-4">
            <ConnectAiCard {...aiConnector} />
            <ConnectedAiApps />
          </div>
        ) : (
          <Card className="p-4 sm:p-6">
            <p className="text-base text-ink">Your company has not turned on AI apps. Ask an owner to turn on the AI connector in Settings.</p>
          </Card>
        ))}

        {/* Two-step sign-in Tab (lib/mfa.ts; saves itself through /api/auth/mfa) */}
        {activeTab === 'signin' && <TwoStepPanel mode="settings" />}

        {activeTab === 'announcements' && announcementsHere && (
          <Card className="p-4 sm:p-6">
            <h2 className="text-lg font-semibold text-[#2c2c2a] mb-2">Announcements</h2>
            <p className="text-sm text-[#2c2c2a] mb-4">
              The &quot;What&apos;s new&quot; banner: write short copy for each role, set the dates, and see who has closed it.
            </p>
            <Button asChild className="w-full sm:w-auto"><a href="/admin/announcements">Open Announcements</a></Button>
          </Card>
        )}

        {activeTab === 'display' && (
          <Card className="space-y-6 p-4 sm:p-6">
            <div>
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Display Preferences</h2>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Theme
                </label>
                <div className="flex gap-3">
                  {[
                    { id: 'light', label: 'Light', icon: Sun },
                    { id: 'dark', label: 'Dark', icon: Moon },
                    { id: 'system', label: 'System', icon: Monitor },
                  ].map((theme) => (
                    <button
                      key={theme.id}
                      onClick={() => setSettings(prev => ({ ...prev, theme: theme.id }))}
                      className={`flex-1 p-4 rounded-lg border-2 text-center ${
                        settings.theme === theme.id
                          ? 'border-accent bg-accent-soft'
                          : 'border-surface-line hover:border-accent'
                      }`}
                    >
                      <theme.icon aria-hidden="true" className="mx-auto h-6 w-6 text-ink" />
                      <p className="font-medium text-gray-900 mt-2">{theme.label}</p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        )}

        </TabsContent>
      </Tabs>
    </PageShell>
  )
}
