import type { StatTile } from '@/components/ui/stat-tiles'

type Counts = { doors: number; inspectionsSet: number; sits: number; sales: number }
type Goal = { current: number; goal: number }

/**
 * The classic field-sales dashboard's ticker row: this week's doors, inspections set, sits and sales (the same numbers the
 * sections below show) against the same week one wall-clock window earlier, from the SAME loader and the same scope. The
 * numbers are never re-derived: `current` / `previous` come from `summarizePeriodRows` over the reporting views.
 * A company without door knocking gets no Doors tile. `previous` null (the earlier week could not load) = no change line.
 */
export function classicTickers(
  current: Counts,
  previous: Counts | null,
  goals: { doors_knocked: Goal; inspections: Goal; sales: Goal },
  opts: { canvassing: boolean; inspectionWord?: string }
): StatTile[] {
  const vs = 'vs last week'
  const tile = (label: string, cur: number, prev: number | undefined, goal?: Goal): StatTile => ({
    label,
    value: cur,
    compare: { current: cur, previous: prev, vs },
    ...(goal && goal.goal > 0 ? { hint: `Goal ${goal.goal}`, tone: cur >= goal.goal ? ('good' as const) : undefined } : {}),
  })
  return [
    ...(opts.canvassing ? [tile('Doors this week', current.doors, previous?.doors, goals.doors_knocked)] : []),
    tile(`${opts.inspectionWord ?? 'Inspections'} set`, current.inspectionsSet, previous?.inspectionsSet, goals.inspections),
    tile('Sits this week', current.sits, previous?.sits),
    tile('Sales this week', current.sales, previous?.sales, goals.sales),
  ]
}
