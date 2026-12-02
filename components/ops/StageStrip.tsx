'use client'

import { cn } from '@/lib/cn'
import { JOB_STATUS_CONFIG } from '@/lib/job-status'
import type { StageKey, StageTile } from '@/lib/ops-stages'

const LABEL = (k: StageKey) => (k === 'other' ? 'Other' : JOB_STATUS_CONFIG[k].label)

/**
 * The stage strip: one tile per board stage in order with an arrow between them, a count and a red "stuck" line. A tap filters
 * the board / list to that stage (tap again to clear). More than four tiles on purpose: it is ONE row that scrolls inside itself
 * on a phone (the page never scrolls sideways).
 */
export function StageStrip({ tiles, active, onPick, collected, labels }: { tiles: StageTile[]; active: StageKey | null; onPick: (k: StageKey | null) => void; collected?: number; /** The company's words (profile terms) for a stage. */ labels?: Partial<Record<StageKey, string>> }) {
  return (
    <nav aria-label="Stages" className="mb-6 overflow-x-auto">
      <ol className="flex min-w-max items-stretch gap-1">
        {tiles.map((t, i) => (
          <li key={t.key} className="flex items-stretch gap-1">
            {i > 0 ? <span aria-hidden="true" className="flex items-center text-ink-muted">→</span> : null}
            <button
              type="button"
              onClick={() => onPick(active === t.key ? null : t.key)}
              aria-pressed={active === t.key}
              className={cn('min-h-tap min-w-[7.5rem] rounded-ui border p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600', active === t.key ? 'border-brand-700 bg-brand-50' : 'border-surface-line bg-surface hover:bg-surface-subtle')}
            >
              <span className="block text-ui-sm text-ink-muted">{labels?.[t.key] ?? LABEL(t.key)}</span>
              <span className="block text-ui-xl font-bold tabular-nums text-ink">{t.count}</span>
              {t.stuck !== null && t.stuck > 0 ? <span data-testid="stage-stuck" className="block text-ui-sm font-semibold text-red-800">{t.stuck} stuck</span> : null}
            </button>
          </li>
        ))}
        {collected !== undefined ? (
          <li className="flex items-stretch gap-1">
            <span aria-hidden="true" className="flex items-center text-ink-muted">→</span>
            <div className="min-w-[7.5rem] rounded-ui border border-surface-line bg-surface p-3">
              <span className="block text-ui-sm text-ink-muted">{JOB_STATUS_CONFIG.collected.label}</span>
              <span className="block text-ui-xl font-bold tabular-nums text-ink">{collected}</span>
            </div>
          </li>
        ) : null}
      </ol>
    </nav>
  )
}
