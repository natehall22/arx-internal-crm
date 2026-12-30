'use client'

import { useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import WhereBillsDialog, { readWhereBills, type WhereBills } from '@/components/admin/WhereBillsDialog'
import { planWarnings } from '@/lib/plan-presets'
import { coerceOrgFeatures, featurePlatformOnly, featureRequires, ORG_FEATURE_DEFS, ORG_FEATURE_KEYS, PLAN_UNREAD_MESSAGE, type OrgFeature, type OrgFeatures } from '@/lib/org-features'

/** Parts people may be in the middle of: turning one off asks first, with what to settle (lib/plan-presets.ts). */
const ASK_FIRST: readonly OrgFeature[] = ['payroll', 'jobCosts', 'fullReports']

/**
 * Settings → Features card (owners only — the Settings page renders it for super admins, and the save is refused for
 * anyone else): turn whole parts of the app on or off for this company. Saved per feature through
 * PATCH /api/admin/settings `type: 'features'` (lib/org-features.ts). Nothing is deleted when a feature is off.
 */
export default function OrgFeaturesCard({ initial, entitled }: { initial: OrgFeatures; /** null = the plan could not be read. */ entitled?: OrgFeatures | null }) {
  const [features, setFeatures] = useState<OrgFeatures>(initial)
  const [saving, setSaving] = useState<OrgFeature | null>(null)
  const [whereBills, setWhereBills] = useState<WhereBills | null>(null)

  async function toggle(key: OrgFeature, asked = false) {
    const next = !features[key]
    // Bills typed in two places would be in the books twice: a company on QuickBooks says which one, once.
    if (key === 'tradeBills' && next && !asked) {
      setSaving(key)
      const ask = await readWhereBills()
      setSaving(null)
      if (ask === 'failed') return toast.error('Could not check QuickBooks. Try again.')
      if (ask !== 'no') return setWhereBills(ask)
    }
    if (!next && ASK_FIRST.includes(key)) {
      const ok = await confirmDialog({ title: `Turn off ${ORG_FEATURE_DEFS[key].label}?`, description: [...planWarnings([key]), 'Nothing is deleted.'].join('\n'), confirmLabel: 'Turn off' })
      if (!ok) return
    }
    setSaving(key)
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'features', features: { [key]: next } }),
    }).catch(() => null)
    setSaving(null)
    const data = res ? await res.json().catch(() => ({})) : {}
    if (!res || !res.ok) return toast.error((data as { error?: string }).error || 'Could not save')
    setFeatures((f) => ({ ...f, [key]: next }))
    // A switch other switches depend on (Door knocking → its map layers): their real state follows it, so ask the server
    // for the settled map instead of guessing what was saved for them.
    if (ORG_FEATURE_KEYS.some((k) => featureRequires(k) === key)) {
      const fresh = await fetch('/api/me/effective-permissions', { cache: 'no-store', credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      const map = (fresh as { flags?: { features?: unknown } } | null)?.flags?.features
      if (map && typeof map === 'object') setFeatures(coerceOrgFeatures(map))
    }
    toast.success(`${ORG_FEATURE_DEFS[key].label} turned ${next ? 'on' : 'off'}`)
  }

  // No switches from a guess: with the plan unread every row would wrongly say off or "not in your plan".
  if (entitled === null) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Features</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-ui-base text-ink">{PLAN_UNREAD_MESSAGE}</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Features</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="mb-3 text-ui-base text-ink">
          Turn off what your company doesn’t use. It disappears for everyone; nothing is deleted, and turning it back on brings it all back.
        </p>
        <ul className="divide-y divide-surface-line">
          {ORG_FEATURE_KEYS.map((key) => {
            // Turned on or off by the platform owner only (Support → Plans): the company never gets a switch for it.
            if (featurePlatformOnly(key)) return null
            const on = features[key]
            // A dependent switch (a Canvass map layer) sits under the one it needs, indented, and is locked while that one is off.
            const needs = featureRequires(key)
            const needsOff = needs !== null && !features[needs]
            const nest = needs ? 'ml-4 border-l-2 border-surface-line pl-4' : ''
            // Not in the company's plan (set by the platform owner): no switch, whatever is stored. The server refuses it too.
            if (entitled && !entitled[key]) {
              return (
                <li key={key} className={`flex flex-wrap items-center justify-between gap-3 py-3 ${nest}`}>
                  <div className="min-w-0 flex-1">
                    <p className="text-ui-base font-semibold text-ink">{ORG_FEATURE_DEFS[key].label}</p>
                    <p className="text-ui-sm text-ink">{ORG_FEATURE_DEFS[key].description}</p>
                    <p className="mt-1 text-ui-sm font-semibold text-ink">Not in your plan — contact us to add it</p>
                  </div>
                </li>
              )
            }
            return (
              <li key={key} className={`flex flex-wrap items-center justify-between gap-3 py-3 ${nest}`}>
                <div className="min-w-0 flex-1">
                  <p className="text-ui-base font-semibold text-ink">
                    {ORG_FEATURE_DEFS[key].label} <span className={on ? 'text-brand-700' : 'text-danger'}>· {on ? 'On' : 'Off'}</span>
                  </p>
                  <p className="text-ui-sm text-ink">{ORG_FEATURE_DEFS[key].description}</p>
                  {needs && needsOff ? <p className="mt-1 text-ui-sm font-semibold text-ink">{entitled && !entitled[needs] ? `Needs ${ORG_FEATURE_DEFS[needs].label} (not in your plan)` : `Turn on ${ORG_FEATURE_DEFS[needs].label} first`}</p> : null}
                </div>
                <Button
                  variant={on ? 'secondary' : 'primary'}
                  className="min-h-tap min-w-[7rem]"
                  loading={saving === key}
                  disabled={needsOff || (saving !== null && saving !== key)}
                  aria-pressed={on}
                  aria-label={`${on ? 'Turn off' : 'Turn on'} ${ORG_FEATURE_DEFS[key].label}`}
                  onClick={() => void toggle(key)}
                >
                  {on ? 'Turn off' : 'Turn on'}
                </Button>
              </li>
            )
          })}
        </ul>
      </CardContent>
      {whereBills ? (
        <WhereBillsDialog ask={whereBills} onClose={() => setWhereBills(null)}
          onHere={async () => { await toggle('tradeBills', true); setWhereBills(null) }}
          onQuickBooks={() => { setWhereBills(null); toast.success('Supplier bills stays off here. Keep entering bills in QuickBooks.') }} />
      ) : null}
    </Card>
  )
}
