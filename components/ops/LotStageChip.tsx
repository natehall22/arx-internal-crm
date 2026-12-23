import * as React from 'react'

import { HUE_CLASS, statusClass, type StatusKey } from '@/lib/color-code'
import { LOT_STAGE_LABELS, type LotStage } from '@/lib/lot-stage'

/** The board's rounded chip (dark text on a light tint). Shared by the Developments board and the Builders panel. */
export function Chip({ tone, children, testId }: { tone: string; children: React.ReactNode; testId?: string }) {
  return (
    <span className={`inline-flex min-h-[1.75rem] items-center rounded-full border px-3 text-ui-sm font-semibold ${tone}`} data-testid={testId}>
      {children}
    </span>
  )
}

/** Which color-coding status each lot stage is (lib/color-code.ts); null = nothing has happened yet. */
export const LOT_STAGE_KEY: Record<LotStage, StatusKey | null> = {
  not_started: null,
  scheduled: 'scheduled',
  in_progress: 'in_progress',
  done: 'done',
  mowing: 'done',
  invoiced: 'done',
  paid: 'paid',
}

const stagePill = (stage: LotStage) => {
  const key = LOT_STAGE_KEY[stage]
  return key ? statusClass(key).pill : HUE_CLASS.gray.pill
}

/** A lot's (or one job's) stage: the ONE label set (LOT_STAGE_LABELS). */
export function StageChip({ stage }: { stage: LotStage }) {
  return <Chip tone={stagePill(stage)} testId="lot-stage">{LOT_STAGE_LABELS[stage]}</Chip>
}
