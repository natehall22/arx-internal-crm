'use client'

import { useState, type CSSProperties } from 'react'

import { CUSTOMER_LINK, CUSTOMER_PRIMARY } from '@/components/customer/ui'
import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { CUSTOMER_INK, customerButton, customerPageVars } from '@/lib/company-look'

/**
 * Settings → Company & features → Customer button color (owners and admins): the one color on the pages customers see.
 * The preview draws the same button those pages draw. Saved by PATCH /api/admin/settings `type: 'customer_button'`.
 */
export default function CustomerButtonCard({ initial }: { initial: string }) {
  const [saved, setSaved] = useState(initial)
  const [color, setColor] = useState(initial)
  const [saving, setSaving] = useState(false)
  const unreadable = !!color && customerButton(color).fill !== color

  async function save() {
    setSaving(true)
    const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'customer_button', color }) })
    setSaving(false)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(data.error || 'Could not save')
    setSaved(color)
    toast.success('Saved.')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Customer button color</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          <p className="text-ui-base text-ink">Used on the quote, signing, account and pay pages your customers see. With no color picked, buttons are black.</p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-ui-base font-semibold text-ink">
              Color
              <input type="color" value={color || CUSTOMER_INK} onChange={(e) => setColor(e.target.value.toLowerCase())} className="h-11 w-14 cursor-pointer rounded-ui border border-surface-line bg-surface" />
            </label>
            <Button type="button" variant="secondary" onClick={() => setColor('')} disabled={!color}>Use black</Button>
          </div>
          <div data-testid="customer-color-preview" style={customerPageVars(color) as CSSProperties} className="keep-light look-plain rounded-ui border border-surface-line bg-white p-3">
            <p className="mb-2 text-ui-sm font-semibold text-ink">Preview</p>
            <span className={`${CUSTOMER_PRIMARY} inline-flex items-center`}>Approve</span>
            <span className={`${CUSTOMER_LINK} ml-4`}>Read the terms</span>
          </div>
          {unreadable ? <p role="status" className="text-ui-base text-ink">Words would be hard to read on that color, so customers will see black buttons.</p> : null}
          <div>
            <Button type="button" onClick={() => void save()} loading={saving} disabled={color === saved}>Save color</Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
