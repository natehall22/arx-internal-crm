'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import type { IndustryProfileId } from '@/lib/industry-profiles'
import { ORG_FEATURE_DEFS, type OrgFeature, type OrgFeatures } from '@/lib/org-features'
import { currentPlan, DOOR_TO_DOOR_LABEL, keptOff, partsOn, PLAN_LABELS, planChanges, planLabel, planWarnings, type PlanChoice, type PlanId } from '@/lib/plan-presets'

const PLAN_IDS: PlanId[] = ['essentials', 'growth']

/**
 * Support → Plans: put a company on a plan. Picking one only shows what it would change; nothing is saved until "Save this plan".
 * The single switches below stay for anything out of the ordinary. Mount it with `key={orgId}`.
 */
export default function PlanPicker({ orgId, companyName, profileId, entitlements, switches, unrestricted, onSaved }: {
  orgId: string
  companyName: string
  profileId: IndustryProfileId
  entitlements: OrgFeatures
  /** The company's own saved switches: what is really on, and what this plan would otherwise bring on. */
  switches: Record<string, unknown>
  /** No plan saved yet: every module allowed. */
  unrestricted: boolean
  onSaved: (entitlements: OrgFeatures, switches: Record<string, unknown>) => void
}) {
  const now = unrestricted ? null : currentPlan(entitlements, profileId)
  const [plan, setPlan] = useState<PlanId | null>(now?.plan ?? null)
  const [doorToDoor, setDoorToDoor] = useState(now?.doorToDoor ?? entitlements.canvassing)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const choice: PlanChoice | null = plan ? { plan, doorToDoor } : null
  const changes = choice ? planChanges(entitlements, choice, profileId) : null
  const nothing = !!changes && changes.add.length === 0 && changes.remove.length === 0
  const warnings = changes ? planWarnings(changes.remove, partsOn({ profile: profileId, features: switches }, entitlements)) : []
  const off = choice ? keptOff({ profile: profileId, features: switches }, entitlements, choice) : []

  async function save() {
    if (!choice || !changes) return
    setSaving(true)
    setError(null)
    setSaved(null)
    try {
      const res = await fetch('/api/support/plans', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgId, ...choice, preview: { ...changes, keptOff: off } }) })
      const j = (await res.json().catch(() => ({}))) as { entitlements?: OrgFeatures; switches?: Record<string, unknown>; error?: string }
      if (j.entitlements) onSaved(j.entitlements, j.switches ?? switches)
      if (!res.ok || !j.entitlements) throw new Error(j.error || 'Could not save')
      setSaved(`${companyName} is on ${planLabel(choice)}.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  const list = (title: string, keys: OrgFeature[]) =>
    keys.length > 0 ? (
      <div>
        <p className="text-ui-base font-semibold text-ink">{title}</p>
        <ul className="list-disc pl-5 text-ui-base text-ink">{keys.map((k) => <li key={k}>{ORG_FEATURE_DEFS[k].label}</li>)}</ul>
      </div>
    ) : null

  return (
    <div className="mb-4 rounded-ui border border-gray-300 p-3" data-testid="plan-picker">
      <p className="text-ui-base font-semibold text-ink">
        Plan: {unrestricted ? 'none set (everything allowed)' : now ? planLabel(now) : 'custom (switches set one by one)'}
      </p>
      <div role="group" aria-label="Plan" className="mt-2 flex flex-wrap gap-2">
        {PLAN_IDS.map((id) => (
          <Button key={id} variant={plan === id ? 'primary' : 'secondary'} className="min-h-tap" aria-pressed={plan === id} disabled={saving} onClick={() => { setPlan(id); setSaved(null) }}>
            {PLAN_LABELS[id]}
          </Button>
        ))}
      </div>
      <label className="mt-2 flex min-h-[44px] items-center gap-3 text-ui-base text-ink">
        <input type="checkbox" className="h-5 w-5" checked={doorToDoor} disabled={saving} onChange={(e) => { setDoorToDoor(e.target.checked); setSaved(null) }} />
        {DOOR_TO_DOOR_LABEL} add-on
      </label>
      {choice && changes && !(nothing && !unrestricted) ? (
        <div className="mt-2 border-t border-gray-300 pt-3">
          {nothing ? <p className="text-ui-base text-ink">Nothing turns on or off. Saving puts the company on this plan.</p> : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {list('Added to the plan', changes.add)}
              {list('Taken out of the plan', changes.remove)}
            </div>
          )}
          {off.length > 0 ? <div className="mt-3">{list('Set to off in the company’s Settings (the owner can turn it on)', off)}</div> : null}
          {warnings.length > 0 ? (
            <div className="mt-3">
              <p className="text-ui-base font-semibold text-ink">Before you save, check with the company</p>
              <ul className="list-disc pl-5 text-ui-base text-ink">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          ) : null}
          <p className="mt-3 text-ui-sm text-ink">Nothing is deleted. A part added here still follows the company’s own on/off switch. Project tools, Funding plan and Supplier bills are allowed by Growth but never switched on by it: the owner turns them on in Settings. Everything not listed stays as it is.</p>
          <Button className="mt-3 min-h-tap" loading={saving} onClick={() => void save()}>Save this plan</Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-ui-base font-semibold text-red-800">{error}</p> : null}
      {saved && !error ? <p role="status" className="mt-2 text-ui-base font-semibold text-ink">{saved}</p> : null}
    </div>
  )
}
