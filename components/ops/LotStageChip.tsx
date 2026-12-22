import * as React from 'react'

import { LOT_STAGE_LABELS, type LotStage } from '@/lib/lot-stage'

/** The board's rounded chip (dark text on a light tint). Shared by the Developments board and the Builders panel. */
export function Chip({ tone, children, testId }: { tone: string; children: React.ReactNode; testId?: string }) {
  return (
    <span className={`inline-flex min-h-[1.75rem] items-center rounded-full border px-3 text-ui-sm font-semibold ${tone}`} data-testid={testId}>
      {children}
    </span>
  )
}

const STAGE_CHIP: Record<LotStage, string> = {
  not_started: 'border-gray-400 bg-gray-100 text-ink',
  scheduled: 'border-brand-800 bg-brand-50 text-ink',
  in_progress: 'border-brand-800 bg-brand-100 text-ink',
  done: 'border-emerald-700 bg-emerald-100 text-ink',
  mowing: 'border-emerald-700 bg-emerald-100 text-ink',
  invoiced: 'border-emerald-700 bg-emerald-100 text-ink',
  paid: 'border-emerald-700 bg-emerald-100 text-ink',
}

/** A lot's (or one job's) stage: the ONE label set (LOT_STAGE_LABELS). */
export function StageChip({ stage }: { stage: LotStage }) {
  return <Chip tone={STAGE_CHIP[stage]} testId="lot-stage">{LOT_STAGE_LABELS[stage]}</Chip>
}
