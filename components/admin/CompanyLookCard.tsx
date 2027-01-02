'use client'

import { useState, type CSSProperties } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { MarginDial } from '@/components/ui/goal-ring'
import { CUSTOM_DEFAULTS, LOOK_CLASS, LOOK_PRESETS, LOOK_PRESET_LABELS, lookColors, lookStyle, plainLookStyle, themeVars, type CompanyLook, type LookPreset } from '@/lib/company-look'

const COLOR_FIELDS = [
  { key: 'primary', label: 'Main color (selected buttons)' },
  { key: 'accent', label: 'Accent (card edges, dials)' },
  { key: 'card', label: 'Card background' },
] as const

/**
 * Settings → Company & features → Look (owners only, the page's own gate): the company's colors on staff screens
 * (dashboard and quote builder). Plain = today's look. The preview uses the same mapping the app uses (lib/company-look.ts),
 * so what it shows is what everyone in the company gets. Saved by PATCH /api/admin/settings `type: 'look'`.
 */
export default function CompanyLookCard({ initial }: { initial: CompanyLook }) {
  const [saved, setSaved] = useState<CompanyLook>(initial)
  const [draft, setDraft] = useState<CompanyLook>(initial)
  const [saving, setSaving] = useState(false)
  const colors = { ...CUSTOM_DEFAULTS, ...Object.fromEntries(COLOR_FIELDS.map((f) => [f.key, draft[f.key]]).filter(([, v]) => v)) } as Record<'primary' | 'accent' | 'card', string>
  // Category colors with symbols: only a look that draws tints can have them.
  const softColors = draft.preset !== 'plain' && draft.softColors === true
  const shown: CompanyLook = { ...(draft.preset === 'custom' ? { preset: 'custom' as const, primary: colors.primary, accent: colors.accent, card: colors.card } : { preset: draft.preset }), ...(softColors ? { softColors: true } : {}) }
  const asked = lookColors(shown)
  const used = themeVars(shown)
  const adjusted = asked && used ? { card: used.card !== asked.card.toLowerCase(), chip: used.primary !== asked.primary.toLowerCase() } : null
  const savedShown: CompanyLook = { ...(saved.preset === 'custom' ? { preset: 'custom' as const, primary: saved.primary ?? CUSTOM_DEFAULTS.primary, accent: saved.accent ?? CUSTOM_DEFAULTS.accent, card: saved.card ?? CUSTOM_DEFAULTS.card } : { preset: saved.preset }), ...(saved.preset !== 'plain' && saved.softColors ? { softColors: true } : {}) }
  const dirty = JSON.stringify(shown) !== JSON.stringify(savedShown)
  const themed = shown.preset !== 'plain'

  async function save() {
    setSaving(true)
    // The switch is sent only when the person changed the box, so saving a look alone never writes it (picking Plain keeps it for later).
    const ticked = draft.softColors === true
    const look: CompanyLook = { ...shown }
    delete look.softColors
    const body = { type: 'look', ...look, ...(ticked !== (saved.softColors === true) ? { softColors: ticked } : {}) }
    const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    setSaving(false)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(data.error || 'Could not save')
    setSaved({ ...saved, ...shown, softColors: ticked })
    toast.success('Saved. Reload a page to see it.')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Look</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          <p data-testid="look-saved" className="text-ui-base font-semibold text-ink">Saved: {LOOK_PRESET_LABELS[saved.preset]}</p>
          <p className="text-ui-sm text-ink">Your company’s colors on the dashboard and the quote builder, for everyone in your company. Customers never see this; quotes keep their own accent color.</p>
          <div role="radiogroup" aria-label="Look" className="flex flex-wrap gap-2">
            {LOOK_PRESETS.map((p: LookPreset) => {
              const sv = p === 'plain' ? null : themeVars(p === 'custom' ? { preset: 'custom', primary: colors.primary, accent: colors.accent, card: colors.card } : { preset: p })
              return (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={draft.preset === p}
                  onClick={() => setDraft({ ...draft, preset: p })}
                  className={`flex w-[calc(50%-0.25rem)] flex-col sm:w-40 gap-2 rounded-ui border p-2 text-left text-ui-base font-semibold text-ink ${draft.preset === p ? 'border-ink bg-surface-subtle ring-2 ring-ink' : 'border-surface-line bg-surface'}`}
                >
                  <span aria-hidden="true" className="flex h-12 overflow-hidden rounded-ui border border-surface-line">
                    <span className="w-1/4" style={{ background: sv ? sv.panelGradient : '#374151' }} />
                    <span className="w-1/4" style={{ background: sv ? sv.goldGradient : '#6a6119' }} />
                    <span className="w-1/4" style={{ background: sv ? sv.headerGradient : '#f9fafb' }} /> {/* contrast-ok: an empty color swatch */}
                    <span className="w-1/4" style={{ background: sv ? sv.card : '#ffffff' }} /> {/* contrast-ok: an empty color swatch */}
                  </span>
                  {LOOK_PRESET_LABELS[p]}
                </button>
              )
            })}
          </div>

          {draft.preset === 'custom' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {COLOR_FIELDS.map((f) => (
                <label key={f.key} className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">
                  {f.label}
                  <span className="flex items-center gap-2">
                    <input type="color" aria-label={f.label} value={colors[f.key]} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value.toLowerCase() })} className="h-11 w-14 cursor-pointer rounded-ui border border-surface-line bg-surface" />
                    <span className="font-mono text-ui-base text-ink">{colors[f.key]}</span>
                  </span>
                </label>
              ))}
            </div>
          )}

          <div data-testid="look-preview" data-look={themed ? 'themed' : 'plain'} style={(themed ? lookStyle(shown) : plainLookStyle()) as CSSProperties} className={`keep-light rounded-ui border border-surface-line p-3 ${themed ? LOOK_CLASS.page : 'bg-gray-50'}`}>
            <p className="mb-2 text-ui-sm font-semibold text-ink">Preview</p>
            <div className={`mb-3 flex items-center justify-between rounded-ui px-3 py-2 ${themed ? LOOK_CLASS.stickyBar : 'border-b bg-white text-ink'}`}>
              <span className="flex items-center gap-2 text-ui-base font-medium">
                <span className={`flex h-8 w-8 items-center justify-center rounded-full text-ui-sm font-bold ${themed ? LOOK_CLASS.activeStep : 'bg-brand-700 text-white'}`}>2</span>
                Items
              </span>
              <span className="text-ui-lg font-bold">$1,250.00</span>
            </div>
            <Card className={`flex flex-wrap items-center gap-3 p-3 ${themed ? LOOK_CLASS.card : ''}`}>
              <div className="flex flex-col gap-2">
                <p className={`text-ui-base font-semibold ${themed ? LOOK_CLASS.heading : 'text-ink'}`}>Profit this month</p>
                <span className="flex gap-2">
                  <span className={`inline-flex min-h-tap items-center rounded-ui border px-3 text-ui-base font-semibold ${themed ? LOOK_CLASS.goldButton : 'border-brand-700 bg-brand-50 text-ink'}`}>✓ Selected</span>
                  <span className={`inline-flex min-h-tap items-center rounded-ui border px-3 text-ui-base font-semibold text-ink ${themed ? 'border-theme-accent bg-theme-card' : 'border-gray-300 bg-white'}`}>+ Not selected</span>
                </span>
              </div>
              <MarginDial share={0.42} caption="42%" label="Sample margin:" />
            </Card>
          </div>
          {adjusted?.card ? <p className="text-ui-sm text-ink">Your card color was lightened so text stays dark and easy to read.</p> : null}
          {adjusted?.chip ? <p className="text-ui-sm text-ink">Your main color was darkened so button text stays readable.</p> : null}

          {draft.preset !== 'plain' ? (
            <label className="flex min-h-tap cursor-pointer items-start gap-3 text-ui-base text-ink">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={softColors} onChange={(e) => setDraft({ ...draft, softColors: e.target.checked })} />
              <span><span className="font-semibold">Category colors with symbols</span><span className="block text-ui-sm">Each box takes the color and symbol of what it is about, and the job list on a phone gets a shorter layout.</span></span>
            </label>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button className="min-h-tap" loading={saving} disabled={!dirty} onClick={() => void save()}>Save look</Button>
            {!dirty ? <span data-testid="look-no-changes" className="text-ui-sm font-semibold text-ink">No changes: this look is already saved.</span> : null}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
