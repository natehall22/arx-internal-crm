'use client'

import { useState } from 'react'
import { createPortal } from 'react-dom'

import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { formatDate } from '@/lib/format'
import { ROLL_REASON_LABELS, rolledLabel, type MoveHistoryEntry } from '@/lib/work-order-rolls'

type History = { moves: MoveHistoryEntry[]; cut: boolean }

/** The list and pill of a company without the `lateRolls` switch. */
function PlainRows({ moves }: { moves: MoveHistoryEntry[] | null }) {
  return (
    <ul className="mt-1 space-y-1 text-sm text-[#2c2c2a]">
      {moves === null ? <li>Loading…</li> : moves.length === 0 ? <li>No moves recorded.</li> : null}
      {(moves ?? []).map((m) => (
        <li key={m.id}>
          {m.from ? formatDate(m.from) : '—'} → {m.to ? formatDate(m.to) : '—'}
          {m.reason ? ` · ${ROLL_REASON_LABELS[m.reason]}` : ''}
          {m.by ? ` · ${m.by}` : ''}
        </li>
      ))}
    </ul>
  )
}

function Rows({ moves }: { moves: MoveHistoryEntry[] }) {
  return (
    <ul className="space-y-1">
      {moves.map((m) => (
        <li key={m.id}>
          <span className="font-semibold">
            {m.trade ? `${m.trade}: ` : ''}
            {m.from ? formatDate(m.from) : '—'} → {m.to ? formatDate(m.to) : '—'}
          </span>
          <span className="block">
            {[m.day ? `Moved ${formatDate(m.day)}` : null, m.kind === 'auto_roll' ? 'Moved by itself overnight' : m.reason ? ROLL_REASON_LABELS[m.reason] : null, m.by].filter(Boolean).join(' · ')}
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * "Rolled 3×" — tap to see the rolls it counts, then every other date change, of one work order or of all of a job's crews
 * (`jobId`). `panel` = where the list opens when not right under the pill (the job header: below the address). Staff screens.
 */
export default function MoveHistory({ workOrderId, jobId, rolls, className = '', panel }: { workOrderId?: string; jobId?: string; rolls: number; className?: string; panel?: HTMLElement | null }) {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<History | 'failed' | null>(null)
  const lateRolls = useOrgFeatures().lateRolls
  const label = rolledLabel(rolls)
  if (!label) return null
  async function toggle() {
    const next = !open
    setOpen(next)
    if (next && (!history || history === 'failed')) {
      setHistory(null)
      const res = await fetch(jobId ? `/api/ops/jobs/${jobId}/moves` : `/api/ops/work-orders/${workOrderId}/moves`, { cache: 'no-store' }).catch(() => null)
      const body = res && res.ok ? ((await res.json().catch(() => null)) as Partial<History> | null) : null
      setHistory(body?.moves ? { moves: body.moves, cut: !!body.cut } : 'failed')
    }
  }
  const loaded = history && history !== 'failed' ? history : null
  const counted = loaded?.moves.filter((m) => m.counted) ?? []
  const others = loaded?.moves.filter((m) => !m.counted) ?? []
  if (!lateRolls) {
    return (
      <span className={className}>
        <button type="button" onClick={() => void toggle()} aria-expanded={open} className="inline-flex min-h-[44px] items-center rounded-full bg-[#ffedd5] px-3 text-sm font-semibold text-[#7c2d12]">
          {label}
        </button>
        {open ? <PlainRows moves={history === null ? null : history === 'failed' ? [] : history.moves} /> : null}
      </span>
    )
  }
  const list = open ? (
    <div className="mt-1 w-full space-y-2 text-sm text-[#2c2c2a]" data-testid="move-history">
      {history === null ? <p>Loading…</p> : history === 'failed' ? <p>Couldn’t load. Tap {label} twice to try again.</p> : !loaded?.moves.length ? <p>No moves recorded.</p> : null}
      {counted.length ? <Rows moves={counted} /> : null}
      {others.length ? (
        <>
          <p className="font-semibold">Other date changes (not counted)</p>
          <Rows moves={others} />
        </>
      ) : null}
      {loaded?.cut ? <p>The list is cut off: older changes that are not counted are not shown.</p> : null}
    </div>
  ) : null
  return (
    <div className={className ? `${className} pt-2` : 'contents'}>
      {/* The pill looks like its neighbours; the tap area around it is 44px. */}
      <button type="button" onClick={() => void toggle()} aria-expanded={open} className="-my-2 inline-flex min-h-[44px] items-center">
        <span className="inline-flex min-h-7 items-center whitespace-nowrap rounded-[8px] bg-[#ffedd5] px-2.5 text-ui-sm font-semibold text-[#7c2d12]">{label}</span>
      </button>
      {list && panel ? createPortal(list, panel) : list}
    </div>
  )
}
