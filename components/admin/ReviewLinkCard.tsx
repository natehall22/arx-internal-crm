'use client'

import { useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'

/**
 * Settings → Company & features → Google review link (lib/review-requests.ts). Without it no review request can be sent.
 * Owners only (the page and PATCH /api/admin/settings `review_link` both check).
 */
export default function ReviewLinkCard({ initialUrl }: { initialUrl: string }) {
  const [url, setUrl] = useState(initialUrl)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'review_link', url }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return toast.error(data.error || 'Could not save')
      setUrl(data.url)
      toast.success('Saved')
    } catch {
      toast.error('Could not save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Google review link</CardTitle>
      </CardHeader>
      <CardContent>
        <label htmlFor="google-review-url" className="block text-ui-sm text-ink">
          In your Google Business Profile, choose “Ask for reviews” and paste that link here. Review requests cannot be sent without it.
        </label>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          <input
            id="google-review-url"
            type="url"
            inputMode="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://g.page/r/..."
            className="min-h-tap w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-base text-ink"
          />
          <Button variant="primary" className="min-h-tap" loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
