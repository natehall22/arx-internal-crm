'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Button, Card } from '@/components/ui'
import type { LateTap } from '@/lib/time-tracking-db'

const WORDS: Record<string, string> = {
  clock_in: 'Clock in',
  clock_out: 'Clock out',
  break_start: 'Lunch start',
  break_end: 'Lunch end',
  equipment_start: 'Machine start',
  equipment_stop: 'Machine stop',
  finish_answer: 'Finish time answer',
  day_start: 'Start day',
  day_end: 'End day',
}

function when(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
}

/**
 * Time page: crew phone taps that arrived past the company's backdating cap. They count nowhere (pay, job cost, billing)
 * until the office applies one; Dismiss drops it. Shown only when there are some.
 */
export default function LateTapsCard() {
  const [taps, setTaps] = useState<LateTap[] | null>(null)
  const [timeZone, setTimeZone] = useState('UTC')
  const [msg, setMsg] = useState<string | null>(null)
  const busy = useRef(false)
  const load = useCallback(async () => {
    const r = await fetch('/api/admin/time/late-taps', { cache: 'no-store' }).catch(() => null)
    const d = r?.ok ? ((await r.json().catch(() => null)) as { taps?: LateTap[]; timeZone?: string } | null) : null
    setTaps(d?.taps ?? [])
    if (d?.timeZone) setTimeZone(d.timeZone)
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  if (!taps || taps.length === 0) return null

  const decide = async (id: string, decision: 'apply' | 'dismiss') => {
    if (busy.current) return
    busy.current = true
    setMsg(null)
    try {
      const r = await fetch('/api/admin/time/late-taps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, decision }) }).catch(() => null)
      const out = (r ? await r.json().catch(() => ({})) : {}) as { error?: string; note?: string }
      if (!r?.ok) setMsg(out.error || 'Couldn’t save that')
      else setMsg(decision === 'apply' ? ['Applied. Refresh to see it in the week, marked “check this time”.', out.note].filter(Boolean).join(' ') : 'Dismissed.')
      await load()
    } finally {
      busy.current = false
    }
  }

  return (
    <Card className="flex flex-col gap-3 border-2 border-amber-500 p-4 text-[#2c2c2a]">
      <h2 className="text-lg font-bold">Late crew taps ({taps.length})</h2>
      <p className="text-base">These came from a crew phone long after their time, so they aren’t counted anywhere yet. Apply one if it’s right, or dismiss it.</p>
      <ul className="flex flex-col gap-3">
        {taps.map((t) => (
          <li key={t.id} className="flex flex-col gap-2 border-t border-[#e5e3dc] pt-3">
            <span className="text-base font-semibold">{WORDS[t.action] ?? t.action} · {when(t.statedAt, timeZone)}</span>
            <span className="text-base">{[t.crew, t.people.join(', ')].filter(Boolean).join(' · ')}</span>
            <span className="text-sm">Sent {when(t.receivedAt, timeZone)}{t.tappedBy ? ` by ${t.tappedBy}` : ''}</span>
            {t.weekApproved ? <span className="text-base font-semibold text-red-800">Week already approved — dismiss it, or add the fix to an open week.</span> : null}
            {t.note ? <span className="text-base font-semibold text-red-800">{t.note}</span> : null}
            <span className="flex flex-wrap gap-2">
              {t.weekApproved ? null : <Button size="sm" onClick={() => void decide(t.id, 'apply')}>Apply</Button>}
              <Button size="sm" variant="secondary" onClick={() => void decide(t.id, 'dismiss')}>Dismiss</Button>
            </span>
          </li>
        ))}
      </ul>
      {msg ? <p role="status" className="text-base font-semibold">{msg}</p> : null}
    </Card>
  )
}
