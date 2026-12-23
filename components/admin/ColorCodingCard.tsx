'use client'

import { useState } from 'react'

import { CATEGORY_HUES, HUE_CLASS, HUES, defaultCategoryHue, type CategoryKind, type ColorOverrides, type Hue } from '@/lib/color-code'

type Item = { slug: string; label: string }

/** Settings → Company & features → Colors: the color each trade and work category wears on every screen (admins and owners). */
export default function ColorCodingCard({ trades, categories, initial }: { trades: Item[]; categories: Item[]; initial: ColorOverrides }) {
  const [picked, setPicked] = useState<ColorOverrides>(initial)
  const [saving, setSaving] = useState('')
  const [error, setError] = useState('')

  async function save(kind: CategoryKind, slug: string, hue: Hue | '') {
    setSaving(`${kind}:${slug}`)
    setError('')
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'color_coding', kind, slug, hue: hue || null }),
      })
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || 'Could not save the color')
      setPicked((p) => {
        const next = { ...p[kind] }
        if (hue) next[slug] = hue
        else delete next[slug]
        return { ...p, [kind]: next }
      })
      // The new color reaches every screen on the next page load (the root layout sets it).
      window.location.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the color')
      setSaving('')
    }
  }

  const group = (title: string, kind: CategoryKind, list: Item[]) =>
    list.length === 0 ? null : (
      <div>
        <h3 className="text-base font-semibold text-ink">{title}</h3>
        <ul className="mt-2 divide-y divide-surface-line">
          {list.map((item) => {
            const standard = defaultCategoryHue(item.slug, list)
            const hue = picked[kind][item.slug] ?? standard
            return (
              <li key={item.slug} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className={`inline-flex items-center rounded-full border px-3 py-1 text-ui-sm font-semibold ${HUE_CLASS[hue].pill}`}>{item.label}</span>
                <select
                  aria-label={`Color for ${item.label}`}
                  value={picked[kind][item.slug] ?? ''}
                  disabled={saving !== ''}
                  onChange={(e) => void save(kind, item.slug, e.target.value as Hue | '')}
                  className="min-h-tap rounded-ui border border-surface-line bg-white px-3 text-base text-ink"
                >
                  <option value="">Standard ({HUES[standard].name})</option>
                  {CATEGORY_HUES.map((h) => (
                    <option key={h} value={h}>{HUES[h].name}</option>
                  ))}
                </select>
              </li>
            )
          })}
        </ul>
      </div>
    )

  return (
    <section id="colors" className="space-y-4 rounded-ui border border-surface-line bg-white p-4 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold text-ink">Colors</h2>
        <p className="text-ui-sm text-ink">The color each trade and type of work wears on the schedule, lists and charts.</p>
      </div>
      {error ? <p role="alert" className="text-ui-sm font-semibold text-danger">{error}</p> : null}
      {group('Trades', 'trade', trades)}
      {group('Types of work', 'category', categories)}
    </section>
  )
}
