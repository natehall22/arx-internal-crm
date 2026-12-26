'use client'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { formatCompPlanUnitShortLabel, getCompPlanUnitHint } from '@/lib/comp-plan-unit-types'
import { formatMoney } from '@/lib/format'
import { resolveHourlyRate } from '@/lib/payroll-hourly-rate'
import { formatVolumeBonusTierRange } from '@/lib/volume-bonus-display'

/** The plan as GET /api/user/comp-plan answers it: payroll's own resolver, for the signed-in person. */
export type MyCompPlan = {
  name: string
  plan_type: string
  base_percentage: number | null
  flat_rate: number | null
  flat_amount: number | null
  hourly_rate: number | null
  unit_rate: number | null
  unit_type: string | null
  hybrid_components: Array<{ type: string; rate: number; unit_type?: string; description?: string }> | null
  volume_bonuses: Array<{ min_volume: number; max_volume: number | null; bonus_type: string; bonus_value: number; tier_metric?: string | null }>
  tiers?: Array<{ min: number; max: number | null; rate: number }> | null
  readme?: string | null
  /** Their own rate, when the office set one: it replaces the plan's percent. */
  override_percentage?: number | null
  /** Their own hourly rate, when the office set one: it replaces the plan's. */
  hourly_rate_override?: number | null
}

const dollars = (n: number | null | undefined) => formatMoney(Number(n) || 0, { whole: Number.isInteger(Number(n) || 0) })

type Row = { label: string; value: string; hint?: string | null }

/** What the plan pays, one row per part, in the order payroll reads it. Pure. */
export function payRows(p: MyCompPlan): Row[] {
  // The rate their hours are paid at, by payroll's own rule (their own rate, else the plan's).
  const hour = resolveHourlyRate({ hourlyRateOverride: p.hourly_rate_override, compPlan: p as unknown as Parameters<typeof resolveHourlyRate>[0]['compPlan'] })
  const rows = planRows(p, hour)
  // A plan with no hourly part still pays their hours at their own rate.
  const hours = Number(p.hourly_rate_override) > 0 && !rows.some((r) => r.label === 'Each hour') ? [{ label: 'Each hour', value: dollars(hour) }] : []
  return [...rows, ...hours]
}

function planRows(p: MyCompPlan, hour: number | null): Row[] {
  const own = p.override_percentage ?? null
  if (p.plan_type === 'flat_rate') {
    const flat = Number(p.flat_amount ?? p.flat_rate ?? 0)
    return [...(flat > 0 ? [{ label: 'Each job', value: dollars(flat) }] : []), ...(Number(p.hourly_rate) > 0 ? [{ label: 'Each hour', value: dollars(hour) }] : [])]
  }
  if (p.plan_type === 'hourly') return [{ label: 'Each hour', value: dollars(hour) }]
  if (p.plan_type === 'unit_based') return [{ label: `Each ${formatCompPlanUnitShortLabel(p.unit_type).toLowerCase()}`, value: dollars(p.unit_rate), hint: getCompPlanUnitHint(p.unit_type) }]
  if (p.plan_type === 'hybrid') {
    const parts = p.hybrid_components ?? []
    const percentAt = parts.findIndex((c) => c.type === 'percentage')
    // A person's own rate replaces every percent part, as payroll does.
    return parts.flatMap((c, i): Row[] =>
      c.type === 'percentage'
        ? own != null ? (i === percentAt ? [{ label: 'Each job', value: `${own}%`, hint: 'Of the price before sales tax' }] : []) : [{ label: 'Each job', value: `${c.rate}%`, hint: c.description || 'Of the price before sales tax' }]
        : [{ label: c.type === 'hourly' ? 'Each hour' : c.type === 'flat_per_job' ? 'Each job' : `Each ${formatCompPlanUnitShortLabel(c.unit_type).toLowerCase()}`, value: dollars(c.type === 'hourly' ? hour ?? c.rate : c.rate), hint: c.type === 'per_unit' ? c.description || getCompPlanUnitHint(c.unit_type) : c.description }]
    )
  }
  if (p.plan_type === 'tiered' && own == null && p.tiers?.length) {
    return p.tiers.map((t) => ({ label: t.max == null ? `Jobs from ${dollars(t.min)}` : `Jobs ${dollars(t.min)} to ${dollars(t.max)}`, value: `${t.rate}%`, hint: null }))
  }
  return [{ label: 'Each job', value: `${own ?? (Number(p.base_percentage) || 0)}%`, hint: 'Of the price before sales tax' }]
}

export function MyCompPlanDialog({ open, onClose, plan, failed, loading, retry }: { open: boolean; onClose: () => void; plan: MyCompPlan | null | undefined; failed: boolean; loading: boolean; retry: () => void }) {
  const list = (rows: Row[]) => (
    <ul className="divide-y divide-surface-line rounded-ui border border-surface-line">
      {rows.map((r, i) => (
        <li key={`${r.label}-${i}`} className="flex items-center justify-between gap-4 px-4 py-3 text-ink">
          <span className="min-w-0">
            <span className="block text-ui-base font-medium">{r.label}</span>
            {r.hint ? <span className="block text-ui-sm">{r.hint}</span> : null}
          </span>
          <span className="shrink-0 text-ui-xl font-semibold tabular-nums">{r.value}</span>
        </li>
      ))}
    </ul>
  )
  const bonuses = plan?.volume_bonuses ?? []
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent title="My Comp Plan" showClose className="sm:max-w-md">
        {failed ? (
          <div role="alert" className="text-ink">
            <p className="text-ui-base">Could not load your comp plan.</p>
            <Button variant="secondary" className="mt-3" onClick={retry}>Try again</Button>
          </div>
        ) : loading ? (
          <p role="status" className="text-ui-base text-ink">Loading your plan</p>
        ) : !plan ? (
          <p className="text-ui-base text-ink">You don’t have a comp plan yet. Ask your manager to set one up.</p>
        ) : (
          <div className="flex flex-col gap-4 text-ink">
            <section aria-label="What you earn">
              <p className="mb-2 text-ui-base">You are on the <b className="font-semibold">{plan.name}</b> plan.</p>
              {list(payRows(plan))}
            </section>
            {bonuses.length ? (
              <section>
                <h3 className="mb-2 text-ui-base font-semibold">Bonuses</h3>
                {list(bonuses.map((t, i) => ({ label: formatVolumeBonusTierRange(t, { nextMinVolume: bonuses[i + 1]?.min_volume ?? null }), value: t.bonus_type === 'percentage' ? `+${t.bonus_value}%` : `+${dollars(t.bonus_value)}`, hint: t.bonus_type === 'percentage' ? 'On every job' : 'Once a month' })))}
              </section>
            ) : null}
            {plan.readme ? (
              <section>
                <h3 className="mb-1 text-ui-base font-semibold">Details</h3>
                <p className="whitespace-pre-wrap break-words text-ui-base">{plan.readme}</p>
              </section>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
