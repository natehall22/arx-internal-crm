'use client'

import { useRef, useState } from 'react'

import { INDUSTRY_PROFILE_IDS, INDUSTRY_PROFILES, TERM_LABELS, type IndustryProfileId } from '@/lib/industry-profiles'
import type { ProfileSwitchPlan } from '@/lib/org-profile-server'

const onOff = (on: boolean) => (on ? 'On' : 'Off')

/**
 * /support -> Plans -> "Business type" for the chosen company. Pick a profile, see exactly what changes
 * (GET /api/support/profile?orgId&to), then apply (POST). Nothing is deleted. Platform staff only (the routes check).
 * `onApplied` hands the new profile back so the list above shows it without a reload.
 */
export default function ProfileSwitch({ orgId, companyName, currentId, onApplied }: { orgId: string; companyName: string; currentId: IndustryProfileId; onApplied: (id: IndustryProfileId) => void }) {
  const [to, setTo] = useState<IndustryProfileId | ''>('')
  const [resetFeatures, setResetFeatures] = useState(false)
  const [plan, setPlan] = useState<ProfileSwitchPlan | null>(null)
  const [fingerprint, setFingerprint] = useState('')
  /** Set synchronously on the first tap: a fast double click cannot start two applies. */
  const busy = useRef(false)
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  /** Only the newest preview request may set the plan (a slow earlier answer is dropped and its fetch aborted). */
  const latest = useRef<{ id: number; abort: AbortController | null }>({ id: 0, abort: null })

  async function preview(next: IndustryProfileId | '', reset: boolean) {
    const id = ++latest.current.id
    latest.current.abort?.abort()
    const abort = new AbortController()
    latest.current.abort = abort
    setTo(next)
    setResetFeatures(reset)
    setPlan(null)
    setFingerprint('')
    setError(null)
    setDone(null)
    if (!next) return setLoading(false)
    setLoading(true)
    const res = await fetch(`/api/support/profile?orgId=${encodeURIComponent(orgId)}&to=${encodeURIComponent(next)}${reset ? '&resetFeatures=1' : ''}`, { cache: 'no-store', signal: abort.signal }).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    if (id !== latest.current.id) return
    setLoading(false)
    if (!res || !res.ok) return setError((data as { error?: string }).error || 'Could not load what would change')
    const got = (data as { plan?: ProfileSwitchPlan }).plan
    const fp = (data as { fingerprint?: string }).fingerprint
    // Only a plan for exactly what is on screen.
    if (!got || !fp || got.to.id !== next || got.resetFeatures !== reset) return setError('Could not load what would change')
    setPlan(got)
    setFingerprint(fp)
  }

  async function apply() {
    // Apply exactly what the shown plan was built for, for the company it was built for.
    if (!plan || busy.current) return
    busy.current = true
    setApplying(true)
    setError(null)
    const res = await fetch('/api/support/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgId, profile: plan.to.id, resetFeatures: plan.resetFeatures, fingerprint }) }).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    busy.current = false
    setApplying(false)
    if (!res || !res.ok) return setError((data as { error?: string }).error || 'Could not switch')
    setDone(`${companyName} is now ${plan.to.label}.${(data as { warning?: string }).warning ? ` ${(data as { warning?: string }).warning}` : ''}`)
    onApplied(plan.to.id)
    setTo('')
    setPlan(null)
    setResetFeatures(false)
  }

  return (
    <div className="mb-4 rounded-lg border border-gray-300 p-3">
      <h3 className="text-[16px] font-semibold text-[#2c2c2a]">Business type</h3>
      <p className="mb-2 text-[14px] text-[#2c2c2a]">Sets the starting features, trades, words and menu for {companyName}. Their own switches stay. Nothing is deleted. Every change is logged.</p>
      <label className="mb-1 block text-[14px] font-semibold text-[#2c2c2a]" htmlFor="profile-to">Switch to</label>
      <select id="profile-to" value={to} onChange={(e) => void preview(e.target.value as IndustryProfileId | '', resetFeatures)} className="mb-2 min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-3 text-[16px] text-[#2c2c2a]">
        <option value="">Choose a business type…</option>
        {INDUSTRY_PROFILE_IDS.map((id) => (
          <option key={id} value={id}>
            {INDUSTRY_PROFILES[id].label}
            {id === currentId ? ' (current)' : ''}
          </option>
        ))}
      </select>
      {to ? (
        <label className="mb-2 flex min-h-[44px] cursor-pointer items-center gap-3 text-[16px] text-[#2c2c2a]">
          <input type="checkbox" className="h-5 w-5 shrink-0" checked={resetFeatures} onChange={(e) => void preview(to, e.target.checked)} />
          Use this profile’s feature switches (forget the ones the company set itself)
        </label>
      ) : null}
      {loading ? <p className="text-[16px] text-[#2c2c2a]">Working out what changes…</p> : null}
      {error ? <p role="alert" className="mb-2 text-[16px] font-semibold text-red-800">{error}</p> : null}
      {done ? <p role="status" className="mb-2 text-[16px] font-semibold text-green-800">{done}</p> : null}
      {plan ? (
        <div className="flex flex-col gap-3 rounded-md border border-gray-300 p-3" aria-live="polite">
          <p className="text-[16px] font-semibold text-[#2c2c2a]">What changes with {plan.to.label}</p>
          {plan.noChange ? <p className="text-[16px] text-[#2c2c2a]">Nothing — they already have this profile.</p> : null}
          {plan.features.length > 0 ? (
            <section>
              <h4 className="text-[14px] font-semibold text-[#2c2c2a]">Features</h4>
              <ul className="list-disc pl-5 text-[16px] text-[#2c2c2a]">
                {plan.features.map((f) => (
                  <li key={f.key}>
                    {f.label}: {f.now === f.after ? `stays ${onOff(f.now)}` : `${onOff(f.now)} → ${onOff(f.after)}`}
                    {f.keptByOwnSwitch ? ' (their own switch — kept)' : ''}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {plan.trades === null ? (
            <p className="text-[16px] text-[#2c2c2a]">Trades: left as they are (the trades list isn’t set up in the database yet).</p>
          ) : (
            <section>
              <h4 className="text-[14px] font-semibold text-[#2c2c2a]">Trades</h4>
              <ul className="list-disc pl-5 text-[16px] text-[#2c2c2a]">
                {plan.trades.add.length > 0 && <li>Added: {plan.trades.add.join(', ')}</li>}
                {plan.trades.turnOn.length > 0 && <li>Turned back on: {plan.trades.turnOn.join(', ')}</li>}
                {plan.trades.keep.length > 0 && <li>Kept as they are: {plan.trades.keep.join(', ')}</li>}
                {plan.trades.add.length === 0 && plan.trades.turnOn.length === 0 && plan.trades.keep.length === 0 && <li>No change</li>}
              </ul>
            </section>
          )}
          {plan.words.length > 0 ? (
            <section>
              <h4 className="text-[14px] font-semibold text-[#2c2c2a]">Words on screens</h4>
              <ul className="list-disc pl-5 text-[16px] text-[#2c2c2a]">
                {plan.words.map((w) => (
                  <li key={w.key}>
                    {TERM_LABELS[w.key]}: “{w.now}” → “{w.after}”
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {plan.other.length > 0 ? (
            <ul className="list-disc pl-5 text-[16px] text-[#2c2c2a]">
              {plan.other.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          <button type="button" disabled={applying || loading || plan.noChange} onClick={() => void apply()} className="min-h-[44px] w-full rounded-lg bg-brand-800 px-4 text-[16px] font-semibold text-white disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300 sm:w-auto">
            {applying ? 'Switching…' : `Switch ${companyName} to ${plan.to.label}`}
          </button>
        </div>
      ) : null}
    </div>
  )
}
