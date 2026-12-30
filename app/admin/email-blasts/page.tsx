'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { useEffect, useMemo, useState } from 'react'
import SettingsShell, { SettingsSection } from '@/components/admin/SettingsShell'
import { Badge } from '@/components/ui/badge'
import { BottomBar } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Select } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import type { EmailBlastConfig, EmailBlastType, MorningUpdateFocus } from '@/lib/admin-email-blasts'

type RoleOption = {
  role: string
  label: string
}

type Definition = {
  id: EmailBlastType
  title: string
  description: string
}

type AdminUser = {
  id: string
  full_name: string | null
  email: string | null
  role: string | null
  active: boolean
}

type EmailBlastSettings = Record<EmailBlastType, EmailBlastConfig>

export default function EmailBlastsPage() {
  const [definitions, setDefinitions] = useState<Definition[]>([])
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([])
  const [users, setUsers] = useState<AdminUser[]>([])
  const [settings, setSettings] = useState<EmailBlastSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [sendingTest, setSendingTest] = useState(false)
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  /** The settings as last read or saved: the Save bar shows only when the screen differs from them. */
  const [savedCopy, setSavedCopy] = useState('')

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      const response = await fetch('/api/admin/email-blasts')
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to load email blasts')
      }

      setDefinitions(data.definitions || [])
      setRoleOptions(data.roleOptions || [])
      setUsers(data.users || [])
      setSettings(data.settings || null)
      setSavedCopy(JSON.stringify(data.settings || null))
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message || 'Failed to load email blasts' })
    } finally {
      setLoading(false)
    }
  }

  const updateConfig = (blastType: EmailBlastType, updater: (current: EmailBlastConfig) => EmailBlastConfig) => {
    setSettings((current) => {
      if (!current) return current
      return {
        ...current,
        [blastType]: updater(current[blastType]),
      }
    })
  }

  const toggleRole = (blastType: EmailBlastType, role: string) => {
    updateConfig(blastType, (current) => {
      const exists = current.role_targets.includes(role)
      return {
        ...current,
        role_targets: exists
          ? current.role_targets.filter((item) => item !== role)
          : [...current.role_targets, role],
      }
    })
  }

  const toggleUser = (blastType: EmailBlastType, userId: string) => {
    updateConfig(blastType, (current) => {
      const exists = current.user_targets.includes(userId)
      return {
        ...current,
        user_targets: exists
          ? current.user_targets.filter((item) => item !== userId)
          : [...current.user_targets, userId],
      }
    })
  }

  const setFocus = (userId: string, focus: MorningUpdateFocus) => {
    updateConfig('morning_update', (current) => {
      const next = { ...(current.user_focus || {}) }
      if (focus === 'crews') next[userId] = 'crews'
      else delete next[userId]
      return { ...current, user_focus: next }
    })
  }

  const saveSettings = async () => {
    if (!settings) return
    setSaving(true)
    setMessage(null)

    try {
      const response = await fetch('/api/admin/email-blasts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings }),
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to save email blasts')
      }

      setSettings(data.settings || settings)
      setSavedCopy(JSON.stringify(data.settings || settings))
      toast.success('Email blast settings saved')
    } catch (error: any) {
      toast.error(error.message || 'Failed to save email blasts')
    } finally {
      setSaving(false)
    }
  }

  const sendMorningUpdateTest = async (focus?: MorningUpdateFocus) => {
    setSendingTest(true)
    setMessage(null)

    try {
      const response = await fetch('/api/admin/email-blasts/morning-update/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(focus ? { focus } : {}),
      })
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to send test email')
      }

      setMessage({
        type: 'success',
        text: `Test morning update${focus === 'crews' ? ' (crews version)' : ''} sent to ${data.to || 'your email'}`,
      })
    } catch (error: unknown) {
      const text = error instanceof Error ? error.message : 'Failed to send test email'
      setMessage({ type: 'error', text })
    } finally {
      setSendingTest(false)
    }
  }

  const recipientCounts = useMemo(() => {
    if (!settings) return {} as Record<EmailBlastType, number>

    return definitions.reduce((acc, definition) => {
      const config = settings[definition.id]
      const count = users.filter((user) => {
        if (!user.email) return false
        return config.user_targets.includes(user.id) || config.role_targets.includes(String(user.role || ''))
      }).length
      acc[definition.id] = count
      return acc
    }, {} as Record<EmailBlastType, number>)
  }, [definitions, settings, users])

  const changed = settings !== null && JSON.stringify(settings) !== savedCopy
  const row = 'flex min-h-tap cursor-pointer items-center gap-3 text-ui-sm text-ink'

  return (
    <SettingsShell title="Email Blasts" subtitle="Who gets the sale, payment, owner morning and setter field time emails. Calendar emails are not changed here.">
      {message && (
        <Card role="status" className="flex items-center gap-3 p-4 text-ui-sm">
          <Badge tone={message.type === 'success' ? 'success' : 'danger'}>{message.type === 'success' ? 'Sent' : 'Problem'}</Badge>
          <span>{message.text}</span>
        </Card>
      )}

      {loading ? (
        <p className="text-ui-base text-ink">Loading email blast settings...</p>
      ) : !settings ? (
        <LoadFailed what="email settings" onRetry={() => { setMessage(null); setLoading(true); void loadData() }} />
      ) : (
        definitions.map((definition) => {
          const config = settings[definition.id]
          const selectedUsers = users.filter((user) => config.user_targets.includes(user.id))
          const roleOptionsForBlast =
            definition.id === 'morning_update'
              ? roleOptions.filter((option) => option.role === 'owner' || option.role === 'admin')
              : roleOptions
          const userOptionsForBlast =
            definition.id === 'morning_update'
              ? users.filter((user) => user.role === 'owner' || user.role === 'admin')
              : users

          return (
            <SettingsSection
              key={definition.id}
              title={<span className="flex flex-wrap items-center gap-2">{definition.title}<Badge tone={config.enabled ? 'success' : 'neutral'}>{config.enabled ? 'Enabled' : 'Disabled'}</Badge></span>}
              description={<>{definition.description} <span className="block font-semibold">Current recipients: {recipientCounts[definition.id] || 0}</span></>}
            >
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <label className={`${row} font-semibold`}>
                  <Checkbox
                    checked={config.enabled}
                    onChange={(e) => updateConfig(definition.id, (current) => ({ ...current, enabled: e.target.checked }))}
                  />
                  Enable this blast
                </label>
                {definition.id === 'morning_update' && (
                  <>
                    <Button variant="secondary" onClick={() => sendMorningUpdateTest()} disabled={loading || sendingTest}>
                      {sendingTest ? 'Sending test…' : 'Send test to my email'}
                    </Button>
                    <Button variant="secondary" onClick={() => sendMorningUpdateTest('crews')} disabled={loading || sendingTest}>
                      Test the crews-only version
                    </Button>
                  </>
                )}
              </div>

              <div>
                <h3 className="text-ui-base font-semibold text-ink">Levels</h3>
                <p className="text-ui-sm text-ink">Everyone with a checkmarked role always gets this email.</p>
                <div className="mt-2 grid grid-cols-1 gap-x-4 sm:grid-cols-3 lg:grid-cols-4">
                  {roleOptionsForBlast.map((option) => (
                    <label key={`${definition.id}-${option.role}`} className={row}>
                      <Checkbox checked={config.role_targets.includes(option.role)} onChange={() => toggleRole(definition.id, option.role)} />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <details>
                <summary className="flex min-h-tap cursor-pointer items-center text-ui-base font-semibold text-ink">
                  Specific people ({selectedUsers.length} added)
                </summary>
                {selectedUsers.length > 0 && <p className="text-ui-sm text-ink">Added directly: {selectedUsers.map((user) => user.full_name || user.email).join(', ')}</p>}
                <ul className="mt-2 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                  {userOptionsForBlast.map((user) => {
                    const receives = config.user_targets.includes(user.id) || config.role_targets.includes(String(user.role || ''))
                    return (
                      <li key={`${definition.id}-${user.id}`} className="border-b border-surface-line py-2">
                        <label className={row}>
                          <Checkbox checked={config.user_targets.includes(user.id)} onChange={() => toggleUser(definition.id, user.id)} />
                          <span className="min-w-0 flex-1 break-words">
                            <span className="block font-semibold">{user.full_name || user.email}</span>
                            <span className="block">
                              {user.email} {user.role ? `• ${roleOptions.find((option) => option.role === user.role)?.label || user.role}` : ''}
                            </span>
                          </span>
                        </label>
                        {definition.id === 'morning_update' && receives && (
                          <Select
                            aria-label={`What ${user.full_name || user.email} gets`}
                            value={config.user_focus?.[user.id] === 'crews' ? 'crews' : 'all'}
                            onChange={(e) => setFocus(user.id, e.target.value as MorningUpdateFocus)}
                            className="mt-2"
                          >
                            <option value="all">Gets everything</option>
                            <option value="crews">Crews only</option>
                          </Select>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </details>
            </SettingsSection>
          )
        })
      )}

      {changed && (
        <>
          {/* Room under the fixed bar, so it never covers the last section. */}
          <div aria-hidden="true" className="h-16" />
          <BottomBar nav inlineAt="never" className="justify-end">
            <span className="mr-auto text-ui-sm font-semibold text-ink">Not saved yet</span>
            <Button onClick={saveSettings} disabled={saving}>{saving ? 'Saving...' : 'Save changes'}</Button>
          </BottomBar>
        </>
      )}
    </SettingsShell>
  )
}
