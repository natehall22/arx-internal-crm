'use client'

import { useEffect, useState } from 'react'

import { Card } from '@/components/ui/card'
import { MAX_TODAY_CARDS, TODAY_ROLE_LABELS, type TodayRole } from '@/lib/today-cards'

export type TodayOffered = Record<TodayRole, Array<{ key: string; label: string }>>
export type TodayLoaded = { cards: Record<TodayRole, string[]>; custom: Partial<Record<TodayRole, boolean>>; marginTarget: number | null; teamStatus: boolean }

const ROLES: TodayRole[] = ['owner', 'ops', 'sales']
const BTN = 'inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-ink disabled:border-gray-300 disabled:bg-gray-200 disabled:text-ink'

/**
 * Settings → Dashboard settings → "Today by role" (owner, 2026-12-22): which number cards each role sees on Today (owners, office,
 * sales; crews keep My day), the gross-margin target, and the Team status switch. The owner sets them for everyone in the role;
 * there is no per-person Today layout. Saves through PATCH /api/admin/dashboard-cards `{ today: … }` (owner only, checked on the server).
 */
export default function TodayCardsSettings({ today, offered, canEdit, onSaved }: { today: TodayLoaded; offered: TodayOffered; canEdit: boolean; onSaved: () => void }) {
  const [lists, setLists] = useState<Record<TodayRole, string[]>>(today.cards)
  const [target, setTarget] = useState(today.marginTarget === null ? '' : String(today.marginTarget))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  useEffect(() => { setLists(today.cards); setTarget(today.marginTarget === null ? '' : String(today.marginTarget)) }, [today])

  async function save(body: Record<string, unknown>) {
    if (busy || !canEdit) return
    setBusy(true)
    setMessage(null)
    const res = await fetch('/api/admin/dashboard-cards', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ today: body }) }).catch(() => null)
    const out = res ? await res.json().catch(() => ({})) : {}
    setBusy(false)
    if (!res || !res.ok) return setMessage({ kind: 'error', text: out.error || 'Could not save.' })
    setMessage({ kind: 'ok', text: 'Saved.' })
    onSaved()
  }
  const label = (role: TodayRole, key: string) => offered[role].find((o) => o.key === key)?.label ?? key
  const move = (role: TodayRole, i: number, d: -1 | 1) => setLists((l) => { const next = [...l[role]]; const [x] = next.splice(i, 1); next.splice(i + d, 0, x); return { ...l, [role]: next } })
  const remove = (role: TodayRole, i: number) => setLists((l) => ({ ...l, [role]: l[role].filter((_, j) => j !== i) }))
  const add = (role: TodayRole, key: string) => key && setLists((l) => ({ ...l, [role]: [...l[role], key] }))

  return (
    <Card className="p-4 sm:p-6" aria-label="Today by role" role="region" data-today-settings>
      <h2 className="mb-1 look-card-title text-xl font-semibold text-ink">Today by role</h2>
      <p className="mb-4 text-sm text-ink">The number cards each role sees at the top of Today. You set them for everyone in the role. Crews keep their own day. Money cards show only to people who may see money.</p>
      {message ? <p role="status" className={`mb-4 rounded-ui border p-3 text-sm ${message.kind === 'ok' ? 'border-green-200 bg-green-50 text-green-800' : 'border-red-200 bg-red-50 text-red-800'}`}>{message.text}</p> : null}
      {!canEdit ? <p className="mb-4 text-sm text-ink">Only the owner can change Today.</p> : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {ROLES.map((role) => {
          const list = lists[role]
          const addable = offered[role].filter((o) => !list.includes(o.key))
          return (
            <div key={role} className="rounded-ui border border-gray-200 p-3" data-today-role={role}>
              <h3 className="text-base font-semibold text-ink">{TODAY_ROLE_LABELS[role]}{today.custom[role] ? '' : ' (standard)'}</h3>
              <ol className="mt-2 space-y-2">
                {list.map((key, i) => (
                  <li key={key} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 text-sm font-medium text-ink">{label(role, key)}</span>
                    <button type="button" className={BTN} aria-label={`Move ${label(role, key)} up`} disabled={!canEdit || busy || i === 0} onClick={() => move(role, i, -1)}>↑</button>
                    <button type="button" className={BTN} aria-label={`Move ${label(role, key)} down`} disabled={!canEdit || busy || i === list.length - 1} onClick={() => move(role, i, 1)}>↓</button>
                    <button type="button" className={BTN} disabled={!canEdit || busy || list.length <= 1} onClick={() => remove(role, i)}>Remove</button>
                  </li>
                ))}
              </ol>
              {canEdit && list.length < MAX_TODAY_CARDS && addable.length > 0 ? (
                <label className="mt-3 block">
                  <span className="block text-sm font-semibold text-ink">Available cards</span>
                  <select className="mt-1 block min-h-[44px] w-full rounded-ui border border-gray-300 bg-white px-3 text-base text-ink disabled:bg-gray-100 disabled:text-ink disabled:opacity-100" value="" disabled={busy} onChange={(e) => add(role, e.target.value)}>
                    <option value="">Choose…</option>
                    {addable.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                </label>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={BTN} disabled={!canEdit || busy} onClick={() => save({ cards: { [role]: lists[role] } })}>Save</button>
                <button type="button" className={BTN} disabled={!canEdit || busy || !today.custom[role]} onClick={() => save({ cards: { [role]: null } })}>Reset to standard</button>
              </div>
            </div>
          )
        })}
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="block text-sm font-semibold text-ink">Gross margin target (%)</span>
          <span className="flex gap-2">
            <input inputMode="decimal" className="mt-1 block min-h-[44px] w-32 rounded-ui border border-gray-300 bg-white px-3 text-base text-ink" value={target} disabled={!canEdit || busy} onChange={(e) => setTarget(e.target.value)} placeholder="e.g. 35" />
            <button type="button" className={`${BTN} mt-1`} disabled={!canEdit || busy} onClick={() => save({ marginTarget: target.trim() === '' ? null : Number(target) })}>Save</button>
          </span>
          <span className="mt-1 block text-sm text-ink">Shown under Gross margin on Today; finished jobs under it are counted in Needs you. Blank = no target.</span>
        </label>
        <label className="flex min-h-[44px] items-start gap-3 text-base font-medium text-ink">
          <input type="checkbox" className="mt-1 h-6 w-6" checked={today.teamStatus} disabled={!canEdit || busy} onChange={(e) => save({ teamStatus: e.target.checked })} />
          <span>Show team status (who’s where)<span className="block text-sm font-normal text-ink">From the time clock, appointments, doors and who has the app open. No GPS. Today shows it to owners and office. The Team page shows it to all staff; field staff get no job names or hours. Each person’s “Next” on the Team page still shows when this is off.</span></span>
        </label>
      </div>
    </Card>
  )
}
