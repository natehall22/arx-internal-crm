'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import type { OwnerReview } from '@/lib/sisu-contests-db'

export type ReviewPayload = ({ available: true; canReviewFlags?: boolean } & OwnerReview) | { available: false; message: string }

/** Owner / admin: contest prizes to hand out, and wins whose counted sale was later cancelled (KR-97; nothing clawed back). */
export default function SisuReviewClient({ initial }: { initial?: ReviewPayload }) {
  const [data, setData] = useState<ReviewPayload | null>(initial ?? null)
  const busy = useRef(false)
  const load = useCallback(async () => {
    const res = await fetch('/api/sisu/review', { cache: 'no-store' })
    const json = await res.json().catch(() => ({}))
    if (res.ok) setData(json)
    else toast.error(json.error || 'Could not load')
  }, [])
  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])
  const act = async (body: Record<string, unknown>, done: string) => {
    if (busy.current) return
    busy.current = true
    try {
      const res = await fetch('/api/sisu/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) return toast.error(json.error || 'Not done')
      toast(done)
      await load()
    } finally {
      busy.current = false
    }
  }

  if (!data) return <p className="p-4 text-base text-ink-muted">Loading…</p>
  if (!data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Link href="/sisu/contests" className="look-chip look-chip-on inline-flex min-h-[44px] items-center rounded-ui bg-brand-700 px-4 text-base font-semibold text-white">Contests</Link>
        <Link href="/sisu/store/manage" className="look-chip inline-flex min-h-[44px] items-center rounded-ui border border-surface-line bg-white px-4 text-base font-semibold text-ink">Prize store and requests</Link>
      </div>
      {data.cashWaiting.length > 0 && (
        <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Contest cash waiting">
          <h2 className="text-lg font-bold text-ink">Contest cash waiting for a pay week</h2>
          <p className="text-sm text-ink-muted">These contests are settled. Their cash goes on payroll as soon as a week is open (checked every hour).</p>
          <ul className="mt-2 divide-y divide-surface-line">
            {data.cashWaiting.map((c) => (
              <li key={c.id} data-fix={`sisu:cash-${c.id}`} className="py-2 text-base text-ink">{c.contest}</li>
            ))}
          </ul>
        </section>
      )}
      <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Prizes to hand out">
        <h2 className="text-lg font-bold text-ink">Contest prizes to hand out</h2>
        {data.prizes.length === 0 ? (
          <p className="mt-2 text-base text-ink-muted">Nothing to hand out.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {data.prizes.map((p) => (
              <li key={p.id} data-fix={`sisu:prize-${p.id}`} className="flex flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 break-words text-base text-ink"><span className="font-semibold">{p.who}</span> · {p.prize} · {p.contest}</span>
                <Button onClick={() => act({ action: 'prize_handed_out', id: p.id }, 'Marked handed out')}>Handed out</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm" aria-label="Wins with a cancelled sale">
        <h2 className="text-lg font-bold text-ink">Wins with a cancelled sale</h2>
        <p className="text-sm text-ink-muted">A sale that counted toward a win was cancelled afterwards. Nothing is taken back automatically; check payroll before approving.</p>
        {data.flags.length === 0 ? (
          <p className="mt-2 text-base text-ink-muted">None.</p>
        ) : (
          <ul className="mt-2 divide-y divide-surface-line">
            {data.flags.map((f) => (
              <li key={`${f.kind}-${f.id}`} data-fix={`sisu:flag-${f.id}`} className="flex flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 break-words text-base text-ink"><span className="font-semibold">{f.who}</span> · {f.what}</span>
                {data.canReviewFlags && <Button variant="secondary" onClick={() => act({ action: 'flag_reviewed', kind: f.kind, id: f.id }, 'Reviewed')}>Reviewed</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
