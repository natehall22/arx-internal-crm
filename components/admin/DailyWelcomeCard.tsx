'use client'

import { useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'

/**
 * Settings → Company & features → Daily welcome: the company switch for the once-a-day greeting card (lib/daily-welcome.ts).
 * Owners only (the page and PATCH /api/admin/settings `daily_welcome` both check).
 */
export default function DailyWelcomeSettingsCard({ initialEnabled }: { initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled)
  const [saving, setSaving] = useState(false)

  async function toggle() {
    setSaving(true)
    const next = !enabled
    const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'daily_welcome', enabled: next }) })
    setSaving(false)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(data.error || 'Could not save')
    setEnabled(next)
    toast.success('Saved')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Daily welcome</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-ui-lg font-semibold text-ink">{enabled ? 'On for everyone' : 'Off'}</p>
            <p className="text-ui-sm text-ink">The first time each person opens the app in a day, a card says good morning with their name, the date and a short quote. Once a day per person, on any device.</p>
          </div>
          <Button variant={enabled ? 'secondary' : 'primary'} className="min-h-tap" loading={saving} aria-pressed={enabled} onClick={() => void toggle()}>
            {enabled ? 'Turn off' : 'Turn on'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
