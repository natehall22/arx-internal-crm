'use client'

import { useState } from 'react'

import { formatInstallDays, type InstallDays } from '@/lib/job-trades'
import { ROLL_REASONS, ROLL_REASON_LABELS, rolledLabel, type RollReason } from '@/lib/work-order-rolls'

const chipCls = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#c9c7c0] bg-white px-3 text-base font-semibold text-[#2c2c2a] hover:bg-[#f2f1ee] disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300'

/** The four reason chips plus "Just roll" (one tap each). Used by RollButton and by screens that open their own sheet. */
export function RollChips({ onPick, busy = false }: { onPick: (reason: RollReason | null) => void; busy?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Why is it not ready?">
      {ROLL_REASONS.map((r) => (
        <button key={r} type="button" disabled={busy} onClick={() => onPick(r)} className={chipCls}>
          {ROLL_REASON_LABELS[r]}
        </button>
      ))}
      <button type="button" disabled={busy} onClick={() => onPick(null)} className={`${chipCls} border-[#9a3412] text-[#9a3412]`}>
        Just roll
      </button>
    </div>
  )
}

export type RollOutcome = { ok: true; to: string } | { ok: false; error: string }

/** The office's roll: the one request every job screen sends. The server picks the day. */
export async function postRoll(crew: { id: string; scheduled_date: string | null }, reason: RollReason | null, daysLeft?: InstallDays): Promise<RollOutcome> {
  const res = await fetch(`/api/ops/work-orders/${crew.id}/roll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason, from: crew.scheduled_date, ...(daysLeft ? { days_left: daysLeft } : {}) }) }).catch(() => null)
  const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; to?: string }
  return !res || !res.ok || !out.to ? { ok: false, error: out.error || 'Could not roll' } : { ok: true, to: out.to }
}

/**
 * "Not ready — roll": one tap opens four reason chips; tapping a chip rolls the work to the crew's next working day with that
 * reason, "Just roll" rolls with none. The caller sends it (staff route or the crew's phone link) — this is only the control.
 * Plain classes on purpose: it also renders on the public crew page, outside the app's UI kit.
 */
export default function RollButton({
  onRoll,
  rolls = 0,
  compact = false,
  quiet = false,
  label = 'Not ready — roll',
  className = '',
  days = null,
}: {
  onRoll: (reason: RollReason | null, daysLeft?: InstallDays) => Promise<RollOutcome>
  /** A multi-day crew past its last day: ask how many days are left first (1 is picked). */
  days?: readonly InstallDays[] | null
  rolls?: number
  compact?: boolean
  /** Not late: looks like any other button. Late work keeps the warm outline. */
  quiet?: boolean
  label?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [left, setLeft] = useState<InstallDays>(1)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const rolled = rolledLabel(rolls)

  async function go(reason: RollReason | null) {
    setBusy(true)
    setMsg(null)
    const out = await (days ? onRoll(reason, left) : onRoll(reason)).catch(() => ({ ok: false as const, error: 'Could not roll — try again' }))
    setBusy(false)
    if (out.ok) {
      setOpen(false)
      setMsg({ tone: 'ok', text: 'Rolled to the next working day' })
    } else setMsg({ tone: 'error', text: out.error })
  }

  return (
    <div className={className} data-roll-button>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          disabled={busy}
          onClick={() => setOpen((o) => !o)}
          className={`inline-flex min-h-[44px] items-center justify-center rounded-lg border px-3 font-semibold ${quiet ? 'border-[#c9c7c0] bg-white text-[#2c2c2a] hover:bg-[#f2f1ee]' : 'border-[#9a3412] bg-white text-[#9a3412] hover:bg-[#fff7ed]'} disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300 ${compact ? 'text-sm' : 'text-base'}`}
        >
          {label}
        </button>
        {rolled ? <span className="text-sm font-semibold text-[#9a3412]">{rolled}</span> : null}
      </div>
      {open ? (
        <div className={days ? 'mt-2 space-y-2' : 'mt-2'}>
          {days ? (
            <>
              <p className="text-sm font-semibold text-[#2c2c2a]">How many days are left?</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="How many days are left?">
                {days.map((d) => (
                  <button key={d} type="button" aria-pressed={left === d} disabled={busy} onClick={() => setLeft(d)} className={`${chipCls} ${left === d ? '!border-[#2c2c2a] !bg-[#2c2c2a] !text-white' : ''}`}>
                    {formatInstallDays(d)}
                  </button>
                ))}
              </div>
              <p className="text-sm font-semibold text-[#2c2c2a]">Why? Tap one to roll.</p>
            </>
          ) : null}
          <RollChips busy={busy} onPick={(r) => void go(r)} />
        </div>
      ) : null}
      {msg ? (
        <p role="status" className={`mt-1 text-sm font-medium ${msg.tone === 'ok' ? 'text-[#14532d]' : 'text-[#991b1b]'}`}>
          {msg.text}
        </p>
      ) : null}
    </div>
  )
}
