'use client'

import { useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'

/**
 * Settings → Company & features → Look (owners only, the page's own gate): the warm cream / gold look on the dashboard
 * and the quote builder, or the plain look. Saved by PATCH /api/admin/settings `warm_tone` (lib/warm-tone.ts). Colors only.
 */
export default function WarmToneCard({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial)
  const [saving, setSaving] = useState(false)

  async function save(enabled: boolean) {
    setSaving(true)
    const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'warm_tone', enabled }) })
    setSaving(false)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(data.error || 'Could not save')
    setOn(enabled)
    toast.success('Saved')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Look</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-ui-lg font-semibold text-ink">{on ? 'Warm (cream and gold)' : 'Plain (white and gray)'}</p>
            <p className="text-ui-sm text-ink">Cream pages and gold-edged cards on the dashboard and the quote builder. Only the colors change, for everyone in your company.</p>
          </div>
          <Button variant={on ? 'secondary' : 'primary'} className="min-h-tap" loading={saving} aria-pressed={on} onClick={() => void save(!on)}>
            {on ? 'Use the plain look' : 'Use the warm look'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
